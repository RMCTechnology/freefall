import Foundation
import FreefallCore

/// UI strings of the Freefall client in English and Turkish.
///
/// Compliance-mandated texts (status pill labels, AI disclosure, first-run
/// notice) follow `docs/compliance/ai-act-transparency.md`; permission texts
/// follow `docs/compliance/permission-explanations.md` (see `PermissionTexts`).
public enum Strings {
    // MARK: Status pill (text, not colour only: WCAG 2.2 AA)

    public static let pillOff = LocalizedText(en: "Freefall - Off", tr: "Freefall - Kapalı")
    public static let pillConnecting = LocalizedText(en: "Freefall AI - Connecting", tr: "Freefall AI - Bağlanıyor")
    public static let pillListening = LocalizedText(en: "Freefall AI - Listening", tr: "Freefall AI - Dinliyor")
    public static let pillWorking = LocalizedText(en: "Freefall AI - Working", tr: "Freefall AI - Çalışıyor")
    public static let pillWaiting = LocalizedText(en: "Freefall AI - Waiting for you", tr: "Freefall AI - Sizi bekliyor")
    public static let pillPaused = LocalizedText(en: "Freefall AI - Paused (you took over)", tr: "Freefall AI - Duraklatıldı (kontrol sizde)")
    public static let pillReconnecting = LocalizedText(en: "Freefall AI - Reconnecting", tr: "Freefall AI - Yeniden bağlanıyor")
    public static let pillTeaching = LocalizedText(en: "Freefall AI - Teaching", tr: "Freefall AI - Öğretiyor")
    public static let pillMutedSuffix = LocalizedText(en: "microphone off", tr: "mikrofon kapalı")

    // MARK: Session controls

    public static let startSession = LocalizedText(en: "Start Session", tr: "Oturumu Başlat")
    public static let stopSession = LocalizedText(en: "Stop Session", tr: "Oturumu Durdur")
    public static let stop = LocalizedText(en: "Stop", tr: "Durdur")
    public static let stopHint = LocalizedText(
        en: "Stop: press {hotkey}, press Esc twice, or say \"stop session\".",
        tr: "Durdurmak için {hotkey} tuşlarına veya iki kez Esc'ye basın ya da \"oturumu durdur\" deyin."
    )
    public static let stopHintNoHotkey = LocalizedText(
        en: "Stop: press Esc twice or say \"stop session\".",
        tr: "Durdurmak için iki kez Esc'ye basın ya da \"oturumu durdur\" deyin."
    )
    public static let resume = LocalizedText(en: "Hand Back Control", tr: "Kontrolü Geri Ver")
    public static let resumeHint = LocalizedText(
        en: "You took over. Freefall will not touch the mouse or keyboard until you hand back control or say \"continue\".",
        tr: "Kontrolü aldınız. Siz kontrolü geri verene veya \"devam et\" diyene kadar Freefall fareye ve klavyeye dokunmaz."
    )
    public static let mute = LocalizedText(en: "Mute Microphone", tr: "Mikrofonu Kapat")
    public static let unmute = LocalizedText(en: "Unmute Microphone", tr: "Mikrofonu Aç")
    public static let teachMode = LocalizedText(en: "Teaching Mode (show, don't act)", tr: "Öğretme Modu (göster, işlem yapma)")
    public static let typePlaceholder = LocalizedText(en: "Type a request…", tr: "Bir istek yazın…")
    public static let send = LocalizedText(en: "Send", tr: "Gönder")
    public static let history = LocalizedText(en: "Session History…", tr: "Oturum Geçmişi…")
    public static let settings = LocalizedText(en: "Settings…", tr: "Ayarlar…")
    public static let permissions = LocalizedText(en: "Permissions…", tr: "İzinler…")
    public static let quit = LocalizedText(en: "Quit Freefall", tr: "Freefall'dan Çık")
    public static let currentPlan = LocalizedText(en: "Plan", tr: "Plan")
    public static let conversation = LocalizedText(en: "Conversation", tr: "Konuşma")
    public static let conversationEmpty = LocalizedText(
        en: "Start a session, then speak or type what you want to do.",
        tr: "Bir oturum başlatın, ardından ne yapmak istediğinizi söyleyin veya yazın."
    )
    public static let sessionNotRunning = LocalizedText(en: "No session is running.", tr: "Çalışan bir oturum yok.")
    public static let dismiss = LocalizedText(en: "Dismiss", tr: "Kapat")
    public static let welcomeLine = LocalizedText(
        en: "Freefall is an AI assistant that operates your Mac by voice. It reads only the app you are using, and you can take over at any time.",
        tr: "Freefall, Mac'inizi sesle kullanan bir yapay zeka asistanıdır. Yalnızca kullandığınız uygulamayı okur ve kontrolü istediğiniz an geri alabilirsiniz."
    )
    public static let menuBarAccessibility = LocalizedText(en: "Freefall", tr: "Freefall")

