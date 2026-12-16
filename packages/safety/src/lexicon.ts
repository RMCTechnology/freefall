/**
 * English and Turkish keyword tables for risk classification.
 *
 * Every phrase is in folded form (see `text.ts`): lower-case ASCII, Turkish
 * letters reduced to base letters. A token ending in `*` is a prefix match,
 * used for Turkish suffixes (`gonder*` matches Gönder, Gönderin, Gönderiliyor).
 *
 * The tables err on the side of matching: a false positive costs the user a
 * three-second confirmation, a false negative can cost an unwanted send.
 */
import type { RiskCategory } from "@freefall/protocol";
import { phrases, type Phrase } from "./text.ts";

/** Risk categories that can be inferred from a label, in priority order (most severe first). */
export const LABEL_RISK_PRIORITY = [
  "payment",
  "purchase",
  "delete",
  "send",
  "publish",
  "submit",
  "settings_change",
] as const satisfies readonly RiskCategory[];

/** A risk category that labels can express. */
export type LabelRisk = (typeof LABEL_RISK_PRIORITY)[number];

/** Label phrases per risk category (button titles, menu items, link texts). */
export const LABEL_LEXICON: Readonly<Record<LabelRisk, readonly Phrase[]>> = {
  payment: phrases([
    // English
    "pay", "pay now", "make payment", "make a payment", "complete payment", "confirm payment", "submit payment",
    "send money", "transfer money", "transfer funds", "make transfer", "make a transfer", "wire transfer", "send payment",
    "pay with", "pay bill", "pay invoice", "donate", "top up", "add funds", "withdraw", "deposit",
    "place trade", "execute trade", "submit trade", "confirm trade", "place bid", "buy shares", "sell shares", "buy stock", "sell stock",
    "buy crypto", "sell crypto", "review order and trade",
    // Turkish
    "ode", "odeme yap*", "odemeyi*", "odeyin", "simdi ode", "odemeyi tamamla*", "odemeyi onayla*",
    "para gonder*", "para transfer*", "havale yap*", "havale gonder*", "eft yap*", "eft gonder*", "fast gonder*", "fast yap*", "bagis yap*", "bakiye yukle*",
    "para yatir*", "para cek*", "emir gonder*", "emir ver*", "emri onayla*", "hisse al", "hisse sat", "alim emri", "satim emri", "teklif ver*",
  ]),
  purchase: phrases([
    // English
    "buy", "buy now", "buy it now", "buy with", "purchase", "complete purchase", "confirm purchase", "place order", "place your order",
    "place the order", "order now", "complete order", "submit order", "confirm order", "confirm and pay", "checkout", "check out",
    "proceed to checkout", "subscribe", "subscribe now", "start subscription", "start free trial", "upgrade plan", "upgrade now", "book now",
    "reserve now", "confirm booking", "complete booking", "rent", "rent now", "get tickets", "buy tickets", "one click buy", "1 click",
    // Turkish
    "satin al*", "hemen al", "simdi al", "siparis ver*", "siparisi tamamla*", "siparisi onayla*", "siparisi gonder*", "alisverisi tamamla*",
    "sepeti onayla*", "odemeye gec*", "abone ol*", "aboneligi baslat*", "plani yukselt*", "rezervasyon yap*", "rezervasyonu tamamla*",
    "rezervasyonu onayla*", "bilet al*", "kirala*", "tek tikla al*",
  ]),
  delete: phrases([
    // English
    "delete", "deletes", "delete all", "delete forever", "delete permanently", "permanently delete", "delete immediately", "remove", "remove all",
    "trash", "move to trash", "move to bin", "bin", "empty trash", "empty bin", "empty the trash", "secure empty trash", "erase", "erase all",
    "erase deleted items", "erase junk mail", "wipe", "format disk", "erase disk", "discard", "discard changes", "discard draft", "dont save", "delete draft",
    "clear all", "clear history", "clear browsing data", "clear data", "clear cache", "clear list", "clear menu", "purge", "destroy", "uninstall",
    "reset", "revert", "revert to saved", "overwrite", "close account", "delete account", "deactivate", "deactivate account",
    "unsend", "leave group", "leave conversation", "drop table", "drop database", "terminate", "force quit", "expunge",
    // Turkish
    "sil", "silin", "siliniz", "silinsin", "silme", "silmek", "tumunu sil", "hepsini sil", "kalici olarak sil", "sil ve*", "simdi sil", "hemen sil",
    "kaldir", "kaldirin", "tumunu kaldir", "cope at*", "cop sepetine tasi*", "cop kutusuna tasi*", "cop sepetini bosalt*", "cop kutusunu bosalt*",
    "copu bosalt*", "cop sepeti", "bosalt", "tumunu temizle", "gecmisi temizle", "verileri temizle", "sifirla", "bicimlendir",
    "kaydetme", "kaydetmeyin", "degisiklikleri at", "taslagi sil", "taslagi at", "hesabi sil", "hesabi kapat", "yok et", 
    "uzerine yaz", "degistir ve kaydet", "tumunu degistir", "gruptan ayril", "gruptan cik", "zorla kapat", "sonlandir",
  ]),
  send: phrases([
    // English
    "send", "sends", "send now", "send message", "send email", "send mail", "send all", "send reply", "send anyway", "send later", "send invite",
    "send invitation", "send invitations", "send request", "send update", "send updates", "send feedback", "send report", "resend", "reply",
    "reply all", "forward", "redirect", "bounce", "invite", "call", "facetime", "start call", "dial", 
    "share via email", "send to", "send as", "send a copy", "send file", "nudge", "poke", "accept invitation", "decline invitation", "rsvp",
    // Turkish
    "gonder", "gonderin", "gonderiniz", "gondersin", "gonderelim", "simdi gonder", "hemen gonder", "mesaj gonder*", "mesaji gonder*",
    "e posta gonder*", "eposta gonder*", "postayi gonder*", "yine de gonder", "tumunu gonder", "tekrar gonder", "yeniden gonder", "yolla",
    "yollayin", "ilet", "iletin", "yanitla", "yanitlayin", "tumunu yanitla", "cevapla", "cevap ver", "herkesi yanitla", "davet et", "davet gonder*",
    "davetiye gonder*", "arama baslat", "geri bildirim gonder*", "rapor gonder*", "davetiyeyi kabul et", "daveti kabul et", "daveti reddet",
  ]),
  publish: phrases([
    // English
    "publish", "publish now", "publish changes", "post", "post now", "post reply", "post comment", "tweet", "retweet", "repost", "share",
    "share now", "share post", "share publicly", "go live", "start broadcast", "broadcast", "deploy", "deploy now", "release", "release now",
    "merge", "merge pull request", "confirm merge", "squash and merge", "rebase and merge", "push", "push origin", "force push", "commit and push",
    "upload", "make public", "comment", "add comment", "add review", "submit review", "ship", "ship it", "announce", "create release",
    "publish release", "schedule post", "pin for everyone",
    // Turkish
    "yayinla", "yayinlayin", "simdi yayinla", "yayina al", "yayimla", "yayimlayin", "paylas", "paylasin", "simdi paylas", "gonderi paylas*",
    "gonderiyi paylas*", "herkese acik paylas*", "tweetle", "tweet at", "yeniden paylas", "canli yayina gec", "canli yayini baslat", "dagit",
    "birlestir", "yukle", "herkese ac", "yorum yap", "yorum ekle", "yorum gonder*", "yorumu gonder*", "duyur", "ilan ver", "surumu yayinla",
  ]),
  submit: phrases([
    // English
    "submit", "submit form", "submit application", "submit request", "submit answer", "submit answers", "submit claim", "submit ticket",
    "confirm", "i confirm", "yes confirm", "approve", "authorize", "authorise", "accept", "i accept", "accept all", "agree", "i agree",
    "accept and continue", "agree and continue", "sign", "sign document", "sign and send", "finish and sign", "apply", "apply now",
    "easy apply", "register", "sign up", "create account", "enroll", "enrol", "complete", "complete registration", "finish", "finalize",
    "finalise", "file return", "vote", "cast vote", "unsubscribe", "cancel subscription", "cancel membership", "cancel order",
    "cancel booking", "cancel reservation", "cancel plan", "cancel account", "cancel appointment", "cancel event", "cancel meeting", "report",
    "report spam", "report abuse", "block", "block user", "block contact", "request refund", "refund", "return item", "decline",
    "reject", "transfer ownership", "save and submit", "end meeting for all", "end for all", "issue refund", "open pull request",
    "create pull request", "create issue", "close issue", "follow", "unfollow", "unfriend", "add friend", "join", "join now",
    // Turkish
    "onayla", "onaylayin", "onayliyorum", "onay ver*", "kabul et", "kabul ediyorum", "tumunu kabul et", "kabul et ve devam et", "tamamla",
    "tamamlayin", "bitir", "imzala", "imzalayin", "basvur", "basvurun", "basvuru yap*", "basvuruyu gonder*", "basvuruyu tamamla*", "kaydol",
    "kayit ol", "uye ol", "hesap olustur", "formu gonder*", "talebi gonder*", "talep gonder*", "talep olustur", "oy ver", "oyla",
    "abonelikten cik", "aboneligi iptal et", "uyeligi iptal et", "siparisi iptal et", "rezervasyonu iptal et", "randevuyu iptal et",
    "toplantiyi iptal et", "etkinligi iptal et", "hesabi iptal et", "sikayet et", "bildir", "spam bildir", "engelle", "iade et", "iade talep et",
    "iade talebi", "reddet", "yetki ver", "yetkilendir", "izin ver", "takip et", "takibi birak", "arkadas ekle", "katil", "simdi katil",
    "kaydet ve gonder*", "toplantiyi herkes icin bitir",
  ]),
  settings_change: phrases([
    // English
    "apply changes", "save settings", "save preferences", "save changes", "restore defaults", "reset to defaults", "reset settings",
    "factory reset", "erase all content and settings", "turn off", "turn on", "enable", "disable", "allow", "deny", "always allow", "grant access",
    "revoke", "revoke access", "change password", "change passcode", "reset password", "update now", "install", "install now", "install update",
    "restart", "restart now", "shut down", "shutdown", "log out", "sign out", "sign out of all", "set as default", "make default", "eject",
    "unpair", "forget this device", "forget this network", "forget network", "remove device", "turn off find my", "disable firewall",
    "disable filevault", "turn off filevault", "allow in the background", "open anyway", "trust", "trust this computer", "unlock",
    "add to login items", "sync now", "merge contacts", "import", "restore", "restore from backup", "downgrade", "rollback", "roll back",
    // Turkish
    "uygula", "degisiklikleri uygula", "ayarlari kaydet", "tercihleri kaydet", "degisiklikleri kaydet", "varsayilanlara don",
    "varsayilanlari geri yukle", "varsayilana sifirla", "ayarlari sifirla", "fabrika ayarlarina don", "fabrika ayarlarina sifirla",
    "tum icerigi ve ayarlari sil", "kapat ve devre disi birak", "etkinlestir", "devre disi birak", "aktif et", "pasif et", "her zaman izin ver",
    "erisim ver", "erisimi kaldir", "iptal et erisimi", "sifreyi degistir", "parolayi degistir", "sifreyi sifirla", "parolayi sifirla",
    "simdi guncelle", "guncellemeyi yukle", "kur", "simdi kur", "yeniden baslat", "simdi yeniden baslat", "bilgisayari kapat", "sistemi kapat",
    "oturumu kapat", "cikis yap", "varsayilan yap", "varsayilan olarak ayarla", "cikar", "eslemeyi kaldir", "bu aygiti unut", "bu agi unut",
    "yine de ac", "guven", "bu bilgisayara guven", "kilidi ac", "ice aktar", "yedekten geri yukle", "simdi esitle",
  ]),
};

