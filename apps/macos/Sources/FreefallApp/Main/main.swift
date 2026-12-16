// Entry point of the Freefall menu-bar app.
//
// On macOS this launches the SwiftUI app defined in FreefallAppKit
// (`FreefallMacApp`). On other platforms the package still builds (for the
// Linux CI that tests the platform-independent modules) and the executable
// only reports that the client is macOS-only.
import FreefallAppKit
import FreefallCore

#if os(macOS)
MainActor.assumeIsolated {
    FreefallMacApp.main()
}
#else
print("\(AppInfo.productName) \(FreefallCore.protocolVersion): the client app runs on macOS 14+ only.")
#endif
