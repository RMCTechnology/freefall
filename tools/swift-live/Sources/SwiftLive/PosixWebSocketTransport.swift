import Foundation
import FreefallCore
#if canImport(Glibc)
import Glibc
#elseif canImport(Darwin)
import Darwin
#endif

/// A minimal RFC 6455 client over a plain TCP socket (`ws://` only), used by
/// this test where `URLSessionWebSocketTask` cannot connect.
///
/// On Linux, Foundation's WebSocket task needs a libcurl built with WebSocket
/// support; distribution builds (e.g. Ubuntu 24.04's libcurl 8.5) ship without
/// it and every `ws://` URL fails with `NSURLErrorUnsupportedURL`. This
/// transport implements the same `TransportFactory` contract so the rest of
/// FreefallCore (SessionClient, SessionController) can run against a real
/// gateway there. Test code: no TLS, no extensions, loopback use only.
struct PosixWebSocketTransport: TransportFactory {
    var connectTimeoutMs = 5_000

    func connect(to endpoint: TransportEndpoint) async throws -> any TransportConnection {
        let timeout = connectTimeoutMs
        return try await withCheckedThrowingContinuation { continuation in
            Thread.detachNewThread {
                do {
                    continuation.resume(returning: try PosixWebSocketConnection.open(endpoint, timeoutMs: timeout))
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
    }
}

final class PosixWebSocketConnection: TransportConnection, @unchecked Sendable {
    let incoming: AsyncThrowingStream<TransportMessage, Error>
    private let continuation: AsyncThrowingStream<TransportMessage, Error>.Continuation
    private let fd: Int32
    private let writeLock = NSLock()
    private let stateLock = NSLock()
    private var closed = false
    private var finished = false

    private init(fd: Int32, leftover: [UInt8]) {
        self.fd = fd
        var continuation: AsyncThrowingStream<TransportMessage, Error>.Continuation!
        incoming = AsyncThrowingStream(bufferingPolicy: .unbounded) { continuation = $0 }
        self.continuation = continuation
        Thread.detachNewThread { [self] in readLoop(buffered: leftover) }
    }

    // MARK: - Connect + HTTP upgrade

    static func open(_ endpoint: TransportEndpoint, timeoutMs: Int) throws -> PosixWebSocketConnection {
        let url = endpoint.url
        guard url.scheme == "ws", let host = url.host else { throw TransportError.connectFailed("unsupported scheme") }
        let port = url.port ?? 80
        var hints = addrinfo()
        hints.ai_family = AF_UNSPEC
        #if canImport(Glibc)
        hints.ai_socktype = Int32(SOCK_STREAM.rawValue)
        #else
        hints.ai_socktype = SOCK_STREAM
        #endif
        var list: UnsafeMutablePointer<addrinfo>?
        guard getaddrinfo(host, String(port), &hints, &list) == 0, let first = list else { throw TransportError.connectFailed("resolve") }
        defer { freeaddrinfo(list) }
        var fd: Int32 = -1
        var cursor: UnsafeMutablePointer<addrinfo>? = first
        while let info = cursor {
            fd = socket(info.pointee.ai_family, info.pointee.ai_socktype, info.pointee.ai_protocol)
            if fd >= 0 {
                if Foundation.connect(fd, info.pointee.ai_addr, info.pointee.ai_addrlen) == 0 { break }
                _ = Foundation.close(fd)
                fd = -1
            }
            cursor = info.pointee.ai_next
        }
        guard fd >= 0 else { throw TransportError.connectFailed("connect") }
        var one: Int32 = 1
        setsockopt(fd, Int32(IPPROTO_TCP), TCP_NODELAY, &one, socklen_t(MemoryLayout<Int32>.size))
        var tv = timeval(tv_sec: timeoutMs / 1000, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))

        let key = Data((0..<16).map { _ in UInt8.random(in: 0...255) }).base64EncodedString()
        var path = url.path.isEmpty ? "/" : url.path
        if let query = url.query { path += "?\(query)" }
        var request = "GET \(path) HTTP/1.1\r\nHost: \(host):\(port)\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: \(key)\r\nSec-WebSocket-Version: 13\r\n"
        for (name, value) in endpoint.headers { request += "\(name): \(value)\r\n" }
        request += "\r\n"
        guard writeAll(fd, Array(request.utf8)) else {
            _ = Foundation.close(fd)
            throw TransportError.connectFailed("upgrade request")
        }
        var response: [UInt8] = []
        var chunk = [UInt8](repeating: 0, count: 4096)
        var headerEnd: Int?
        while headerEnd == nil {
            let n = recv(fd, &chunk, chunk.count, 0)
            guard n > 0, response.count < 65_536 else {
                _ = Foundation.close(fd)
                throw n < 0 && errno == EAGAIN ? TransportError.timedOut : TransportError.connectFailed("upgrade response")
            }
            response += chunk[0..<n]
            if response.count >= 4 {
                for i in 0...(response.count - 4) where response[i] == 13 && response[i + 1] == 10 && response[i + 2] == 13 && response[i + 3] == 10 {
                    headerEnd = i + 4
                    break
                }
            }
        }
        let head = String(decoding: response[0..<headerEnd!], as: UTF8.self)
        guard head.hasPrefix("HTTP/1.1 101") else {
            _ = Foundation.close(fd)
            throw TransportError.connectFailed("upgrade refused")
        }
        var none = timeval(tv_sec: 0, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &none, socklen_t(MemoryLayout<timeval>.size))
        return PosixWebSocketConnection(fd: fd, leftover: Array(response[headerEnd!...]))
    }

    private static func writeAll(_ fd: Int32, _ bytes: [UInt8]) -> Bool {
        var offset = 0
        while offset < bytes.count {
            let n = bytes[offset...].withUnsafeBytes { Foundation.send(fd, $0.baseAddress, $0.count, Int32(MSG_NOSIGNAL)) }
            if n <= 0 { return false }
            offset += n
        }
        return true
    }

    // MARK: - TransportConnection

    func send(_ message: TransportMessage) async throws {
        guard !stateLock.withLock({ closed }) else { throw TransportError.closed }
        let ok: Bool
        switch message {
        case .text(let text): ok = writeFrame(opcode: 0x1, payload: Array(text.utf8))
        case .binary(let data): ok = writeFrame(opcode: 0x2, payload: [UInt8](data))
        }
        if !ok { throw TransportError.closed }
    }

    func close(code: TransportCloseCode, reason: String?) async {
        let already = stateLock.withLock { () -> Bool in
            defer { closed = true }
            return closed
        }
        guard !already else { return }
        var payload: [UInt8] = [UInt8(code.rawValue >> 8), UInt8(code.rawValue & 0xff)]
        payload += Array((reason ?? "").utf8.prefix(100))
        _ = writeFrame(opcode: 0x8, payload: payload)
        shutdown(fd, Int32(SHUT_RDWR))
        finish(nil)
    }

    // MARK: - Frames

    private func writeFrame(opcode: UInt8, payload: [UInt8]) -> Bool {
        var frame: [UInt8] = [0x80 | opcode]
        let count = payload.count
        if count < 126 {
            frame.append(0x80 | UInt8(count))
        } else if count <= 0xffff {
            frame += [UInt8(0x80 | 126), UInt8(count >> 8), UInt8(count & 0xff)]
        } else {
            frame.append(0x80 | 127)
            for shift in stride(from: 56, through: 0, by: -8) { frame.append(UInt8((UInt64(count) >> UInt64(shift)) & 0xff)) }
        }
        let mask = (0..<4).map { _ in UInt8.random(in: 0...255) }
        frame += mask
        frame.reserveCapacity(frame.count + count)
        for (index, byte) in payload.enumerated() { frame.append(byte ^ mask[index & 3]) }
        return writeLock.withLock { Self.writeAll(fd, frame) }
    }

    private func finish(_ error: Error?) {
        let first = stateLock.withLock { () -> Bool in
            defer { finished = true; closed = true }
            return !finished
        }
        guard first else { return }
        if let error { continuation.finish(throwing: error) } else { continuation.finish() }
    }

    private func readLoop(buffered: [UInt8]) {
        var buffer = buffered
        var chunk = [UInt8](repeating: 0, count: 64 * 1024)
        var fragments: [UInt8] = []
        var fragmentOpcode: UInt8 = 0
        defer { _ = Foundation.close(fd) }

        /// Make sure `count` bytes are buffered; false on EOF or error.
        func fill(_ count: Int) -> Bool {
            while buffer.count < count {
                let n = recv(fd, &chunk, chunk.count, 0)
                if n <= 0 { return false }
                buffer += chunk[0..<n]
            }
            return true
        }

        while true {
            guard fill(2) else { return finish(TransportError.connectFailed("connection lost")) }
            let fin = buffer[0] & 0x80 != 0
            let opcode = buffer[0] & 0x0f
            let masked = buffer[1] & 0x80 != 0
            var length = Int(buffer[1] & 0x7f)
            var header = 2
            if length == 126 {
                guard fill(4) else { return finish(TransportError.connectFailed("connection lost")) }
                length = Int(buffer[2]) << 8 | Int(buffer[3])
                header = 4
            } else if length == 127 {
                guard fill(10) else { return finish(TransportError.connectFailed("connection lost")) }
                length = buffer[2..<10].reduce(0) { $0 << 8 | Int($1) }
                header = 10
            }
            if masked { header += 4 }
            guard length <= 32 * 1024 * 1024, fill(header + length) else { return finish(TransportError.connectFailed("connection lost")) }
            var payload = Array(buffer[header..<(header + length)])
            if masked {
                let mask = Array(buffer[(header - 4)..<header])
                for index in payload.indices { payload[index] ^= mask[index & 3] }
            }
            buffer.removeFirst(header + length)

            switch opcode {
            case 0x0, 0x1, 0x2:
                if opcode != 0 {
                    fragmentOpcode = opcode
                    fragments = payload
                } else {
                    fragments += payload
                }
                guard fin else { continue }
                if fragmentOpcode == 0x1 {
                    continuation.yield(.text(String(decoding: fragments, as: UTF8.self)))
                } else {
                    continuation.yield(.binary(Data(fragments)))
                }
                fragments = []
            case 0x8:
                // Orderly close: echo it and finish normally.
                if !stateLock.withLock({ closed }) { _ = writeFrame(opcode: 0x8, payload: Array(payload.prefix(2))) }
                return finish(nil)
            case 0x9:
                _ = writeFrame(opcode: 0xA, payload: payload)
            default:
                break
            }
        }
    }
}