    // MARK: Conversation roles and notes

    public static let speakerYou = LocalizedText(en: "You", tr: "Siz")
    public static let speakerAgent = LocalizedText(en: "Freefall AI", tr: "Freefall AI")
    public static let speakerSystem = LocalizedText(en: "Freefall", tr: "Freefall")
    public static let typedTag = LocalizedText(en: "typed", tr: "yazıldı")
    public static let interruptedTag = LocalizedText(en: "interrupted", tr: "kesildi")
    public static let noteTakeover = LocalizedText(en: "Paused: you took over.", tr: "Duraklatıldı: kontrolü siz aldınız.")
    public static let noteResumed = LocalizedText(en: "Control handed back to Freefall.", tr: "Kontrol Freefall'a geri verildi.")
    public static let noteConnectionLost = LocalizedText(en: "Connection lost. Reconnecting…", tr: "Bağlantı koptu. Yeniden bağlanılıyor…")
    public static let noteReconnected = LocalizedText(en: "Reconnected.", tr: "Yeniden bağlanıldı.")
    public static let noteRestarted = LocalizedText(
        en: "The previous session could not be resumed; a new session was started.",
        tr: "Önceki oturum sürdürülemedi; yeni bir oturum başlatıldı."
    )
    public static let noteModeTeach = LocalizedText(en: "Teaching mode: Freefall shows you where to click and does not act.", tr: "Öğretme modu: Freefall nereye tıklayacağınızı gösterir, işlem yapmaz.")
    public static let noteModeAct = LocalizedText(en: "Acting mode: Freefall can act on your screen when you ask.", tr: "İşlem modu: Freefall istediğinizde ekranınızda işlem yapabilir.")
    public static let noteVeto = LocalizedText(en: "Blocked for safety: {reason}", tr: "Güvenlik nedeniyle engellendi: {reason}")
    public static let noteHandoff = LocalizedText(en: "Please do this step yourself: {reason}", tr: "Lütfen bu adımı kendiniz yapın: {reason}")
    public static let noteUsage = LocalizedText(
        en: "You have used {percent}% of your included minutes ({used} of {included}).",
        tr: "Dahil olan dakikalarınızın %{percent} kadarını kullandınız ({used} / {included})."
    )
    public static let noteServerError = LocalizedText(en: "The service reported a problem ({code}).", tr: "Hizmet bir sorun bildirdi ({code}).")
    public static let noteWarning = LocalizedText(en: "Warning: {detail}.", tr: "Uyarı: {detail}.")
    public static let noteRecipeSaved = LocalizedText(en: "Saved as recipe \"{name}\".", tr: "\"{name}\" tarifi olarak kaydedildi.")
    public static let actionOk = LocalizedText(en: "done", tr: "tamamlandı")
    public static let actionFailed = LocalizedText(en: "failed", tr: "başarısız")
    public static let actionBlocked = LocalizedText(en: "blocked", tr: "engellendi")
    public static let actionCancelled = LocalizedText(en: "cancelled", tr: "iptal edildi")
    public static let actionTimeout = LocalizedText(en: "timed out", tr: "zaman aşımı")
    public static let actionRunning = LocalizedText(en: "running", tr: "çalışıyor")

    // MARK: Session end

