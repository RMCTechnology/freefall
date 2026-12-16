import Foundation
import FreefallCore

/// A macOS privacy permission Freefall asks for (NFR-09: least privilege,
/// plain-language explanations shown before the system prompt).
public enum PermissionKind: String, Sendable, Hashable, CaseIterable, Identifiable {
    /// Microphone: needed to talk to Freefall (typing works without it).
    case microphone
    /// Accessibility: needed to read app UI and act.
    case accessibility
    /// Input Monitoring: needed to notice physical input and stop instantly (takeover, Esc twice).
    case inputMonitoring
    /// Screen Recording: optional vision fallback for apps without accessibility support.
    case screenRecording

    public var id: String { rawValue }

    /// How important the permission is.
    public var importance: PermissionImportance {
        switch self {
        case .accessibility: return .required
        case .inputMonitoring: return .recommended
        case .microphone, .screenRecording: return .optional
        }
    }

    /// The System Settings pane (Privacy & Security) for this permission.
    public var settingsURL: URL {
        let anchor: String
        switch self {
        case .microphone: anchor = "Privacy_Microphone"
        case .accessibility: anchor = "Privacy_Accessibility"
        case .inputMonitoring: anchor = "Privacy_ListenEvent"
        case .screenRecording: anchor = "Privacy_ScreenCapture"
        }
        // Static, well-formed URL; force-unwrap cannot fail.
        return URL(string: "x-apple.systempreferences:com.apple.preference.security?\(anchor)")!
    }
}

/// How important a permission is for the product to work.
public enum PermissionImportance: String, Sendable, Hashable {
    case required, recommended, optional
}

/// Authorisation state of one permission.
public enum PermissionStatus: String, Sendable, Hashable {
    /// Allowed.
    case granted
    /// Refused (or revoked); only System Settings can change it now.
    case denied
    /// The user has not been asked yet.
    case notDetermined
}

/// Checks and requests permissions; the macOS implementation is
/// `SystemPermissionChecker`, tests use fakes.
public protocol PermissionChecker: Sendable {
    /// Current status (no prompt).
    func status(of kind: PermissionKind) async -> PermissionStatus
    /// Trigger the system prompt (or registration in System Settings) and
    /// return the status afterwards.
    func request(_ kind: PermissionKind) async -> PermissionStatus
    /// Open the System Settings pane for `kind`.
    func openSettings(for kind: PermissionKind) async
}

/// Which permissions to ask for, in which order.
public enum PermissionPlan {
    /// Request order from `docs/compliance/permission-explanations.md`:
    /// Microphone (to talk), Accessibility (to act), then Input Monitoring
    /// (to stop instantly on takeover); Screen Recording last and only when the
    /// workspace allows the frame fallback (`allowFrameStreaming`).
    public static func steps(allowFrameStreaming: Bool) -> [PermissionKind] {
        var steps: [PermissionKind] = [.microphone, .accessibility, .inputMonitoring]
        if allowFrameStreaming { steps.append(.screenRecording) }
        return steps
    }

    /// The capabilities announced in `session.start` for a set of statuses.
    public static func capabilities(
        statuses: [PermissionKind: PermissionStatus],
        allowFrameStreaming: Bool = true,
        browserExtension: ClientCapabilities.BrowserExtension = .init(available: false),
        maxFps: Int = Limits.maxFps
    ) -> ClientCapabilities {
        ClientCapabilities(
            accessibility: statuses[.accessibility] == .granted,
            screenRecording: allowFrameStreaming && statuses[.screenRecording] == .granted,
            microphone: statuses[.microphone] == .granted,
            browserExtension: browserExtension,
            axDiff: true,
            audioOutput: true,
            overlays: true,
            scripts: statuses[.accessibility] == .granted,
            maxFps: max(Limits.minFps, min(Limits.maxFps, maxFps))
        )
    }
}

