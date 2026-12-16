/**
 * Classification of script-level actions (FR-10) and URLs.
 *
 * AppleScript and JXA can do anything the user can, so a script is
 * `irreversible` unless every statement matches a small allowlist of
 * read-only patterns and the source contains no mutating command at all.
 * Shortcuts are opaque and always `irreversible`. URLs are judged by scheme
 * and by side-effect words in their path and query.
 */
import type { Action, ActionClass, ActionOf, RiskCategory } from "@freefall/protocol";
import { CREDENTIAL_APP_NAMES } from "./apps.ts";
import { LABEL_LEXICON, LABEL_RISK_PRIORITY } from "./lexicon.ts";
import { fold, matchAny, tokenize } from "./text.ts";

/** Result of classifying a script or URL. */
export interface ScriptClassification {
  actionClass: ActionClass;
  riskCategory: RiskCategory;
  ruleId: string;
  reason: string;
}

/**
 * AppleScript words that mutate state, drive the UI or escape to a shell.
 * A script containing any of them is never read-only.
 */
const APPLESCRIPT_MUTATING =
  /\b(?:do shell script|do javascript|do script|run script|load script|store script|system events|keystroke|key code|click|perform|set|make|move|delete|remove|erase|empty|send|reply|forward|redirect|bounce|open|close|quit|launch|activate|reopen|save|duplicate|copy|print|run|execute|restart|shut down|sleep|log out|mount|eject|write|import|export|add|synchronize|sync|check for new mail|install|update|reload|select|say|display|choose|start|stop|play|pause|call|dial|post|publish|upload|download|mkdir|trash)\b/;

/** Statement shapes a read-only AppleScript may consist of. */
const APPLESCRIPT_READ_STATEMENTS: readonly RegExp[] = [
  /^tell application "[^"]+"$/,
  /^tell application id "[^"]+"$/,
  /^end tell$/,
  /^(?:tell application (?:id )?"[^"]+" to )?(?:get|return|count|exists)\b.+$/,
  /^(?:tell application (?:id )?"[^"]+" to )?(?:the )?(?:name|title|url|path|version|id|index|bounds|subject|sender|content|text|source|properties|selection|clipboard|current date|frontmost|running)\b.*$/,
  /^try$/,
  /^end try$/,
  /^on error\b.*$/,
];

const CREDENTIAL_SCRIPT = /\b(?:keychain|password|passwd|passcode|security find-|security add-|find-generic-password|find-internet-password)\b/;