/**
 * Labels that are unambiguously safe when they are the whole label: they back
 * out of something rather than commit it. Checked before the risk lexicon.
 */
export const SAFE_EXACT_LABELS: ReadonlySet<string> = new Set([
  "cancel", "close", "back", "go back", "no", "not now", "later", "maybe later", "dismiss", "skip", "keep", "keep editing", "keep draft",
  "continue editing", "dont send", "dont delete", "dont allow", "undo", "undo send", "undo delete", "undo typing", "redo", 
  "previous", "help", "learn more", "more", "show", "hide", "view", "edit", "copy", "paste", "select all", "save", "save draft", "new",
  "new message", "compose", "search", "find", "attach", "preview", "print", "expand", "collapse", "refresh", "reload", "stop", "pause",
  "iptal", "iptal et", "vazgec", "kapat", "geri", "geri don", "hayir", "simdi degil", "daha sonra", "sonra", "belki sonra", "yoksay", "atla", "sakla",
  "duzenlemeye devam et", "duzenlemeyi surdur", "taslagi sakla", "gonderme", "geri al", "yinele", 
  "onceki", "yardim", "daha fazla", "daha fazla bilgi", "goster", "gizle", "goruntule", "duzenle", "kopyala", "yapistir", "tumunu sec",
  "kaydet", "taslagi kaydet", "taslak olarak kaydet", "yeni", "yeni ileti", "yeni mesaj", "olustur", "bul", "ekle", "dosya ekle", "onizleme",
  "yazdir", "genislet", "daralt", "yenile", "durdur", "duraklat",
]);