/// The explanation shown before a permission prompt.
public struct PermissionExplanation: Sendable, Hashable {
    public var title: String
    public var body: String
    /// The "what we do not do" line.
    public var reassurance: String
    /// How to enable it in System Settings (when the system prompt is not enough).
    public var steps: String?
    public var primaryButton: String
    public var secondaryButton: String
    /// Shown when the permission is denied.
    public var deniedText: String
}

/// Permission texts from `docs/compliance/permission-explanations.md` (EN/TR).
///
/// Input Monitoring is not in that document yet; its text follows the same
/// structure and needs the same legal review.
public enum PermissionTexts {
    /// `NSMicrophoneUsageDescription` (must match `Resources/Info.plist`).
    public static let microphoneUsageDescription = LocalizedText(
        en: "Freefall listens to your voice during a session so you can give spoken instructions. Audio is not recorded or stored.",
        tr: "Freefall, sözlü talimat verebilmeniz için oturum sırasında sesinizi dinler. Ses kaydedilmez veya saklanmaz."
    )

    /// The explanation for `kind` in `lang`.
    public static func explanation(for kind: PermissionKind, lang: Lang) -> PermissionExplanation {
        switch (kind, lang) {
        case (.accessibility, .en):
            return PermissionExplanation(
                title: "Let Freefall use Accessibility",
                body: "Freefall uses Accessibility to read the names and text of buttons, fields and menus in the app you are using, and to click and type for you when you ask. This is how it works fast without watching your whole screen.",
                reassurance: "It never reads password fields, and it ignores apps you block. You can stop it any time by touching your mouse or keyboard.",
                steps: "Open System Settings, Privacy & Security, Accessibility, then turn on Freefall.",
                primaryButton: "Open System Settings",
                secondaryButton: "Not now",
                deniedText: "Without Accessibility, Freefall can talk with you but cannot see or control apps."
            )
        case (.accessibility, .tr):
            return PermissionExplanation(
                title: "Freefall için Erişilebilirlik izni verin",
                body: "Freefall, kullandığınız uygulamadaki düğme, alan ve menülerin adlarını ve metinlerini okumak, siz istediğinizde sizin yerinize tıklayıp yazmak için Erişilebilirlik iznini kullanır. Tüm ekranınızı izlemeden hızlı çalışmasını bu sağlar.",
                reassurance: "Parola alanlarını asla okumaz, engellediğiniz uygulamaları yok sayar. Fareye veya klavyeye dokunarak istediğiniz an durdurabilirsiniz.",
                steps: "Sistem Ayarları, Gizlilik ve Güvenlik, Erişilebilirlik bölümünü açın ve Freefall'u etkinleştirin.",
                primaryButton: "Sistem Ayarları'nı Aç",
                secondaryButton: "Şimdi Değil",
                deniedText: "Erişilebilirlik izni olmadan Freefall sizinle konuşabilir ancak uygulamaları göremez veya kontrol edemez."
            )
        case (.screenRecording, .en):
            return PermissionExplanation(
                title: "Let Freefall see your screen (optional)",
                body: "Some apps, such as drawing tools and games, do not describe themselves to Accessibility. For these, Freefall can look at a small, compressed view of the screen. Without this permission Freefall still works in most apps.",
                reassurance: "Apps you block and sensitive areas are blanked on your Mac before anything is sent. Screenshots are not saved or recorded.",
                steps: "Open System Settings, Privacy & Security, Screen & System Audio Recording, then turn on Freefall. macOS may ask you to restart the app.",
                primaryButton: "Open System Settings",
                secondaryButton: "Skip",
                deniedText: "Freefall will not be able to work in apps that do not support Accessibility."
            )
        case (.screenRecording, .tr):
            return PermissionExplanation(
                title: "Freefall'un ekranınızı görmesine izin verin (isteğe bağlı)",
                body: "Çizim araçları ve oyunlar gibi bazı uygulamalar kendilerini Erişilebilirlik'e tanıtmaz. Bunlar için Freefall ekranın küçük, sıkıştırılmış bir görüntüsüne bakabilir. Bu izin olmadan da Freefall çoğu uygulamada çalışır.",
                reassurance: "Engellediğiniz uygulamalar ve hassas alanlar, hiçbir şey gönderilmeden önce Mac'inizde karartılır. Ekran görüntüleri kaydedilmez veya saklanmaz.",
                steps: "Sistem Ayarları, Gizlilik ve Güvenlik, Ekran ve Sistem Sesi Kaydı bölümünü açın ve Freefall'u etkinleştirin. macOS uygulamayı yeniden başlatmanızı isteyebilir.",
                primaryButton: "Sistem Ayarları'nı Aç",
                secondaryButton: "Atla",
                deniedText: "Freefall, Erişilebilirlik desteklemeyen uygulamalarda çalışamaz."
            )
        case (.microphone, .en):
            return PermissionExplanation(
                title: "Let Freefall hear you",
                body: "Freefall listens to your voice so you can tell it what to do. It listens only while a session is on, which is shown by the status pill on your screen.",
                reassurance: "Your voice is not recorded or stored. It is sent securely to a speech service to be understood and then discarded.",
                steps: nil,
                primaryButton: "Allow Microphone",
                secondaryButton: "Not now",
                deniedText: "Without the microphone you can still type requests to Freefall."
            )
        case (.microphone, .tr):
            return PermissionExplanation(
                title: "Freefall'un sizi duymasına izin verin",
                body: "Freefall, ne yapması gerektiğini söyleyebilmeniz için sesinizi dinler. Yalnızca bir oturum açıkken dinler; bu durum ekranınızdaki durum göstergesinde görünür.",
                reassurance: "Sesiniz kaydedilmez veya saklanmaz. Anlaşılması için güvenli biçimde bir konuşma hizmetine gönderilir ve ardından silinir.",
                steps: nil,
                primaryButton: "Mikrofona İzin Ver",
                secondaryButton: "Şimdi Değil",
                deniedText: "Mikrofon olmadan da Freefall'a yazarak istek gönderebilirsiniz."
            )
        case (.inputMonitoring, .en):
            return PermissionExplanation(
                title: "Let Freefall notice when you take over",
                body: "Freefall watches for your own mouse and keyboard activity so it can stop the moment you move the mouse, click or type, and so pressing Esc twice ends a session.",
                reassurance: "It does not record what you type or send your keystrokes anywhere. It only notices that you used the mouse or keyboard.",
                steps: "Open System Settings, Privacy & Security, Input Monitoring, then turn on Freefall. macOS may ask you to restart the app.",
                primaryButton: "Open System Settings",
                secondaryButton: "Not now",
                deniedText: "Without Input Monitoring, Freefall cannot stop automatically when you touch the mouse or keyboard. Use the stop button or the hotkey instead."
            )
        case (.inputMonitoring, .tr):
            return PermissionExplanation(
                title: "Kontrolü aldığınızda Freefall'un bunu fark etmesine izin verin",
                body: "Freefall, fareyi oynattığınız, tıkladığınız veya yazdığınız anda durabilmek ve iki kez Esc'ye basıldığında oturumu bitirebilmek için kendi fare ve klavye etkinliğinizi izler.",
                reassurance: "Yazdıklarınızı kaydetmez ve tuş vuruşlarınızı hiçbir yere göndermez. Yalnızca fareyi veya klavyeyi kullandığınızı fark eder.",
                steps: "Sistem Ayarları, Gizlilik ve Güvenlik, Girdi İzleme bölümünü açın ve Freefall'u etkinleştirin. macOS uygulamayı yeniden başlatmanızı isteyebilir.",
                primaryButton: "Sistem Ayarları'nı Aç",
                secondaryButton: "Şimdi Değil",
                deniedText: "Girdi İzleme izni olmadan Freefall, fareye veya klavyeye dokunduğunuzda otomatik olarak duramaz. Bunun yerine durdurma düğmesini veya kısayolu kullanın."
            )
        }
    }
}