/** Remove AppleScript comments and normalise whitespace; returns lower-case statements. */
function appleScriptStatements(source: string): string[] {
  const withoutBlocks = source.replace(/\(\*[\s\S]*?\*\)/g, " ");
  return withoutBlocks
    .split(/\r?\n|\r/)
    .map((line) => line.replace(/(?:--|#).*$/, "").replace(/¬\s*$/, " ").replace(/\s+/g, " ").trim().toLowerCase())
    .filter((line) => line.length > 0);
}

/** True if an AppleScript source provably only reads state (see module docs). */
export function isReadOnlyAppleScript(source: string): boolean {
  const statements = appleScriptStatements(source);
  if (statements.length === 0) return false;
  for (const s of statements) {
    if (APPLESCRIPT_MUTATING.test(s)) return false;
    if (!APPLESCRIPT_READ_STATEMENTS.some((p) => p.test(s))) return false;
  }
  return true;
}

const JXA_READ_STATEMENT = /^(?:return\s+)?Application\((?:"[^"]+"|'[^']+')\)((?:\.[A-Za-z_]\w*(?:\(\))?|\[\d+\])*);?$/;
const JXA_MUTATING_MEMBER =
  /^(?:delete|send|close|quit|save|activate|make|open|print|move|duplicate|run|launch|click|keystroke|keyCode|doShellScript|doJavaScript|push|set|remove|reply|forward|reload|select|empty|execute|includeStandardAdditions)$/i;

/** True if a JXA source consists only of zero-argument property reads on an `Application(...)` object. */
export function isReadOnlyJxa(source: string): boolean {
  const statements = source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .split(/\r?\n|\r/)
    .map((line) => line.replace(/^\s*\/\/.*$/, "").trim())
    .filter((line) => line.length > 0);
  if (statements.length === 0) return false;
  for (const s of statements) {
    const m = JXA_READ_STATEMENT.exec(s);
    if (!m) return false;
    const members = (m[1] ?? "").match(/[A-Za-z_]\w*/g) ?? [];
    if (members.some((name) => JXA_MUTATING_MEMBER.test(name))) return false;
  }
  return true;
}

function referencesCredentialStore(foldedSource: string): boolean {
  if (CREDENTIAL_SCRIPT.test(foldedSource)) return true;
  return CREDENTIAL_APP_NAMES.some((name) => foldedSource.includes(`application "${name}"`) || foldedSource.includes(`application("${name}")`) || foldedSource.includes(`application('${name}')`));
}

/** Guess the most severe risk a free-form script or name expresses; `settings_change` when nothing matches. */
function riskFromWords(text: string): RiskCategory {
  const tokens = tokenize(text);
  for (const risk of LABEL_RISK_PRIORITY) {
    if (risk === "settings_change") continue;
    if (matchAny(tokens, LABEL_LEXICON[risk])) return risk;
  }
  if (/\brm\s+-|\brmdir\b|\bunlink\b|\btrash\b/.test(fold(text))) return "delete";
  return "settings_change";
}

/** Classify a `script` action. */
export function classifyScript(action: ActionOf<"script">): ScriptClassification {
  const folded = fold(action.source);
  switch (action.language) {
    case "applescript":
    case "jxa": {
      if (referencesCredentialStore(folded)) {
        return { actionClass: "irreversible", riskCategory: "credential", ruleId: "script.credential_store", reason: "script touches a keychain or password store" };
      }
      const readOnly = action.language === "applescript" ? isReadOnlyAppleScript(action.source) : isReadOnlyJxa(action.source);
      if (readOnly) {
        return { actionClass: "read", riskCategory: "none", ruleId: `script.${action.language}.read_only`, reason: "script matches the read-only allowlist" };
      }
      return {
        actionClass: "irreversible",
        riskCategory: riskFromWords(action.source),
        ruleId: `script.${action.language}`,
        reason: "script is not provably read-only",
      };
    }
    case "shortcut":
      return {
        actionClass: "irreversible",
        riskCategory: riskFromWords(action.source),
        ruleId: "script.shortcut",
        reason: "running a Shortcut has unknown effects",
      };
    case "url": {
      const u = classifyUrl(action.source);
      return { ...u, ruleId: u.ruleId.replace(/^url\./, "script.url.") };
    }
    default: {
      const unknown: { language: string } = action;
      return { actionClass: "irreversible", riskCategory: "settings_change", ruleId: "script.unknown", reason: `unknown script language "${unknown.language}"` };
    }
  }
}

const URL_SIDE_EFFECTS: readonly { risk: RiskCategory; words: ReadonlySet<string> }[] = [
  { risk: "delete", words: new Set(["delete", "remove", "destroy", "erase", "purge", "sil", "kaldir"]) },
  { risk: "send", words: new Set(["send", "gonder"]) },
  {
    risk: "submit",
    words: new Set(["unsubscribe", "confirm", "approve", "accept", "verify", "activate", "authorize", "authorise", "cancel", "submit", "vote", "revoke", "optout", "onayla", "iptal", "dogrula", "kabul"]),
  },
];

const DRAFT_SCHEMES = new Set(["mailto", "sms", "imessage", "message", "maps", "x-apple.systempreferences", "about", "data", "blob", "view-source", "chrome", "edge", "safari"]);
const CALL_SCHEMES = new Set(["tel", "telprompt", "facetime", "facetime-audio", "facetime-group", "callto", "skype", "sip", "whatsapp"]);
const SCRIPT_SCHEMES = new Set(["javascript", "vbscript", "applescript", "x-applescript"]);

/**
 * Classify opening a URL (via `browser.navigate` or a `script` of language `url`).
 *
 * - `http(s)`: reversible, unless the path or query carries a side-effect
 *   word (`/unsubscribe`, `?action=delete`, `/confirm/...`), since a GET can
 *   commit things;
 * - `mailto:`, `sms:`: reversible (opens a draft);
 * - `tel:`, `facetime:`: irreversible `send` (starts a call);
 * - `javascript:`, `file:`, `shortcuts:` and unknown schemes: irreversible.
 */
export function classifyUrl(url: string): ScriptClassification {
  const trimmed = url.trim();
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.\-]*):/.exec(trimmed);
  const hostPort = /^[a-zA-Z0-9.\-]+:\d+(?:\/|$)/.test(trimmed);
  const scheme = schemeMatch && !hostPort ? schemeMatch[1]!.toLowerCase() : "https";

  if (scheme === "http" || scheme === "https") {
    let decoded = trimmed;
    try {
      decoded = decodeURIComponent(trimmed);
    } catch {
      // Keep the raw URL when it is not valid percent-encoding.
    }
    const withoutScheme = decoded.replace(/^[a-zA-Z][a-zA-Z0-9+.\-]*:\/\//, "");
    const slash = withoutScheme.search(/[/?#]/);
    const pathAndQuery = slash >= 0 ? withoutScheme.slice(slash) : "";
    // Whole path segments and query keys/values only: "/unsubscribe" counts, the slug "/how-to-send-email" does not.
    const tokens = new Set(
      pathAndQuery
        .split(/[/?&=#;]+/)
        .map((segment) => fold(segment).replace(/\.[a-z0-9]{1,5}$/, ""))
        .filter((segment) => segment.length > 0),
    );
    for (const { risk, words } of URL_SIDE_EFFECTS) {
      for (const w of words) {
        if (tokens.has(w)) {
          return { actionClass: "irreversible", riskCategory: risk, ruleId: `url.side_effect.${risk}`, reason: `URL path or query contains "${w}"` };
        }
      }
    }
    return { actionClass: "reversible", riskCategory: "none", ruleId: "url.http", reason: "opening a web page" };
  }
  if (DRAFT_SCHEMES.has(scheme)) {
    return { actionClass: "reversible", riskCategory: "none", ruleId: `url.${scheme}`, reason: "opens a draft or a local view" };
  }
  if (CALL_SCHEMES.has(scheme)) {
    return { actionClass: "irreversible", riskCategory: "send", ruleId: "url.call", reason: "URL starts a call or message" };
  }
  if (SCRIPT_SCHEMES.has(scheme)) {
    return { actionClass: "irreversible", riskCategory: "submit", ruleId: "url.script", reason: "URL runs script code" };
  }
  return { actionClass: "irreversible", riskCategory: "settings_change", ruleId: "url.custom_scheme", reason: `URL scheme "${scheme}" may trigger an app action` };
}

/** Text arguments of an action that could carry data taken from the screen. */
export function actionTextArguments(action: Action): string[] {
  switch (action.type) {
    case "type":
      return [action.text];
    case "browser.fill":
      return [action.value];
    case "browser.navigate":
      return [action.url];
    case "script":
      return action.input === undefined ? [action.source] : [action.source, action.input];
    case "launch":
      return [action.bundleId, action.appName].filter((v): v is string => v !== undefined);
    case "menu":
      return [...action.path];
    default:
      return [];
  }
}
