/**
 * Lightweight English/Turkish text language detection and a session language
 * tracker that combines STT language tags with text evidence, supports
 * mid-session switching (FR-04) and applies hysteresis so one ambiguous word
 * does not flip the language.
 */
import type { Lang, Locale } from "@freefall/protocol";

/** Result of {@link detectLanguage}. */
export interface LanguageGuess {
  /** Best guess, or undefined when there is no usable evidence. */
  lang: Lang | undefined;
  /** 0..1, how decisive the evidence is. */
  confidence: number;
  /** Raw evidence scores. */
  scores: Record<Lang, number>;
}

/** Characters that only occur in Turkish (within the EN/TR pair) and their weight. */
const TR_CHAR_WEIGHTS: Readonly<Record<string, number>> = {
  ı: 2.5,
  ğ: 2.5,
  ş: 2,
  ç: 1.5,
  ö: 1.5,
  ü: 1.5,
};

/** Frequent Turkish function words and command verbs. */
const TR_WORDS = new Set([
  "ve", "bir", "bu", "şu", "o", "da", "de", "ki", "mi", "mı", "mu", "mü", "ne", "için", "ile", "ama", "fakat", "veya",
  "ya", "gibi", "daha", "çok", "en", "sonra", "önce", "şimdi", "hemen", "lütfen", "evet", "hayır", "tamam", "yok", "var",
  "değil", "ben", "sen", "biz", "siz", "onlar", "bana", "sana", "beni", "seni", "onu", "şunu", "bunu", "şimdi", "nasıl",
  "neden", "nerede", "hangi", "kadar", "her", "hiç", "bile", "artık", "yine", "tekrar", "dur", "durdur", "iptal", "aç",
  "kapat", "gönder", "yaz", "sil", "bul", "ara", "git", "tıkla", "seç", "kaydet", "yanıtla", "cevap", "ver", "söyle",
  "göster", "ekle", "çıkar", "oku", "dosya", "mesaj", "posta", "sayfa", "pencere", "yarın", "bugün", "dün",
  "acele", "bekle", "gonder", "lutfen", "tikla", "sec", "yaz", "simdi", "sonra", "degil", "hayir", "evet", "icin",
  "şey", "ee", "yani", "işte", "olsun", "olarak", "olan", "diye", "eğer", "çünkü", "hem", "biraz", "ayrıca",
]);

/** Frequent English function words and command verbs. */
const EN_WORDS = new Set([
  "the", "a", "an", "and", "or", "but", "to", "of", "in", "on", "at", "for", "with", "from", "by", "about", "into",
  "is", "are", "was", "were", "be", "been", "it", "this", "that", "these", "those", "i", "you", "he", "she", "we",
  "they", "me", "my", "your", "our", "his", "her", "their", "them", "him", "please", "yes", "no", "not", "do", "does",
  "did", "can", "could", "would", "should", "will", "what", "which", "who", "where", "when", "how", "why", "open",
  "close", "send", "reply", "type", "write", "delete", "find", "search", "click", "select", "save", "go", "show",
  "add", "remove", "read", "stop", "cancel", "wait", "now", "then", "next", "say", "tell", "call", "tomorrow", "today",
  "yesterday", "email", "message", "file", "page", "window", "all", "some", "new", "up", "down", "just", "also",
  "okay", "thanks", "thank", "hello", "hi", "there", "here", "have", "has", "had", "get", "make", "set", "back",
]);

