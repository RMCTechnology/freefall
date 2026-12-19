/**
 * Intent matching: does the user's own instruction ask for an action of a
 * given risk category? Used by the rule-based guard to decide between a
 * countdown (intent clear), an explicit confirmation (intent unclear) and a
 * veto (the user said not to).
 *
 * This is a deliberately simple lexical check in English and Turkish. It can
 * only tighten the outcome: a miss costs an explicit "yes", never a skipped
 * confirmation.
 */
import type { RiskCategory } from "@freefall/protocol";
import { phrases, tokenize, type Phrase } from "./text.ts";

/** How the user's instruction relates to a risky action. */
export type IntentAssessment = "matches" | "unclear" | "contradicts" | "not_applicable";

type IntentRisk = Exclude<RiskCategory, "none" | "credential" | "payment">;

const INTENT_LEXICON: Readonly<Record<IntentRisk, readonly Phrase[]>> = {
  send: phrases([
    "send*", "sent", "email*", "e mail*", "mail*", "reply*", "replie*", "respond*", "answer*", "forward*", "message*", "text*", "dm", "invite*",
    "call*", "ring", "dial*", "facetime", "rsvp", "write back", "let * know", "tell*", "notify*", "share*", "shoot*", "fire off", "ping*", "nudge*",
    "accept*", "decline*", "resend*",
    "gonder*", "yolla*", "ilet*", "yanitla*", "cevapla*", "cevap ver*", "cevap yaz*", "yanit ver*", "mesaj at*", "mesaj yaz*", "mail at*",
    "e posta at*", "eposta at*", "posta at*", "davet et*", "ara*", "haber ver*", "bildir*", "paylas*", "soyle*", "yaz*", "kabul et*", "reddet*",
  ]),
  delete: phrases([
    "delete*", "remov*", "trash*", "eras*", "clear*", "discard*", "get rid", "wipe*", "empty*", "clean*", "purge*", "uninstall*", "drop*", "bin",
    "throw away", "throw out", "toss*", "destroy*", "kill*", "nuke*", "reset*", "revert*", "format*", "close*", "quit*", "dont save", "leave*",
    "sil*", "kaldir*", "cope at*", "cop*", "temizle*", "bosalt*", "yok et*", "kurtul*", "at", "sifirla*", "bicimlendir*", "kapat*", "kaydetme*",
    "ayril*", "cik*",
  ]),
  purchase: phrases([
    "buy*", "purchas*", "order*", "checkout", "check out", "subscrib*", "book*", "reserv*", "rent*", "get me", "pay*", "upgrade*", "renew*",
    "place * order", "pick up", "grab*",
    "satin al*", "al", "alin", "alalim", "aliver*", "siparis*", "abone ol*", "rezervasyon*", "kirala*", "bilet al*", "ode*", "yukselt*", "yenile*",
    "ayirt*",
  ]),
  publish: phrases([
    "publish*", "post*", "tweet*", "retweet*", "repost*", "share*", "upload*", "deploy*", "releas*", "merge*", "push*", "comment*", "announc*",
    "go live", "ship*", "broadcast*", "submit*", "send*", "reply*", "review*", "commit*", "make * public",
    "yayinla*", "yayimla*", "paylas*", "tweetle*", "tweet at*", "yukle*", "dagit*", "birlestir*", "yorum yap*", "yorum yaz*", "yorum ekle*",
    "duyur*", "gonder*", "yanitla*", "ilan ver*", "canli yayin*",
  ]),
  submit: phrases([
    "submit*", "confirm*", "approv*", "accept*", "agree*", "sign*", "apply*", "applie*", "register*", "enrol*", "complet*", "finish*", "finaliz*",
    "finalis*", "file*", "vote*", "unsubscrib*", "cancel*", "report*", "block*", "request*", "refund*", "return*", "declin*", "reject*", "book*",
    "join*", "follow*", "unfollow*", "send*", "rsvp", "log in", "login", "sign in", "run*", "execut*", "enter*", "go ahead", "do it", "proceed*",
    "save*", "create*", "open*", "start*", "launch*", "install*", "search*", "look up", "find*", "post*", "reply*", "answer*", "connect*", "add*",
    "authoriz*", "authoris*", "verify*", "verif*", "activate*", "build*", "test*", "commit*", "push*", "pull*", "deploy*", "restart*", "stop*",
    "gonder*", "onayla*", "kabul et*", "tamamla*", "bitir*", "imzala*", "basvur*", "kaydol*", "kayit ol*", "uye ol*", "oy ver*", "iptal et*",
    "sikayet et*", "bildir*", "engelle*", "iade*", "reddet*", "katil*", "takip et*", "takibi birak*", "calistir*", "gir*", "kaydet*", "olustur*",
    "ac*", "baslat*", "kur*", "ara*", "bul*", "yanitla*", "cevapla*", "ekle*", "dogrula*", "etkinlestir*", "derle*", "durdur*", "abonelikten cik*",
  ]),
  settings_change: phrases([
    "chang*", "set*", "turn*", "enabl*", "disabl*", "switch*", "toggl*", "adjust*", "updat*", "upgrad*", "install*", "restart*", "reboot*",
    "shut*", "log out", "logout", "sign out", "reset*", "allow*", "grant*", "deny*", "revoke*", "preference*", "configur*", "mute*", "unmute*",
    "dark mode", "light mode", "wifi", "wi fi", "bluetooth", "volume", "brightness", "default*", "connect*", "disconnect*", "pair*", "unpair*",
    "eject*", "sync*", "import*", "restor*", "run*", "execut*", "trust*", "unlock*", "lock*", "activat*", "deactivat*", "uninstall*",
    "remov*", "add*", "make*", "increase*", "decrease*", "raise*", "lower*", "quit*", "close*", "open*", "launch*", "start*", "stop*", "rename*",
    "move*", "use*", "apply*",
    "degistir*", "ayarla*", "ayar*", "ac*", "kapat*", "kapa*", "etkinlestir*", "devre disi*", "aktif*", "pasif*", "guncelle*", "kur*", "yukle*",
    "yeniden baslat*", "sifirla*", "izin ver*", "sessize al*", "sesi*", "karanlik mod*", "parlaklig*", "bagla*", "baglan*", "esle*", "cikar*",
    "varsayilan*", "calistir*", "geri yukle*", "kilitle*", "kaldir*", "ekle*", "yap*", "artir*", "azalt*", "yukselt*", "dusur*", "kullan*",
    "uygula*", "tasi*", "baslat*", "durdur*",
  ]),
};

