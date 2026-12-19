/**
 * Spoken status messages (EN/TR) and classification of short user utterances
 * into stop / yes / no / instruction (FR-03, FR-14).
 */
import type { Action, Lang } from "@freefall/protocol";

/** Keys of the agent's built-in spoken messages. */
export type MessageKey =
  | "stopped"
  | "nothingToStop"
  | "denied"
  | "confirmationTimeout"
  | "stuck"
  | "limit"
  | "providerError"
  | "modelRefusal"
  | "takeoverPaused"
  | "injectionPrompt"
  | "blockedHandoff"
  | "blocked"
  | "doneDefault"
  | "teachingOnly"
  | "confirmationUnknown"
  | "tooLate";

const MESSAGES: Record<MessageKey, Record<Lang, string>> = {
  stopped: { en: "Okay, stopped.", tr: "Tamam, durdum." },
  nothingToStop: { en: "Okay.", tr: "Tamam." },
  denied: { en: "Okay, I won't do that.", tr: "Tamam, bunu yapmıyorum." },
  confirmationTimeout: {
    en: "I didn't get a confirmation, so I did not do it.",
    tr: "Onay alamadım, bu yüzden işlemi yapmadım.",
  },
  stuck: {
    en: "I'm stuck on this step and stopped. Could you do it yourself or tell me what to try?",
    tr: "Bu adımda takıldım ve durdum. Kendiniz yapabilir ya da ne denememi istediğinizi söyleyebilir misiniz?",
  },
  limit: {
    en: "This is taking more steps than I'm allowed, so I stopped. Tell me how to continue.",
    tr: "Bu iş izin verilen adım sayısını aştı, bu yüzden durdum. Nasıl devam edeceğimi söyleyin.",
  },
  providerError: {
    en: "I lost the connection to the model and stopped. Please try again.",
    tr: "Model bağlantısı koptu ve durdum. Lütfen tekrar deneyin.",
  },
  modelRefusal: {
    en: "The model declined to go on with this request, so I stopped. Nothing further was done.",
    tr: "Model bu isteğe devam etmeyi reddetti, bu yüzden durdum. Başka bir işlem yapılmadı.",
  },
  takeoverPaused: { en: "You have control. I've paused.", tr: "Kontrol sizde. Durakladım." },
  injectionPrompt: {
    en: "Some text on the screen looks like it is trying to give me instructions. I've paused. Say continue to go on, or stop.",
    tr: "Ekrandaki bir metin bana talimat vermeye çalışıyor gibi görünüyor. Durakladım. Devam etmem için devam deyin, bırakmam için dur deyin.",
  },
  blockedHandoff: {
    en: "I can't do this step for you. Please do it yourself, then tell me to continue.",
    tr: "Bu adımı sizin yerinize yapamam. Lütfen kendiniz yapın, sonra devam etmemi söyleyin.",
  },
  blocked: { en: "That step isn't allowed, so I skipped it.", tr: "Bu adıma izin verilmiyor, bu yüzden atladım." },
  doneDefault: { en: "Done.", tr: "Tamamlandı." },
  teachingOnly: {
    en: "I'm in teaching mode, so I'll show you where to click instead of doing it.",
    tr: "Öğretme modundayım; işlemi yapmak yerine nereye tıklayacağınızı göstereceğim.",
  },
  tooLate: {
    en: "That step had already gone through before I could stop it.",
    tr: "Bu adım, ben durduramadan önce gerçekleşmişti.",
  },
  confirmationUnknown: {
    en: "I couldn't confirm whether that step was cancelled, so I stopped. Please check the screen.",
    tr: "Bu adımın iptal edilip edilmediğini doğrulayamadım, bu yüzden durdum. Lütfen ekranı kontrol edin.",
  },
};

/** A built-in spoken message in the session language. */
export function message(key: MessageKey, lang: Lang): string {
  return MESSAGES[key][lang];
}

/* ------------------------------------------------------------------ */
/* Utterance classification                                            */
/* ------------------------------------------------------------------ */

/** What a short utterance means for the running task. */
export type UtteranceKind = "stop" | "affirm" | "deny" | "instruction";

