// swift-tools-version: 5.10
//
// Freefall macOS client (menu-bar app).
//
// Module layout (binding; see docs/ARCHITECTURE.md):
// - FreefallCore     platform-independent: Codable mirror of @freefall/protocol,
//                    binary media framing, session state machine, WebSocket
//                    client logic (reconnect/resume), settle detection logic.
//                    Must compile and test on Linux.
// - FreefallAX       macOS Accessibility: AX tree snapshots/diffs, ref allocation,
//                    secure-field redaction, AX action execution. macOS code is
//                    wrapped in `#if os(macOS)`.
// - FreefallCapture  ScreenCaptureKit frame capture (event-driven 2-10 fps,
//                    JPEG, masking of blocklisted windows, on-device redaction).
// - FreefallControl  Takeover detection (event tap), global hotkeys, the
//                    start/stop control center and the confirmation pause UI.
// - FreefallAppKit   The app layer: settings, localisation (EN/TR), permission
//                    onboarding, conversation/transcript model, session history
//                    client, microphone pipeline + VAD and playback scheduling,
//                    teaching-overlay layout, session runtime wiring. View-model
//                    logic is platform-independent and tested on Linux; the
//                    SwiftUI/AppKit/AVFoundation half is `#if os(macOS)`.
// - FreefallApp      Executable entry point (`main.swift`) launching the
//                    SwiftUI menu-bar app from FreefallAppKit.
//
// The executable is packaged into `Freefall.app` (Info.plist, entitlements,
// hardened runtime, notarisation) by `scripts/build-app.sh`; see README.md.
import PackageDescription

let package = Package(
    name: "Freefall",
    platforms: [
        .macOS(.v14),
    ],
    products: [
        .executable(name: "FreefallApp", targets: ["FreefallApp"]),
        .library(name: "FreefallCore", targets: ["FreefallCore"]),
        .library(name: "FreefallAppKit", targets: ["FreefallAppKit"]),
    ],
    targets: [
        .target(
            name: "FreefallCore",
            path: "Sources/FreefallCore"
        ),
        .target(
            name: "FreefallAX",
            dependencies: ["FreefallCore"],
            path: "Sources/FreefallAX"
        ),
        .target(
            name: "FreefallCapture",
            dependencies: ["FreefallCore"],
            path: "Sources/FreefallCapture"
        ),
        .target(
            name: "FreefallControl",
            dependencies: ["FreefallCore", "FreefallAX"],
            path: "Sources/FreefallControl"
        ),
        .target(
            name: "FreefallAppKit",
            dependencies: ["FreefallCore", "FreefallAX", "FreefallCapture", "FreefallControl"],
            path: "Sources/FreefallApp/Kit"
        ),
        .executableTarget(
            name: "FreefallApp",
            dependencies: ["FreefallAppKit", "FreefallCore"],
            path: "Sources/FreefallApp/Main"
        ),
        .testTarget(
            name: "FreefallCoreTests",
            dependencies: ["FreefallCore"],
            path: "Tests/FreefallCoreTests"
        ),
        .testTarget(
            name: "FreefallAXTests",
            dependencies: ["FreefallAX"],
            path: "Tests/FreefallAXTests"
        ),
        .testTarget(
            name: "FreefallCaptureTests",
            dependencies: ["FreefallCapture"],
            path: "Tests/FreefallCaptureTests"
        ),
        .testTarget(
            name: "FreefallControlTests",
            dependencies: ["FreefallControl"],
            path: "Tests/FreefallControlTests"
        ),
        .testTarget(
            name: "FreefallAppTests",
            dependencies: ["FreefallAppKit", "FreefallCore", "FreefallAX", "FreefallCapture", "FreefallControl"],
            path: "Tests/FreefallAppTests"
        ),
    ],
    swiftLanguageVersions: [.v5]
)
