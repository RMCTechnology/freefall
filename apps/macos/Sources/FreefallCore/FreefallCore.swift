import Foundation

/// Platform-independent core of the Freefall client.
///
/// This target mirrors the wire contracts defined in `packages/protocol`
/// (TypeScript/zod, exported as JSON Schema in `packages/protocol/schema/`),
/// and contains the session state machine, the WebSocket transport abstraction
/// with reconnect/resume, client-side policy enforcement and the protocols that
/// the platform targets (FreefallAX, FreefallCapture, FreefallControl) implement.
///
/// It must compile and be unit-testable on Linux: no AppKit, ApplicationServices,
/// CoreGraphics, ScreenCaptureKit or AVFoundation imports here.
public enum FreefallCore {
    /// Wire protocol version spoken by this client; must match `PROTOCOL_VERSION` in `@freefall/protocol`.
    public static let protocolVersion = "1.0"

    /// Binary media frame header size in bytes (see `packages/protocol/src/binary.ts`).
    public static let binaryHeaderBytes = BinaryFraming.headerBytes

    /// Binary media frame format version.
    public static let binaryVersion: UInt8 = BinaryFraming.version
}
