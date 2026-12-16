/// Converts raw `CGEventTimestamp` values into event ages.
///
/// `CGEventTimestamp` is documented as nanoseconds since startup, but on
/// Apple silicon it has been observed to carry `mach_absolute_time` ticks
/// (1 tick = 125/3 ns). Both interpretations are tried against "now" (in
/// nanoseconds on the `mach_absolute_time` base, i.e.
/// `DispatchTime.uptimeNanoseconds`) and the plausible one wins.
public enum EventTimestampConverter {
    /// Ages above this are considered implausible.
    public static let maxPlausibleAgeMs: Double = 5_000

    /// The age of an event in milliseconds, or `nil` when no interpretation of
    /// `rawTimestamp` is plausible (zero, in the future, or too old).
    ///
    /// - Parameters:
    ///   - rawTimestamp: `CGEvent.timestamp`.
    ///   - nowNanoseconds: current uptime in nanoseconds (`DispatchTime.now().uptimeNanoseconds`).
    ///   - timebaseNumer: `mach_timebase_info.numer`.
    ///   - timebaseDenom: `mach_timebase_info.denom`.
    public static func ageMs(
        rawTimestamp: UInt64,
        nowNanoseconds: UInt64,
        timebaseNumer: UInt32,
        timebaseDenom: UInt32,
        maxPlausibleAgeMs: Double = maxPlausibleAgeMs
    ) -> Double? {
        guard rawTimestamp > 0 else { return nil }
        var candidates: [Double] = []
        if timebaseNumer > 0, timebaseDenom > 0, timebaseNumer != timebaseDenom {
            // Ticks to nanoseconds (computed in floating point: no overflow).
            candidates.append(Double(rawTimestamp) * Double(timebaseNumer) / Double(timebaseDenom))
        }
        candidates.append(Double(rawTimestamp))
        let now = Double(nowNanoseconds)
        // A tolerance of 1 ms absorbs clock read ordering between threads.
        for candidate in candidates {
            let ageMs = (now - candidate) / 1_000_000
            if ageMs >= -1, ageMs <= maxPlausibleAgeMs { return max(0, ageMs) }
        }
        return nil
    }
}