/** Tokens that negate the verb that follows them (within a short window). */
const EN_NEGATORS = new Set(["dont", "not", "never", "without", "avoid", "stop", "cant", "cannot", "shouldnt", "mustnt", "wont", "refrain", "skip"]);
/** Turkish words that negate the verb that follows them. */
const TR_NEGATORS = new Set(["sakin", "asla", "hicbir"]);
/** Words after a Turkish `-me/-ma` form that make it a noun ("silme işlemi"), not a negative command. */
const TR_NOUN_FOLLOWERS = /^(?:islem|tus|dugme|buton|onay|secene|yetki|izn|izin|hakk|talimat|komut|ozelli|adim|ve$)/;
const TR_NEGATIVE_SUFFIX = /^(.{2,})(?:me|ma)(?:yin|yiniz|sin|yelim|yalim|den|dan)?$/;
const TR_AUXILIARY_NEGATIVE = /^(?:etme|yapma|verme|atma|olma|alma)(?:yin|yiniz|sin|den|dan)?$/;

function wildcardMatch(tokens: readonly string[], p: Phrase, at: number): boolean {
  if (at + p.parts.length > tokens.length) return false;
  for (let j = 0; j < p.parts.length; j++) {
    const part = p.parts[j]!;
    const token = tokens[at + j]!;
    if (part.stem === "" && part.prefix) continue; // bare "*" matches any one token
    if (part.prefix ? !token.startsWith(part.stem) : token !== part.stem) return false;
  }
  return true;
}

interface Occurrence {
  index: number;
  length: number;
  negated: boolean;
}

function occurrences(tokens: readonly string[], list: readonly Phrase[]): Occurrence[] {
  const out: Occurrence[] = [];
  for (let i = 0; i < tokens.length; i++) {
    for (const p of list) {
      if (!wildcardMatch(tokens, p, i)) continue;
      out.push({ index: i, length: p.parts.length, negated: isNegated(tokens, i, p) });
      break;
    }
  }
  return out;
}