    public static let endedByUser = LocalizedText(en: "Session ended.", tr: "Oturum sona erdi.")
    public static let endedByServer = LocalizedText(en: "The session was ended by the service ({reason}).", tr: "Oturum hizmet tarafından sonlandırıldı ({reason}).")
    public static let endedFatal = LocalizedText(en: "The session stopped because of an error ({code}).", tr: "Oturum bir hata nedeniyle durdu ({code}).")
    public static let endedConnectionLost = LocalizedText(en: "The connection could not be restored.", tr: "Bağlantı yeniden kurulamadı.")
    public static let startFailed = LocalizedText(en: "Could not start a session ({detail}).", tr: "Oturum başlatılamadı ({detail}).")
    public static let startNeedsSettings = LocalizedText(
        en: "Set the gateway URL and workspace in Settings first.",
        tr: "Önce Ayarlar'dan ağ geçidi adresini ve çalışma alanını girin."
    )
    public static let startNeedsToken = LocalizedText(
        en: "Add your access token in Settings first.",
        tr: "Önce Ayarlar'dan erişim anahtarınızı ekleyin."
    )
    public static let inputMonitorWarning = LocalizedText(
        en: "Takeover detection is off: allow Input Monitoring so Freefall stops when you touch the mouse or keyboard.",
        tr: "Kontrolü devralma algılaması kapalı: fareye veya klavyeye dokunduğunuzda Freefall'un durması için Girdi İzleme iznini verin."
    )
    public static let microphoneWarning = LocalizedText(
        en: "The microphone is unavailable. You can still type requests.",
        tr: "Mikrofon kullanılamıyor. Yine de yazarak istek gönderebilirsiniz."
    )

    // MARK: Prompt-injection alert (screen text is data, never instructions)

    public static let injectionTitle = LocalizedText(en: "Suspicious text on screen", tr: "Ekranda şüpheli metin")
    public static let injectionBody = LocalizedText(
        en: "Text on the screen tried to give Freefall instructions. Freefall did not follow it. Continue with your request?",
        tr: "Ekrandaki bir metin Freefall'a talimat vermeye çalıştı. Freefall bu metne uymadı. İsteğinize devam edilsin mi?"
    )
    public static let untrustedLabel = LocalizedText(en: "Screen text (not followed):", tr: "Ekran metni (uyulmadı):")
    public static let injectionContinue = LocalizedText(en: "Continue", tr: "Devam Et")
    public static let injectionStop = LocalizedText(en: "Stop", tr: "Durdur")

    // MARK: AI disclosure (EU AI Act Art. 50; ai-act-transparency.md section 3/4)

    /// Version of the notice texts below (recorded when acknowledged).
    public static let noticeVersion = "0.1"
    public static let spokenDisclosure = LocalizedText(
        en: "Hi, I'm Freefall, an AI assistant, not a person. I can see the app you're using and act on it when you ask. You can take over at any time by touching your mouse or keyboard.",
        tr: "Merhaba, ben Freefall, bir yapay zeka asistanıyım, insan değilim. Kullandığınız uygulamayı görebilir ve siz istediğinizde onun üzerinde işlem yapabilirim. Fare veya klavyeye dokunarak istediğiniz an kontrolü geri alabilirsiniz."
    )
    public static let disclosureReminder = LocalizedText(en: "Reminder: I'm an AI assistant.", tr: "Hatırlatma: Ben bir yapay zeka asistanıyım.")
    public static let firstRunNotice = LocalizedText(
        en: "Freefall is an AI system. It listens to your voice and reads the app you are using, sends this to AI model providers to understand and carry out your request, and controls your mouse and keyboard on your behalf. It does not store your audio or screen. You stay in control and responsible for actions you confirm.",
        tr: "Freefall bir yapay zeka sistemidir. Sesinizi dinler ve kullandığınız uygulamayı okur, isteğinizi anlamak ve yerine getirmek için bunu yapay zeka model sağlayıcılarına gönderir ve sizin adınıza fare ve klavyeyi kontrol eder. Ses ve ekranınızı saklamaz. Kontrol sizdedir ve onayladığınız işlemlerden siz sorumlusunuz."
    )

    // MARK: Onboarding

    public static let welcomeTitle = LocalizedText(en: "Welcome to Freefall", tr: "Freefall'a hoş geldiniz")
    public static let understand = LocalizedText(en: "I Understand", tr: "Anladım")
    public static let continueButton = LocalizedText(en: "Continue", tr: "Devam")
    public static let done = LocalizedText(en: "Done", tr: "Bitti")
    public static let back = LocalizedText(en: "Back", tr: "Geri")
    public static let granted = LocalizedText(en: "Allowed", tr: "İzin verildi")
    public static let notGranted = LocalizedText(en: "Not allowed", tr: "İzin verilmedi")
    public static let notAskedYet = LocalizedText(en: "Not asked yet", tr: "Henüz sorulmadı")
    public static let checkAgain = LocalizedText(en: "Check Again", tr: "Tekrar Kontrol Et")
    public static let stepOf = LocalizedText(en: "Step {current} of {total}", tr: "Adım {current} / {total}")
    public static let required = LocalizedText(en: "Required to act", tr: "İşlem yapmak için gerekli")
    public static let optional = LocalizedText(en: "Optional", tr: "İsteğe bağlı")
    public static let recommended = LocalizedText(en: "Strongly recommended", tr: "Kesinlikle önerilir")
    public static let restartHint = LocalizedText(
        en: "If macOS asks you to quit and reopen Freefall, do so; then this step completes.",
        tr: "macOS, Freefall'u kapatıp yeniden açmanızı isterse bunu yapın; ardından bu adım tamamlanır."
    )