/**
 * Generic affirmative labels. They commit whatever the surrounding dialog is
 * about, so their risk is inherited from the target's context text.
 */
export const AFFIRMATIVE_LABELS: ReadonlySet<string> = new Set([
  "ok", "okay", "yes", "continue", "proceed", "done", "sure", "yes continue", "continue anyway", "go ahead",
  "tamam", "evet", "devam", "devam et", "bitti", "yine de devam et",
]);

/** Prefixes that reverse the meaning of the label they start ("Don't send", "Undo delete", "Stop sharing"). */
export const NEGATION_PREFIXES: readonly Phrase[] = phrases(["dont", "do not", "never", "undo", "stop", "not", "geri al"]);

/** Words that mean "cancel"; safe on their own, committing when followed by a commitment noun. */
export const CANCEL_WORDS: ReadonlySet<string> = new Set(["cancel", "iptal", "vazgec"]);

/** Labels that only open a draft in native mail clients (and so are reversible there). */
export const DRAFT_OPENER_LABELS: ReadonlySet<string> = new Set([
  "reply", "reply all", "forward", "redirect", "yanitla", "tumunu yanitla", "herkesi yanitla", "cevapla", "ilet",
]);

/** Nouns that turn "Cancel ..." into a committing action ("Cancel subscription"). */
export const CANCELLABLE_COMMITMENTS: readonly Phrase[] = phrases([
  "subscription", "membership", "order", "booking", "reservation", "plan", "account", "appointment", "event", "meeting", "trip", "flight",
  "payment", "transfer", "contract", "policy", "invitation", "abonelig*", "uyelig*", "siparis*", "rezervasyon*", "randevu*", "toplanti*",
  "etkinlig*", "hesab*", "ucus*", "sozlesme*", "police*", "odeme*", "havale*",
]);

