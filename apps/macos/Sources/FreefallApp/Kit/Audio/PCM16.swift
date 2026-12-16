import Foundation

/// PCM16 little-endian helpers (AUDIO_IN 16 kHz / AUDIO_OUT 24 kHz, mono).
/// Audio is processed in memory only and never persisted (NFR-07).
public enum PCM16 {
    /// Microphone sample rate (`AUDIO_IN_FORMAT`).
    public static let inputSampleRate = 16_000
    /// Agent speech sample rate (`AUDIO_OUT_FORMAT`).
    public static let outputSampleRate = 24_000

    /// Encode samples as little-endian bytes.
    public static func encode(_ samples: some Collection<Int16>) -> Data {
        var data = Data(capacity: samples.count * 2)
        for sample in samples {
            let le = UInt16(bitPattern: sample).littleEndian
            data.append(UInt8(truncatingIfNeeded: le))
            data.append(UInt8(truncatingIfNeeded: le >> 8))
        }
        return data
    }

    /// Decode little-endian bytes; a trailing odd byte is ignored.
    public static func decode(_ data: Data) -> [Int16] {
        let count = data.count / 2
        var samples = [Int16](repeating: 0, count: count)
        data.withUnsafeBytes { raw in
            let bytes = raw.bindMemory(to: UInt8.self)
            for index in 0..<count {
                let low = UInt16(bytes[index * 2])
                let high = UInt16(bytes[index * 2 + 1])
                samples[index] = Int16(bitPattern: low | (high << 8))
            }
        }
        return samples
    }

    /// Float sample in [-1, 1] to Int16 (clipped).
    @inline(__always)
    public static func int16(_ value: Float) -> Int16 {
        guard value.isFinite else { return 0 }
        let clipped = max(-1, min(1, value))
        return Int16((clipped * 32767).rounded())
    }

    /// Int16 to a float sample in [-1, 1).
    @inline(__always)
    public static func float(_ value: Int16) -> Float {
        Float(value) / 32768
    }

    /// PCM16 LE bytes to float samples (for playback).
    public static func floats(fromLittleEndian data: Data) -> [Float] {
        decode(data).map(float)
    }

    /// RMS level of `samples` in dBFS (full-scale sine ≈ -3 dBFS); silence returns `floorDb`.
    public static func rmsDBFS(_ samples: some Collection<Int16>, floorDb: Double = -96) -> Double {
        guard !samples.isEmpty else { return floorDb }
        var sum = 0.0
        for sample in samples {
            let value = Double(sample) / 32768
            sum += value * value
        }
        let rms = (sum / Double(samples.count)).squareRoot()
        guard rms > 0 else { return floorDb }
        return max(floorDb, 20 * log10(rms))
    }
}