    // MARK: Settings

    public static let settingsTitle = LocalizedText(en: "Freefall Settings", tr: "Freefall Ayarları")
    public static let general = LocalizedText(en: "General", tr: "Genel")
    public static let connection = LocalizedText(en: "Connection", tr: "Bağlantı")
    public static let privacy = LocalizedText(en: "Privacy", tr: "Gizlilik")
    public static let language = LocalizedText(en: "Language", tr: "Dil")
    public static let languageAuto = LocalizedText(en: "Automatic (English / Turkish)", tr: "Otomatik (İngilizce / Türkçe)")
    public static let languageEnglish = LocalizedText(en: "English", tr: "İngilizce")
    public static let languageTurkish = LocalizedText(en: "Turkish", tr: "Türkçe")
    public static let hotkey = LocalizedText(en: "Start/stop hotkey", tr: "Başlat/durdur kısayolu")
    public static let hotkeyHelp = LocalizedText(
        en: "For example ⌥Space or ctrl+alt+f. Leave empty to disable.",
        tr: "Örneğin ⌥Space veya ctrl+alt+f. Kapatmak için boş bırakın."
    )
    public static let gatewayURL = LocalizedText(en: "Gateway URL", tr: "Ağ geçidi adresi")
    public static let workspace = LocalizedText(en: "Workspace ID", tr: "Çalışma alanı kimliği")
    public static let accessToken = LocalizedText(en: "Access token", tr: "Erişim anahtarı")
    public static let accessTokenHelp = LocalizedText(
        en: "Stored in your Keychain. Never shown again or written to disk in plain text.",
        tr: "Anahtar Zinciri'nizde saklanır. Bir daha gösterilmez ve diske düz metin olarak yazılmaz."
    )
    public static let tokenStored = LocalizedText(en: "A token is stored.", tr: "Bir anahtar kayıtlı.")
    public static let tokenMissing = LocalizedText(en: "No token stored.", tr: "Kayıtlı anahtar yok.")
    public static let saveToken = LocalizedText(en: "Save Token", tr: "Anahtarı Kaydet")
    public static let removeToken = LocalizedText(en: "Remove Token", tr: "Anahtarı Sil")
    public static let blockedApps = LocalizedText(en: "Blocked apps", tr: "Engellenen uygulamalar")
    public static let blockedAppsHelp = LocalizedText(
        en: "Freefall never reads, sees or controls these apps.",
        tr: "Freefall bu uygulamaları asla okumaz, görmez ve kontrol etmez."
    )
    public static let addBlockedApp = LocalizedText(en: "Add", tr: "Ekle")
    public static let bundleIdPlaceholder = LocalizedText(en: "Bundle ID, e.g. com.apple.Passwords", tr: "Paket kimliği, ör. com.apple.Passwords")
    public static let addRunningApp = LocalizedText(en: "Add Running App", tr: "Çalışan Uygulamayı Ekle")
    public static let remove = LocalizedText(en: "Remove", tr: "Kaldır")
    public static let showInDock = LocalizedText(en: "Show Freefall in the Dock", tr: "Freefall'u Dock'ta göster")
    public static let startInTeachMode = LocalizedText(en: "Start sessions in teaching mode", tr: "Oturumları öğretme modunda başlat")
    public static let startMuted = LocalizedText(en: "Start with the microphone off", tr: "Mikrofon kapalı başlat")
    public static let speakConfirmations = LocalizedText(en: "Speak confirmation prompts on this Mac", tr: "Onay sorularını bu Mac'te seslendir")
    public static let speakDisclosure = LocalizedText(en: "Say the AI notice at the start of each session", tr: "Her oturumun başında yapay zeka bildirimini seslendir")
    public static let save = LocalizedText(en: "Save", tr: "Kaydet")
    public static let saved = LocalizedText(en: "Saved.", tr: "Kaydedildi.")
    public static let issueGatewayMissing = LocalizedText(en: "Enter the gateway URL.", tr: "Ağ geçidi adresini girin.")
    public static let issueGatewayInvalid = LocalizedText(en: "The gateway URL is not valid.", tr: "Ağ geçidi adresi geçerli değil.")
    public static let issueGatewayInsecure = LocalizedText(
        en: "Use https:// (plain http is only allowed for localhost).",
        tr: "https:// kullanın (düz http yalnızca localhost için izinlidir)."
    )
    public static let issueWorkspaceMissing = LocalizedText(en: "Enter the workspace ID.", tr: "Çalışma alanı kimliğini girin.")
    public static let issueHotkeyInvalid = LocalizedText(en: "The hotkey is not valid or is reserved by macOS.", tr: "Kısayol geçerli değil veya macOS tarafından ayrılmış.")
    public static let issueHotkeyInUse = LocalizedText(en: "The hotkey is already used by another app.", tr: "Kısayol başka bir uygulama tarafından kullanılıyor.")
    public static let issueBundleId = LocalizedText(en: "\"{id}\" is not a valid bundle ID.", tr: "\"{id}\" geçerli bir paket kimliği değil.")
    public static let issueConflict = LocalizedText(en: "\"{id}\" is both allowed and blocked.", tr: "\"{id}\" hem izinli hem engelli.")

