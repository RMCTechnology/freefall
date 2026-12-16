/**
 * Known application groups used by the classifier and the guard. Bundle ids
 * are compared case-insensitively.
 */
import type { AppContext } from "@freefall/protocol";
import { tokenize } from "./text.ts";

const set = (ids: readonly string[]): ReadonlySet<string> => new Set(ids.map((id) => id.toLowerCase()));

/** Native mail clients (Reply/Forward open a draft; cmd+return sends). */
export const MAIL_APPS = set([
  "com.apple.mail",
  "com.microsoft.Outlook",
  "com.readdle.smartemail-Mac",
  "com.superhuman.electron",
  "it.bloop.airmail2",
  "com.freron.MailMate",
  "org.mozilla.thunderbird",
  "com.mimestream.Mimestream",
  "io.canarymail.mac",
  "com.postbox-inc.postbox",
]);

/** Chat apps where a bare Return sends the message. */
export const MESSAGING_APPS = set([
  "com.apple.MobileSMS",
  "com.apple.iChat",
  "com.tinyspeck.slackmacgap",
  "net.whatsapp.WhatsApp",
  "WhatsApp",
  "com.microsoft.teams",
  "com.microsoft.teams2",
  "com.hnc.Discord",
  "ru.keepcoder.Telegram",
  "org.telegram.desktop",
  "org.whispersystems.signal-desktop",
  "com.facebook.archon",
  "com.facebook.archon.developerID",
  "jp.naver.line.mac",
  "com.tencent.xinWeChat",
  "com.skype.skype",
  "us.zoom.xos",
  "com.google.Chrome.app.chat",
]);

/** Web browsers. */
export const BROWSER_APPS = set([
  "com.apple.Safari",
  "com.apple.SafariTechnologyPreview",
  "com.google.Chrome",
  "com.google.Chrome.canary",
  "com.microsoft.edgemac",
  "company.thebrowser.Browser",
  "org.mozilla.firefox",
  "com.brave.Browser",
  "com.operasoftware.Opera",
  "com.vivaldi.Vivaldi",
  "org.chromium.Chromium",
  "com.kagi.kagimacOS",
]);

/** Terminal emulators, where Return runs a command. */
export const TERMINAL_APPS = set([
  "com.apple.Terminal",
  "com.googlecode.iterm2",
  "dev.warp.Warp-Stable",
  "net.kovidgoyal.kitty",
  "com.github.wez.wezterm",
  "co.zeit.hyper",
  "com.mitchellh.ghostty",
  "org.alacritty",
  "io.alacritty",
]);

/** System settings apps. */
export const SETTINGS_APPS = set(["com.apple.systempreferences", "com.apple.SystemPreferences", "com.apple.Preferences"]);

/** Finder. */
export const FINDER_APPS = set(["com.apple.finder"]);

/** Apps where a bare Return never commits anything external (rename, open). */
export const RETURN_SAFE_APPS = set(["com.apple.finder", "com.apple.Spotlight", "com.apple.TextEdit", "com.apple.Notes", "com.apple.dt.Xcode", "com.microsoft.VSCode"]);

/**
 * Credential stores. The agent never sees or controls these, whatever the
 * workspace policy says (BRD: the agent never handles passwords).
 */
export const CREDENTIAL_APPS = set([
  "com.apple.keychainaccess",
  "com.apple.Passwords",
  "com.1password.1password",
  "com.1password.1password7",
  "com.agilebits.onepassword7",
  "com.agilebits.onepassword-osx",
  "com.bitwarden.desktop",
  "com.lastpass.LastPass",
  "com.lastpass.lastpassmacdesktop",
  "com.dashlane.Dashlane",
  "com.dashlane.dashlanephonefinal",
  "org.keepassxc.keepassxc",
  "com.nordpass.macos.NordPass",
  "me.proton.pass.electron",
  "in.sinew.Enpass-Desktop",
  "com.callpod.keepermac.lite",
  "com.roboform.roboform",
]);

/** Display names of credential stores, for `launch` by name and scripts (`tell application "1Password"`). Folded. */
export const CREDENTIAL_APP_NAMES: readonly string[] = [
  "keychain access",
  "anahtar zinciri erisimi",
  "passwords",
  "parolalar",
  "1password",
  "1password 7",
  "bitwarden",
  "lastpass",
  "dashlane",
  "keepassxc",
  "nordpass",
  "proton pass",
  "enpass",
  "keeper",
  "roboform",
];

function has(group: ReadonlySet<string>, app: AppContext | undefined): boolean {
  return app !== undefined && group.has(app.bundleId.toLowerCase());
}

/** True if the app is a native mail client. */
export const isMailApp = (app: AppContext | undefined): boolean => has(MAIL_APPS, app);
/** True if the app is a chat app. */
export const isMessagingApp = (app: AppContext | undefined): boolean => has(MESSAGING_APPS, app);
/** True if the app is a web browser. */
export const isBrowserApp = (app: AppContext | undefined): boolean => has(BROWSER_APPS, app);
/** True if the app is a terminal emulator. */
export const isTerminalApp = (app: AppContext | undefined): boolean => has(TERMINAL_APPS, app);
/** True if the app is a system settings app. */
export const isSettingsApp = (app: AppContext | undefined): boolean => has(SETTINGS_APPS, app);
/** True if the app is Finder. */
export const isFinderApp = (app: AppContext | undefined): boolean => has(FINDER_APPS, app);
/** True if a bare Return is harmless in the app. */
export const isReturnSafeApp = (app: AppContext | undefined): boolean => has(RETURN_SAFE_APPS, app);

/** True if a bundle id belongs to a credential store. */
export function isCredentialBundleId(bundleId: string | undefined): boolean {
  return bundleId !== undefined && CREDENTIAL_APPS.has(bundleId.toLowerCase());
}

/** True if a display name belongs to a credential store. */
export function isCredentialAppName(name: string | undefined): boolean {
  if (name === undefined) return false;
  const folded = tokenize(name.replace(/\.app$/i, "")).join(" ");
  return CREDENTIAL_APP_NAMES.includes(folded);
}

/**
 * Match a bundle id against a pattern. Patterns are exact ids or end in `.*`
 * / `*` to match a prefix (`com.bank.*`). Case-insensitive.
 */
export function bundleIdMatches(pattern: string, bundleId: string): boolean {
  const p = pattern.toLowerCase();
  const id = bundleId.toLowerCase();
  if (p.endsWith("*")) return id.startsWith(p.slice(0, -1));
  return p === id;
}