const FOLD_MAP: Record<string, string> = { ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u", â: "a", î: "i", û: "u" };

/** Lower-case, fold Turkish letters to ASCII, drop punctuation, collapse whitespace. */
export function foldUtterance(text: string): string {
  return text
    .replace(/İ/g, "i")
    .replace(/I/g, "i")
    .toLowerCase()
    .normalize("NFC")
    .replace(/i̇/g, "i")
    .replace(/[çğıöşüâîû]/g, (c) => FOLD_MAP[c] ?? c)
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const STOP_PHRASES = [
  "stop",
  "stop it",
  "stop that",
  "cancel",
  "cancel it",
  "cancel that",
  "abort",
  "halt",
  "never mind",
  "nevermind",
  "forget it",
  "dur",
  "durdur",
  "iptal",
  "iptal et",
  "vazgec",
  "vazgectim",
  "bosver",
  "birak",
  "kes",
];
const AFFIRM_PHRASES = [
  "yes",
  "yeah",
  "yep",
  "ok",
  "okay",
  "sure",
  "go ahead",
  "do it",
  "confirm",
  "confirmed",
  "send it",
  "proceed",
  "continue",
  "go on",
  "evet",
  "tamam",
  "olur",
  "onayla",
  "onayliyorum",
  "devam",
  "devam et",
  "gonder",
  "yap",
  "aynen",
];
const DENY_PHRASES = [
  "no",
  "nope",
  "don't",
  "dont",
  "do not",
  "no don't",
  "don't do it",
  "don't send it",
  "hayir",
  "yok",
  "yapma",
  "gonderme",
  "istemiyorum",
  "olmaz",
];
const FILLERS = new Set(["please", "now", "thanks", "thank", "you", "lutfen", "hemen", "artik", "simdi", "ya", "just", "hey"]);

const MAX_CONTROL_WORDS = 5;

function matchesPhrases(words: string[], phrases: readonly string[]): boolean {
  let rest = words.filter((w) => !FILLERS.has(w)).join(" ");
  if (rest === "") return false;
  // Greedily strip known phrases (longest first) until nothing is left.
  const ordered = [...phrases].sort((a, b) => b.length - a.length);
  let progressed = true;
  while (rest !== "" && progressed) {
    progressed = false;
    for (const phrase of ordered) {
      if (rest === phrase) return true;
      if (rest.startsWith(`${phrase} `)) {
        rest = rest.slice(phrase.length + 1);
        progressed = true;
        break;
      }
    }
  }
  return rest === "";
}

/**
 * Classify an utterance. Only short utterances made up entirely of control
 * words count as stop / yes / no; anything longer ("stop, send it to Ali
 * instead") is an instruction, i.e. a correction that updates the plan.
 */
export function classifyUtterance(text: string): UtteranceKind {
  const folded = foldUtterance(text);
  if (folded === "") return "instruction";
  const words = folded.split(" ");
  if (words.length > MAX_CONTROL_WORDS) return "instruction";
  const isStop = matchesPhrases(words, STOP_PHRASES);
  if (isStop) return "stop";
  // "no, stop" / "hayır dur" and similar mixes are a stop.
  if (matchesPhrases(words, [...STOP_PHRASES, ...DENY_PHRASES]) && words.some((w) => STOP_PHRASES.includes(w))) return "stop";
  // "tamam dur" (okay, stop) is a stop, not a yes.
  if (matchesPhrases(words, [...STOP_PHRASES, ...AFFIRM_PHRASES]) && words.some((w) => STOP_PHRASES.includes(w))) return "stop";
  if (matchesPhrases(words, DENY_PHRASES)) return "deny";
  if (matchesPhrases(words, AFFIRM_PHRASES)) return "affirm";
  return "instruction";
}

const TURKISH_CHARS = /[çğıöşüİÇĞÖŞÜ]/;
const TURKISH_WORDS = new Set([
  "ve",
  "bir",
  "bu",
  "icin",
  "ile",
  "ac",
  "kapat",
  "gonder",
  "yaz",
  "tikla",
  "lutfen",
  "evet",
  "hayir",
  "dur",
  "iptal",
  "tamam",
  "dosya",
  "ara",
  "bul",
  "sil",
  "kaydet",
  "sonra",
  "simdi",
  "nasil",
  "goster",
]);

/** Cheap EN/TR guess for typed text; `fallback` wins when there is no evidence. */
export function detectLang(text: string, fallback: Lang): Lang {
  if (TURKISH_CHARS.test(text)) return "tr";
  const words = foldUtterance(text).split(" ");
  const hits = words.filter((w) => TURKISH_WORDS.has(w)).length;
  if (hits >= 2 || (hits === 1 && words.length <= 2)) return "tr";
  return hits === 0 && words.length >= 3 ? "en" : fallback;
}

/* ------------------------------------------------------------------ */
/* Action descriptions                                                 */
/* ------------------------------------------------------------------ */

const ACTION_VERBS: Record<Action["type"], Record<Lang, string>> = {
  click: { en: "Click", tr: "Tıkla" },
  type: { en: "Type text", tr: "Metin yaz" },
  key: { en: "Press", tr: "Tuşa bas" },
  scroll: { en: "Scroll", tr: "Kaydır" },
  drag: { en: "Drag", tr: "Sürükle" },
  menu: { en: "Choose menu", tr: "Menüden seç" },
  launch: { en: "Open", tr: "Aç" },
  script: { en: "Run a script", tr: "Betik çalıştır" },
  wait: { en: "Wait", tr: "Bekle" },
  settle: { en: "Wait for the screen", tr: "Ekranı bekle" },
  "browser.navigate": { en: "Go to", tr: "Sayfaya git" },
  "browser.click": { en: "Click", tr: "Tıkla" },
  "browser.fill": { en: "Fill in", tr: "Doldur" },
};

/**
 * Fallback user-facing description of an action when the planner gave none.
 * `label` is the target's label from perception (screen data, shown quoted).
 */
export function describeAction(action: Action, lang: Lang, label?: string): string {
  const verb = ACTION_VERBS[action.type][lang];
  let detail = "";
  switch (action.type) {
    case "key":
      detail = action.keys.join("+");
      break;
    case "menu":
      detail = action.path.join(" > ");
      break;
    case "launch":
      detail = action.appName ?? action.bundleId ?? "";
      break;
    case "browser.navigate":
      detail = action.url;
      break;
    default:
      detail = label !== undefined && label.trim() !== "" ? `"${label.trim()}"` : "";
  }
  const text = detail === "" ? verb : `${verb} ${detail}`;
  return text.length > 300 ? `${text.slice(0, 299)}…` : text;
}