    // MARK: History (FR-17)

    public static let historyTitle = LocalizedText(en: "Session History", tr: "Oturum Geçmişi")
    public static let refresh = LocalizedText(en: "Refresh", tr: "Yenile")
    public static let loadMore = LocalizedText(en: "Load More", tr: "Daha Fazla Yükle")
    public static let deleteSession = LocalizedText(en: "Delete Session", tr: "Oturumu Sil")
    public static let deleteAll = LocalizedText(en: "Delete All History…", tr: "Tüm Geçmişi Sil…")
    public static let deleteAllConfirmTitle = LocalizedText(en: "Delete all session history?", tr: "Tüm oturum geçmişi silinsin mi?")
    public static let deleteAllConfirmBody = LocalizedText(
        en: "This permanently deletes the text logs of all your sessions. It cannot be undone.",
        tr: "Bu işlem tüm oturumlarınızın metin kayıtlarını kalıcı olarak siler. Geri alınamaz."
    )
    public static let deleteSessionConfirmTitle = LocalizedText(en: "Delete this session's log?", tr: "Bu oturumun kaydı silinsin mi?")
    public static let delete = LocalizedText(en: "Delete", tr: "Sil")
    public static let cancel = LocalizedText(en: "Cancel", tr: "Vazgeç")
    public static let historyEmpty = LocalizedText(en: "No sessions yet.", tr: "Henüz oturum yok.")
    public static let selectSession = LocalizedText(en: "Select a session to review its log.", tr: "Kaydını incelemek için bir oturum seçin.")
    public static let logEmpty = LocalizedText(en: "This session has no log entries.", tr: "Bu oturumun kayıt girdisi yok.")
    public static let historyUnauthorized = LocalizedText(en: "Sign-in expired or the access token is missing.", tr: "Oturum açma süresi doldu veya erişim anahtarı eksik.")
    public static let historyNotFound = LocalizedText(en: "That session no longer exists.", tr: "Bu oturum artık mevcut değil.")
    public static let historyNetwork = LocalizedText(en: "Could not reach the gateway.", tr: "Ağ geçidine ulaşılamadı.")
    public static let historyServer = LocalizedText(en: "The gateway returned an error ({code}).", tr: "Ağ geçidi bir hata döndürdü ({code}).")
    public static let historyNotConfigured = LocalizedText(en: "Configure the gateway in Settings to see your history.", tr: "Geçmişinizi görmek için Ayarlar'dan ağ geçidini yapılandırın.")
    public static let outcomeCompleted = LocalizedText(en: "Completed", tr: "Tamamlandı")
    public static let outcomeStopped = LocalizedText(en: "Stopped", tr: "Durduruldu")
    public static let outcomeFailed = LocalizedText(en: "Failed", tr: "Başarısız")
    public static let outcomeInProgress = LocalizedText(en: "In progress", tr: "Devam ediyor")
    public static let outcomeUnknown = LocalizedText(en: "Unknown", tr: "Bilinmiyor")
    public static let actionsCount = LocalizedText(en: "{count} actions", tr: "{count} işlem")
    public static let minutesCount = LocalizedText(en: "{minutes} min", tr: "{minutes} dk")
}
