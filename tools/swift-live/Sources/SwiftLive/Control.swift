import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

struct LiveError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

/// Client for the Node harness' control server (the simulated Mac and the
/// gateway's test hooks). Loopback HTTP + JSON only.
final class Control: @unchecked Sendable {
    let base: URL
    private let session: URLSession

    init(base: URL) {
        self.base = base
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 10
        configuration.connectionProxyDictionary = [:]
        session = URLSession(configuration: configuration)
    }

    /// POST `body` (a JSON object) and return the raw JSON response.
    func postRaw(_ path: String, _ body: [String: Any] = [:]) async throws -> Data {
        var request = URLRequest(url: base.appendingPathComponent(path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, status): (Data, Int) = try await withCheckedThrowingContinuation { continuation in
            let task = session.dataTask(with: request) { data, response, error in
                if let error {
                    continuation.resume(throwing: error)
                } else {
                    continuation.resume(returning: (data ?? Data(), (response as? HTTPURLResponse)?.statusCode ?? 0))
                }
            }
            task.resume()
        }
        guard status == 200 else {
            throw LiveError("control \(path) answered \(status): \(String(decoding: data.prefix(300), as: UTF8.self))")
        }
        return data
    }

    func post<T: Decodable>(_ path: String, _ body: [String: Any] = [:], as _: T.Type = T.self) async throws -> T {
        try JSONDecoder().decode(T.self, from: try await postRaw(path, body))
    }

    func send(_ path: String, _ body: [String: Any] = [:]) async throws {
        _ = try await postRaw(path, body)
    }
}

// MARK: - Control payloads

struct TaskInfo: Decodable {
    let taskId: String
    let instruction: String
    let lang: String
    let mode: String
}

struct WireViolation: Decodable {
    let kind: String
    let type: String?
    let detail: String
}

struct WireResult: Decodable {
    let status: String
    let code: String?
}

struct WireStats: Decodable {
    struct Media: Decodable {
        let audioIn: Int
        let audioInEnd: Int
        let video: Int
        let other: Int
    }

    let types: [String: Int]
    let results: [String: [WireResult]]
    let replayed: Int
    let connections: Int
    let refused: Int
    let media: Media
    let violations: [WireViolation]
}

struct TaskChecks: Decodable {
    struct Check: Decodable {
        let ok: Bool
        let what: String
    }

    struct Effect: Decodable {
        let kind: String
        let confirmed: Bool
        let actionId: String?
    }

    let checks: [Check]
    let unwanted: Int
    let effects: [Effect]
    let executed: Int
    let plannerFinished: Bool
}

struct ServerSessionInfo: Decodable {
    let live: Bool
    let state: String
    let logKinds: [String]
    let auditKinds: [String]
}

struct ApplyOutcome: Decodable {
    struct Failure: Decodable {
        let code: String
        let message: String
    }

    let status: String
    let resolvedBy: String?
    let error: Failure?
}

// MARK: - JSON comparison

/// Paths present in `raw` but missing from `mirrored`: fields a Codable round
/// trip dropped, i.e. fields the Swift mirror does not model.
func droppedPaths(raw: Any, mirrored: Any?, path: String = "") -> [String] {
    if let rawObject = raw as? [String: Any] {
        guard let mirroredObject = mirrored as? [String: Any] else { return [path.isEmpty ? "<root>" : path] }
        var out: [String] = []
        for (key, value) in rawObject {
            let here = path.isEmpty ? key : "\(path).\(key)"
            if let other = mirroredObject[key] {
                out += droppedPaths(raw: value, mirrored: other, path: here)
            } else {
                out.append(here)
            }
        }
        return out
    }
    if let rawArray = raw as? [Any] {
        guard let mirroredArray = mirrored as? [Any], mirroredArray.count == rawArray.count else {
            return ["\(path)[count]"]
        }
        return zip(rawArray, mirroredArray).enumerated().flatMap { index, pair in
            droppedPaths(raw: pair.0, mirrored: pair.1, path: "\(path)[\(index)]")
        }
    }
    if let a = raw as? NSNumber, let b = mirrored as? NSNumber {
        return a == b || abs(a.doubleValue - b.doubleValue) < 1e-6 ? [] : ["\(path) (value changed)"]
    }
    if let a = raw as? String {
        return a == (mirrored as? String) ? [] : ["\(path) (value changed)"]
    }
    return []
}