/** Words that mark a payment or checkout surface (window title, form heading, page context). */
export const PAYMENT_CONTEXT: readonly Phrase[] = phrases([
  "payment", "payments", "pay", "checkout", "billing", "card number", "credit card", "debit card", "card details", "cvv", "cvc", "iban",
  "bank transfer", "wire transfer", "send money", "transfer money", "paypal", "apple pay", "google pay", "stripe", "3d secure", "wallet",
  "odeme", "odemeler", "kredi karti", "banka karti", "kart numarasi", "kart bilgileri", "havale", "eft", "para transferi", "para gonder*",
  "3d secure", "cuzdan", "fatura odeme*", "iyzico", "paytr",
]);

/** Words that mark a trading surface (brokerage, exchange). */
export const TRADING_CONTEXT: readonly Phrase[] = phrases([
  // A bare "broker" / "brokerage" is deliberately absent: insurance and mortgage brokers are not trading venues,
  // and generic verbs such as "confirm" or "submit" on a broker portal must stay confirmable, not hard-blocked.
  "trade", "trading", "stockbroker", "stock broker", "brokerage account", "securities", "stocks", "shares", "equities", "order ticket", "limit order", "market order",
  "crypto", "bitcoin", "btc", "forex", "binance", "coinbase", "robinhood", "etoro",
  "interactive brokers", "kraken", "borsa", "hisse", "hisse senedi", "hisseler", "alim satim", "emir", "limit emir", "piyasa emri",
  "kripto", "doviz", "vadeli", "viop", "yatirim hesabi", "midas", "btcturk", "paribu", "bist",
]);

/** Buy/sell verbs that are only meaningful as trades inside a trading context. */
export const TRADE_VERBS: readonly Phrase[] = phrases([
  "buy", "sell", "trade", "long", "short", "place order", "submit order", "confirm order", "review order", "confirm", "submit", "send order",
  "al", "sat", "alis", "satis", "alim", "satim", "emir*", "onayla", "gonder", "emri gonder*",
]);

/** Words that mark a settings surface. */
export const SETTINGS_CONTEXT: readonly Phrase[] = phrases([
  "settings", "system settings", "preferences", "system preferences", "options", "configuration", "privacy", "security", "permissions",
  "ayarlar", "sistem ayarlari", "tercihler", "sistem tercihleri", "secenekler", "yapilandirma", "gizlilik", "guvenlik", "izinler",
]);

