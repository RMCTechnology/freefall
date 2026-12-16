import Foundation
import FreefallCore

/// Playback decisions for agent speech (`AUDIO_OUT`, 24 kHz PCM16 mono).
///
/// Platform-independent state machine driving an audio player node: one
/// stream plays at a time, in order of arrival; chunks of later streams wait
/// until the current stream has played its END chunk. Barge-in (`stop`) is
/// instant: the player is stopped (discarding everything scheduled) and the
/// stream's later frames are ignored.
public struct PlaybackScheduler: Sendable {
    /// What the player must do, in order.
    public enum Command: Sendable, Hashable {
        /// Schedule PCM16 LE `payload` of `streamId`; report completion with `token`.
        case schedule(token: UInt64, streamId: UInt32, payload: Data)
        /// Start playing (if not already).
        case play
        /// Stop the player immediately, discarding every scheduled buffer.
        case stopPlayer
    }

    private struct PendingStream: Sendable {
        var id: UInt32
        var chunks: [Data] = []
        var ended = false
    }

    /// Stream currently given to the player.
    public private(set) var activeStreamId: UInt32?
    private var activeEnded = false
    private var outstanding = Set<UInt64>()
    private var pending: [PendingStream] = []
    private var stopped = Set<UInt32>()
    private var stoppedOrder: [UInt32] = []
    private var nextToken: UInt64 = 1
    private let maxRemembered: Int

    /// - Parameter maxRemembered: how many stopped stream ids are remembered (late frames are ignored).
    public init(maxRemembered: Int = 256) {
        self.maxRemembered = max(8, maxRemembered)
    }

    /// True while audio is scheduled or waiting.
    public var isPlaying: Bool { activeStreamId != nil || !pending.isEmpty }

    /// Whether frames of `streamId` are being ignored.
    public func isStopped(_ streamId: UInt32) -> Bool { stopped.contains(streamId) }

    /// Accept one `AUDIO_OUT` frame.
    public mutating func enqueue(_ frame: MediaFrame) -> [Command] {
        guard frame.kind == .audioOut, !stopped.contains(frame.streamId) else { return [] }
        let usable = frame.payload.count >= 2 ? frame.payload : nil
        if activeStreamId == nil, pending.isEmpty {
            activeStreamId = frame.streamId
            activeEnded = false
        }
        if frame.streamId == activeStreamId {
            var commands: [Command] = []
            if let usable { commands.append(contentsOf: scheduleActive(usable)) }
            if frame.isEndOfStream {
                activeEnded = true
                commands.append(contentsOf: advanceIfFinished())
            }
            return commands
        }
        if let index = pending.firstIndex(where: { $0.id == frame.streamId }) {
            if let usable { pending[index].chunks.append(usable) }
            pending[index].ended = pending[index].ended || frame.isEndOfStream
        } else {
            var stream = PendingStream(id: frame.streamId)
            if let usable { stream.chunks.append(usable) }
            stream.ended = frame.isEndOfStream
            pending.append(stream)
        }
        return []
    }

    /// A scheduled buffer finished playing (or was discarded by `stopPlayer`).
    public mutating func bufferFinished(token: UInt64) -> [Command] {
        guard outstanding.remove(token) != nil else { return [] }
        return advanceIfFinished()
    }

    /// Stop one stream immediately (barge-in / `agent.say.cancel`).
    public mutating func stop(streamId: UInt32) -> [Command] {
        remember(streamId)
        if streamId == activeStreamId {
            outstanding.removeAll()
            activeStreamId = nil
            activeEnded = false
            return [.stopPlayer] + startNextPending()
        }
        pending.removeAll { $0.id == streamId }
        return []
    }

    /// Stop everything.
    public mutating func stopAll() -> [Command] {
        if let active = activeStreamId { remember(active) }
        for stream in pending { remember(stream.id) }
        let wasPlaying = isPlaying
        pending.removeAll()
        outstanding.removeAll()
        activeStreamId = nil
        activeEnded = false
        return wasPlaying ? [.stopPlayer] : []
    }

    // MARK: - Private

    private mutating func scheduleActive(_ payload: Data) -> [Command] {
        guard let stream = activeStreamId else { return [] }
        let token = nextToken
        nextToken &+= 1
        outstanding.insert(token)
        return [.schedule(token: token, streamId: stream, payload: payload), .play]
    }

    private mutating func advanceIfFinished() -> [Command] {
        guard activeStreamId != nil, activeEnded, outstanding.isEmpty else { return [] }
        activeStreamId = nil
        activeEnded = false
        return startNextPending()
    }

    private mutating func startNextPending() -> [Command] {
        guard !pending.isEmpty else { return [] }
        let next = pending.removeFirst()
        activeStreamId = next.id
        activeEnded = false
        var commands: [Command] = []
        for chunk in next.chunks {
            commands.append(contentsOf: scheduleActive(chunk))
        }
        if next.ended {
            activeEnded = true
            commands.append(contentsOf: advanceIfFinished())
        }
        return commands
    }

    private mutating func remember(_ streamId: UInt32) {
        guard stopped.insert(streamId).inserted else { return }
        stoppedOrder.append(streamId)
        if stoppedOrder.count > maxRemembered {
            stopped.remove(stoppedOrder.removeFirst())
        }
    }
}