function isNegated(tokens: readonly string[], at: number, p: Phrase): boolean {
  // English: a negator within the three preceding tokens ("don't send", "do not ever send", "without sending").
  for (let k = Math.max(0, at - 3); k < at; k++) {
    const t = tokens[k]!;
    if (EN_NEGATORS.has(t) || TR_NEGATORS.has(t)) return true;
  }
  // "hold off on sending", "wait before sending".
  const before = tokens.slice(Math.max(0, at - 4), at).join(" ");
  if (/\b(?:hold off|wait before|wait until|before you|instead of|rather than)\b/.test(before)) return true;

  // Turkish negative imperative on the verb itself: "gönderme", "silmeyin", "kabul etme".
  const last = tokens[at + p.parts.length - 1]!;
  const next = tokens[at + p.parts.length];
  const followerIsNoun = next !== undefined && TR_NOUN_FOLLOWERS.test(next);
  const lastPart = p.parts[p.parts.length - 1]!;
  if (lastPart.prefix && last.length > lastPart.stem.length && !followerIsNoun) {
    const m = TR_NEGATIVE_SUFFIX.exec(last);
    // The stem before -me/-ma must be the lexicon stem itself (gonder+me), not a longer word (gondermek).
    if (m && m[1] === lastPart.stem) return true;
  }
  if (next !== undefined && TR_AUXILIARY_NEGATIVE.test(next)) {
    const after = tokens[at + p.parts.length + 1];
    if (after === undefined || !TR_NOUN_FOLLOWERS.test(after)) return true;
  }
  return false;
}

/**
 * Assess whether `userRequest` asks for an action of `riskCategory`.
 *
 * - `matches`: the instruction contains a verb of that category and none of
 *   its mentions is negated ("email Bob", "sil şunu");
 * - `contradicts`: the last mention is negated ("don't send it yet",
 *   "draft a reply but do not send it", "gönderme", "sakın silme");
 * - `unclear`: no such verb, an empty instruction, or a negation followed
 *   by a later go-ahead ("don't send yet ... ok, send it now");
 * - `not_applicable`: the category has no intent vocabulary (`none`,
 *   `credential`, `payment`).
 */
export function assessIntent(userRequest: string, riskCategory: RiskCategory): IntentAssessment {
  if (riskCategory === "none" || riskCategory === "credential" || riskCategory === "payment") return "not_applicable";
  // Negation is read within one sentence or instruction: "…instead of 10\nHer email is…" must not
  // turn "email" into a negated send.
  const clauses = splitClauses(stripBenignNegations(userRequest)).map(tokenize).filter((t) => t.length > 0);
  if (clauses.length === 0) return "unclear";
  const found = clauses.flatMap((tokens) => occurrences(tokens, INTENT_LEXICON[riskCategory]));
  if (found.length === 0) return "unclear";
  const negated = found.filter((o) => o.negated).length;
  if (negated === 0) return "matches";
  // The user's last word wins when it is a "don't" ("draft a reply but do not send it"). An earlier
  // "don't" followed by a later go-ahead is mixed, and is left to an explicit confirmation.
  return found[found.length - 1]!.negated ? "contradicts" : "unclear";
}

/** Split on line breaks (separate instructions) and sentence ends; dots inside addresses and numbers stay. */
function splitClauses(text: string): string[] {
  return text.split(/\n+|[.!?;]+(?=\s|$)/);
}

/** Remove idioms that contain a negator but do not negate the action ("don't forget to send", "why don't you send"). */
function stripBenignNegations(text: string): string {
  return text
    .replace(/[’‘]/g, "'")
    .replace(/\b(?:don'?t|do not|never) (?:forget|hesitate|fail|neglect) to\b/gi, " ")
    .replace(/\bwhy (?:don'?t|not) (?:you|we)?\b/gi, " ")
    .replace(/\b(?:if|when) (?:you )?(?:haven'?t|have not|didn'?t|did not) (?:already|yet)?\b/gi, " ")
    .replace(/\b(?:unutma(?:yin)?|ihmal etme(?:yin)?)\b/gi, " ");
}
