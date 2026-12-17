// swift-tools-version: 5.10
//
// Live integration test for the Freefall Swift client core.
//
// `SwiftLive` links the real `FreefallCore` (URLSession WebSocket transport,
// `SessionClient`, `SessionController`) and runs it against a real gateway
// started by `src/run.ts` (`pnpm --filter @freefall/swift-live test`).
import PackageDescription

let package = Package(
    name: "SwiftLive",
    platforms: [
        .macOS(.v14),
    ],
    dependencies: [
        .package(name: "Freefall", path: "../../apps/macos"),
    ],
    targets: [
        .executableTarget(
            name: "SwiftLive",
            dependencies: [.product(name: "FreefallCore", package: "Freefall")],
            path: "Sources/SwiftLive"
        ),
    ],
    swiftLanguageVersions: [.v5]
)