/** Labels of search-like fields and buttons, where Return or a submit button is harmless. */
export const SEARCH_CONTEXT: readonly Phrase[] = phrases([
  "search", "find", "filter", "spotlight", "address", "url", "location", "address and search", "search or enter", "go to", "jump to", "quick open",
  "command palette", "ara", "arama", "bul", "filtre*", "adres", "konum", "git", "ada veya adrese gore ara",
]);

/** Labels that mark a CAPTCHA or human-verification challenge. */
export const CAPTCHA_PATTERN =
  /captcha|recaptcha|hcaptcha|turnstile|i'?m not a robot|i am not a robot|not a robot|verify (?:that )?you(?: are|'re) (?:a )?human|human verification|prove you(?: are|'re) (?:a )?human|are you (?:a )?human|select all (?:the )?(?:images|squares|tiles)|security check|press and hold|robot degilim|ben robot degilim|insan oldugunuzu dogrula|insan dogrulamasi|guvenlik dogrulamasi|guvenlik kontrolu|dogrulama kodunu girin?|resimdeki (?:karakterleri|kodu|yaziyi)|tum (?:kareleri|resimleri|gorselleri) sec/;

/** Field labels for secrets the agent never types (folded tokens/phrases). */
export const CREDENTIAL_FIELD_LABELS: readonly Phrase[] = phrases([
  "password", "passcode", "passphrase", "pass phrase", "passwd", "pwd", "pin", "pin code", "pin number", "secret", "secret key",
  "security code", "security answer", "security question", "verification code", "one time code", "one time password", "otp", "2fa", "two factor",
  "authentication code", "auth code", "recovery code", "recovery key", "recovery phrase", "seed phrase", "private key", "api key", "access token",
  "token", "master password", "login password", "current password", "new password", "confirm password", "memorable word",
  "sifre*", "parola*", "pin kodu", "guvenlik kodu", "guvenlik sorusu", "guvenlik cevabi", "dogrulama kodu", "onay kodu", "tek kullanimlik",
  "sms kodu", "kurtarma kodu", "kurtarma anahtari", "gizli anahtar", "gizli kelime", "api anahtari", "erisim anahtari", "internet sifresi",
  "musteri sifresi",
]);

/** Field labels for card and bank numbers. */
export const PAYMENT_FIELD_LABELS: readonly Phrase[] = phrases([
  "card number", "card no", "credit card", "debit card", "card details", "cardholder", "name on card", "cvv", "cvc", "cvv2", "cvc2", "csc",
  "card security code", "card verification", "expiry", "expiry date", "expiration", "expiration date", "exp date", "mm yy", "mm yyyy", "iban",
  "account number", "account no", "bank account", "sort code", "routing number", "swift", "bic", "swift bic", "aba",
  "kart numarasi", "kart no", "kredi karti", "banka karti", "kart bilgileri", "kart sahibi", "kart uzerindeki isim", "guvenlik numarasi",
  "son kullanma", "son kullanma tarihi", "skt", "hesap numarasi", "hesap no", "banka hesabi", "sube kodu",
]);

/** Field labels for government identifiers. */
export const GOVERNMENT_ID_FIELD_LABELS: readonly Phrase[] = phrases([
  "ssn", "social security", "social security number", "national insurance", "national insurance number", "ni number", "nino", "national id",
  "national identity", "identity number", "id number", "passport", "passport number", "passport no", "driving licence", "driving license",
  "drivers licence", "drivers license", "driver licence", "driver license", "licence number", "license number", "tax id", "taxpayer id", "tin",
  "itin", "tc", "t c", "tc kimlik", "tc kimlik no", "tc kimlik numarasi", "tc no", "tckn", "kimlik no", "kimlik numarasi", "kimlik numaraniz",
  "vatandaslik no", "vatandaslik numarasi", "pasaport", "pasaport no", "pasaport numarasi", "ehliyet no", "ehliyet numarasi", "surucu belgesi",
  "vergi kimlik", "vergi kimlik no", "vergi no", "vkn", "sgk no", "sicil no",
]);

/** Field labels specifically for passports and similar travel/identity documents. */
export const PASSPORT_FIELD_LABELS: readonly Phrase[] = phrases([
  "passport", "passport number", "passport no", "pasaport", "pasaport no", "pasaport numarasi", "driving licence", "driving license",
  "drivers licence", "drivers license", "driver licence", "driver license", "ehliyet no", "ehliyet numarasi", "surucu belgesi",
]);