/** English-only contractions / letter patterns. */
const EN_PATTERNS: readonly [RegExp, number][] = [
  [/^[a-z]+'(s|t|ll|re|ve|d|m)$/, 1.5],
  [/[wqx]/, 1],
  [/(ing|tion|ould|ight)$/, 1],
  [/^th/, 0.75],
];

/** Turkish suffix patterns (vowel harmony variants). */
const TR_SUFFIX = /(lar|ler|ları|leri|ıyor|iyor|uyor|üyor|yor|mak|mek|acak|ecek|ını|ini|unu|ünü|daki|deki|dan|den|tan|ten|nda|nde|sın|sin|sun|sün|ımı|imi)$/;

/** Turkish-aware lowercase that keeps English "I" as "i". */
export function normalizeForDetection(text: string): string {
  return text.replace(/İ/g, "i").replace(/I/g, "i").toLowerCase().normalize("NFC");
}

/** Split into word tokens (apostrophes kept for contractions / Turkish suffix separators). */
export function tokenize(text: string): string[] {
  return normalizeForDetection(text).match(/[\p{L}]+(?:['’][\p{L}]+)*/gu)?.map((t) => t.replace(/’/g, "'")) ?? [];
}

/**
 * Classify `text` as English or Turkish from Turkish-specific characters,
 * stopwords and suffixes versus English stopwords and spelling patterns.
 * Names with Turkish letters inside English sentences ("reply to Ayşe") are
 * outweighed by English function words.
 */
export function detectLanguage(text: string): LanguageGuess {
  const scores: Record<Lang, number> = { en: 0, tr: 0 };
  for (const raw of tokenize(text)) {
    // Turkish uses apostrophes to separate suffixes from proper names (Ayşe'ye).
    const [stem = raw, suffix] = raw.split("'");
    let tr = 0;
    let en = 0;
    let charScore = 0;
    for (const ch of raw) charScore = Math.max(charScore, TR_CHAR_WEIGHTS[ch] ?? 0);
    tr += charScore;
    if (TR_WORDS.has(raw)) tr += 2;
    if (EN_WORDS.has(raw)) en += 2;
    if (suffix !== undefined && !/^(s|t|ll|re|ve|d|m)$/.test(suffix)) tr += 1;
    if (tr === 0 && en === 0 && stem.length > 4 && TR_SUFFIX.test(stem)) tr += 0.75;
    for (const [re, w] of EN_PATTERNS) {
      if (re.test(raw)) {
        en += w;
        break;
      }
    }
    scores.tr += tr;
    scores.en += en;
  }
  const total = scores.en + scores.tr;
  if (total < 1.5) return { lang: undefined, confidence: 0, scores };
  const lang: Lang = scores.tr > scores.en ? "tr" : "en";
  const confidence = Math.abs(scores.en - scores.tr) / (total + 2);
  return { lang: scores.en === scores.tr ? undefined : lang, confidence: scores.en === scores.tr ? 0 : confidence, scores };
}

/** Tuning for {@link LanguageTracker}. */
export interface LanguageTrackerOptions {
  /** Requested locale; `en`/`tr` force the language, `auto` detects. Default `auto`. */
  locale: Locale;
  /** Language assumed before any evidence. Default `en`. */
  initial: Lang;
  /** Weight of an STT language tag. Default 1. */
  sttWeight: number;
  /** Weight of the text detector (multiplied by its confidence). Default 2. */
  textWeight: number;
  /** Bias toward the current language (hysteresis). Default 0.4. */
  stickiness: number;
}

/** Defaults for {@link LanguageTracker}. */
export const DEFAULT_LANGUAGE_TRACKER_OPTIONS: LanguageTrackerOptions = {
  locale: "auto",
  initial: "en",
  sttWeight: 1,
  textWeight: 2,
  stickiness: 0.4,
};

/** Outcome of {@link LanguageTracker.commit}. */
export interface LanguageCommit {
  lang: Lang;
  changed: boolean;
  previous: Lang;
}

/**
 * Session language state. `estimate()` scores a (partial) transcript without
 * changing state; `commit()` is called with final transcripts and may switch
 * the current language mid-session.
 */
export class LanguageTracker {
  readonly options: LanguageTrackerOptions;
  #locale: Locale;
  #current: Lang;

  constructor(options: Partial<LanguageTrackerOptions> = {}) {
    this.options = { ...DEFAULT_LANGUAGE_TRACKER_OPTIONS, ...options };
    this.#locale = this.options.locale;
    this.#current = this.#locale === "auto" ? this.options.initial : this.#locale;
  }

  /** Current session language. */
  get current(): Lang {
    return this.#current;
  }

  /** Requested locale. */
  get locale(): Locale {
    return this.#locale;
  }

  /** Change the requested locale; forcing `en`/`tr` switches immediately. */
  setLocale(locale: Locale): LanguageCommit {
    const previous = this.#current;
    this.#locale = locale;
    if (locale !== "auto") this.#current = locale;
    return { lang: this.#current, changed: previous !== this.#current, previous };
  }

  /** Best language for `text` given an optional STT tag, without changing state. */
  estimate(text: string, sttLang?: Lang): Lang {
    if (this.#locale !== "auto") return this.#locale;
    const score: Record<Lang, number> = { en: 0, tr: 0 };
    score[this.#current] += this.options.stickiness;
    if (sttLang) score[sttLang] += this.options.sttWeight;
    const guess = detectLanguage(text);
    if (guess.lang) score[guess.lang] += this.options.textWeight * guess.confidence;
    if (score.en === score.tr) return this.#current;
    return score.tr > score.en ? "tr" : "en";
  }

  /** Decide the language of a final transcript and update the session state. */
  commit(text: string, sttLang?: Lang): LanguageCommit {
    const previous = this.#current;
    const lang = this.estimate(text, sttLang);
    this.#current = lang;
    return { lang, changed: lang !== previous, previous };
  }
}

/**
 * Map a locale to a concrete language, falling back to text detection and
 * then to `fallback`. Used by STT adapters whose provider gives no tag.
 */
export function resolveLang(text: string, locale: Locale, tag?: Lang, fallback: Lang = "en"): Lang {
  if (tag) return tag;
  if (locale !== "auto") return locale;
  return detectLanguage(text).lang ?? fallback;
}
