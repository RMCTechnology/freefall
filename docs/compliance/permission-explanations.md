# macOS Permission Explanations - DRAFT

> **DRAFT, requires legal review.** For use by the macOS client (A16) when requesting Accessibility, Screen Recording and Microphone permissions (NFR-09: least privilege, plain explanations). Show these before triggering the system prompt. Keep strings short; each has a title, body, "what we do not do" line, and buttons. The Info.plist usage string for the microphone is also given.

Request order: Microphone (needed to talk), Accessibility (needed to act), Screen Recording last and only if the user enables the screen-video fallback (it is not needed for most apps).

## 1. Accessibility

**EN**
- Title: "Let Freefall use Accessibility"
- Body: "Freefall uses Accessibility to read the names and text of buttons, fields and menus in the app you are using, and to click and type for you when you ask. This is how it works fast without watching your whole screen."
- Not: "It never reads password fields, and it ignores apps you block. You can stop it any time by touching your mouse or keyboard."
- Steps: "Open System Settings, Privacy & Security, Accessibility, then turn on Freefall."
- Buttons: "Open System Settings" / "Not now"
- If denied: "Without Accessibility, Freefall can talk with you but cannot see or control apps."

**TR**
- Başlık: "Freefall için Erişilebilirlik izni verin"
- Metin: "Freefall, kullandığınız uygulamadaki düğme, alan ve menülerin adlarını ve metinlerini okumak, siz istediğinizde sizin yerinize tıklayıp yazmak için Erişilebilirlik iznini kullanır. Tüm ekranınızı izlemeden hızlı çalışmasını bu sağlar."
- Yapmadığı şeyler: "Parola alanlarını asla okumaz, engellediğiniz uygulamaları yok sayar. Fareye veya klavyeye dokunarak istediğiniz an durdurabilirsiniz."
- Adımlar: "Sistem Ayarları, Gizlilik ve Güvenlik, Erişilebilirlik bölümünü açın ve Freefall'u etkinleştirin."
- Düğmeler: "Sistem Ayarları'nı Aç" / "Şimdi Değil"
- Reddedilirse: "Erişilebilirlik izni olmadan Freefall sizinle konuşabilir ancak uygulamaları göremez veya kontrol edemez."

## 2. Screen Recording

**EN**
- Title: "Let Freefall see your screen (optional)"
- Body: "Some apps, such as drawing tools and games, do not describe themselves to Accessibility. For these, Freefall can look at a small, compressed view of the screen. Without this permission Freefall still works in most apps."
- Not: "Apps you block and sensitive areas are blanked on your Mac before anything is sent. Screenshots are not saved or recorded."
- Steps: "Open System Settings, Privacy & Security, Screen & System Audio Recording, then turn on Freefall. macOS may ask you to restart the app."
- Buttons: "Open System Settings" / "Skip"
- If denied: "Freefall will not be able to work in apps that do not support Accessibility."

**TR**
- Başlık: "Freefall'un ekranınızı görmesine izin verin (isteğe bağlı)"
- Metin: "Çizim araçları ve oyunlar gibi bazı uygulamalar kendilerini Erişilebilirlik'e tanıtmaz. Bunlar için Freefall ekranın küçük, sıkıştırılmış bir görüntüsüne bakabilir. Bu izin olmadan da Freefall çoğu uygulamada çalışır."
- Yapmadığı şeyler: "Engellediğiniz uygulamalar ve hassas alanlar, hiçbir şey gönderilmeden önce Mac'inizde karartılır. Ekran görüntüleri kaydedilmez veya saklanmaz."
- Adımlar: "Sistem Ayarları, Gizlilik ve Güvenlik, Ekran ve Sistem Sesi Kaydı bölümünü açın ve Freefall'u etkinleştirin. macOS uygulamayı yeniden başlatmanızı isteyebilir."
- Düğmeler: "Sistem Ayarları'nı Aç" / "Atla"
- Reddedilirse: "Freefall, Erişilebilirlik desteklemeyen uygulamalarda çalışamaz."

## 3. Microphone

**EN**
- Title: "Let Freefall hear you"
- Body: "Freefall listens to your voice so you can tell it what to do. It listens only while a session is on, which is shown by the status pill on your screen."
- Not: "Your voice is not recorded or stored. It is sent securely to a speech service to be understood and then discarded."
- Info.plist `NSMicrophoneUsageDescription`: "Freefall listens to your voice during a session so you can give spoken instructions. Audio is not recorded or stored."
- Buttons: "Allow Microphone" / "Not now"
- If denied: "Without the microphone you can still type requests to Freefall."

**TR**
- Başlık: "Freefall'un sizi duymasına izin verin"
- Metin: "Freefall, ne yapması gerektiğini söyleyebilmeniz için sesinizi dinler. Yalnızca bir oturum açıkken dinler; bu durum ekranınızdaki durum göstergesinde görünür."
- Yapmadığı şeyler: "Sesiniz kaydedilmez veya saklanmaz. Anlaşılması için güvenli biçimde bir konuşma hizmetine gönderilir ve ardından silinir."
- Info.plist `NSMicrophoneUsageDescription`: "Freefall, sözlü talimat verebilmeniz için oturum sırasında sesinizi dinler. Ses kaydedilmez veya saklanmaz."
- Düğmeler: "Mikrofona İzin Ver" / "Şimdi Değil"
- Reddedilirse: "Mikrofon olmadan da Freefall'a yazarak istek gönderebilirsiniz."

## 4. Accuracy notes for engineering
- Claims "not saved or recorded" and "sent to a speech service then discarded" must stay true: the architecture states audio and frames are never persisted, but provider-side retention is **[OPEN: depends on signed DPAs with zero retention, see `dpa-checklist.md`]**. Legal must approve the exact wording before release.
- Screen Recording text applies only if the frame fallback is enabled by workspace policy (`allowFrameStreaming`); hide that step otherwise.
- Menu names differ between macOS versions (Screen & System Audio Recording on newer macOS); the client should adapt labels per OS version.
- The microphone prompt string must also appear in the app's Info.plist.
