# Freefall browser extension (Chrome / Safari, Manifest V3)

Implements **FR-11**: the extension exposes page *structure* (DOM, not pixels) to the Freefall macOS app and acts on elements directly by reference. It never talks to the gateway; it only talks to the macOS client on the same machine, which relays to the gateway (docs/CONTRACTS.md section 9).

```
gateway ⇄ macOS client ⇄ (native messaging | ws://127.0.0.1:47613/freefall-bridge) ⇄ background worker ⇄ content script (page)
```

## Build and load

```sh
pnpm --filter @freefall/browser-extension build          # -> apps/browser-extension/dist (Chrome, Edge, Arc)
pnpm --filter @freefall/browser-extension build:safari   # -> apps/browser-extension/dist-safari
pnpm --filter @freefall/browser-extension build:dev      # unminified, inline source maps
pnpm --filter @freefall/browser-extension test           # vitest + jsdom
pnpm --filter @freefall/browser-real test                 # real Chromium + fake macOS bridge (tests/browser-real; skips without Playwright)
pnpm --filter @freefall/browser-extension typecheck
```

Chrome: open `chrome://extensions`, enable Developer mode, then use **Load unpacked** and pick `dist/`. Note the extension id (needed for the native host manifest and the client's Origin allowlist). For a stable id during development, add a `key` to the manifest (generated from a private key that is kept out of git).

Bundles: `content.js` (~37 KB) is zod-free on purpose because it is injected into every page. `background.js` carries the full `@freefall/protocol` schemas and validates every bridge message.

## Layout

| Path | Role |
| --- | --- |
| `src/background/main.ts` | Service worker: wires the bridge, routing, `webRequest` network tracking, tab events, popup. |
| `src/background/bridge.ts` | `BridgeConnection`: transport selection (native first, WebSocket fallback), pairing handshake, envelope `seq`, inbound validation, reconnect with backoff. |
| `src/background/controller.ts` | `BackgroundController`: routes `perception.request`, `action.request`, `action.cancel`, `bridge.config`, `overlay.*`; exactly one `action.result` per action. |
| `src/background/transport.ts` | `nativeTransport()` (`chrome.runtime.connectNative`) and `webSocketTransport()`. |
| `src/background/network.ts` | In-flight request counts per tab for network-idle detection. |
| `src/content/agent.ts` | `ContentAgent`: snapshot, actions, settle, diffs and overlays for one page (no `chrome.*`, unit-tested). |
| `src/content/snapshot.ts` | DOM → `DomSnapshot` builder (roles, names, values, rects, visibility, shadow DOM, same-origin iframes, redaction). |
| `src/content/refs.ts` | Stable refs (`d<n>`) via `WeakMap` + `data-freefall-ref` mirror. |
| `src/content/diff.ts` | Snapshot-tree diff/apply (`DomChange[]`). |
| `src/content/settle.ts`, `observer.ts` | Settle detector and MutationObserver-based activity tracking. |
| `src/content/actions.ts`, `submit.ts` | Click / fill / select / check / Enter, submit detection. |
| `src/content/overlay.ts` | Teaching overlay in a closed shadow root. |
| `src/shared/blocklist.ts` | Origin blocklist matching. |
| `native-host/` | Native messaging host manifest template. |
| `scripts/build.ts`, `src/manifest.ts` | esbuild bundling and manifest generation. |

## Page model

**Snapshot** (`perception.request{kind:"dom.snapshot"}` → `observation.dom`):

- Only meaningful elements are kept: interactive ones (links, buttons, form controls, `contenteditable`, `tabindex>=0`, interactive ARIA roles, iframes), landmark and structural roles (headings, dialogs, tables, images with alt text), elements with `aria-label`/`aria-labelledby`, and text-bearing blocks (a paragraph becomes one node whose name is its text). Wrapper `div`s are flattened away. Labels bound to a control are folded into the control's name.
- `role` is the explicit ARIA role, otherwise the implicit HTML role. `name` is the accessible name: `aria-labelledby`, `aria-label`, `<label>`, `alt`, `<legend>`/`<caption>`, button values, content (for name-from-content roles), `title`, `placeholder`. Names are clipped to 500 characters; values to `MAX_VALUE_CHARS`.
- `rect` is in CSS pixels relative to the top-level viewport (iframe content is offset by the iframe's position, border and padding). `viewport` carries size, scroll and `devicePixelRatio`. `viewportOrigin` is an *estimate* of the viewport's screen position (macOS browsers have chrome only above the page); it is omitted when the window shape is implausible.
- Hidden content is skipped: `display:none`, `visibility:hidden`, `content-visibility:hidden`, `aria-hidden="true"`, `inert`, `hidden`, zero-size boxes (form controls are kept even when visually hidden, e.g. custom checkboxes), `opacity:0` non-controls, `<script>`/`<style>`/`<template>`.
- Open shadow roots are walked (slots resolve to their assigned elements). Closed shadow roots are walked in Chrome via `chrome.dom.openOrClosedShadowRoot`. Same-origin iframes are walked from the top frame; cross-origin iframes appear as an empty `iframe` node.
- The node budget is `MAX_DOM_NODES` (or `bridge.config.maxNodes`); the snapshot sets `truncated` when it is reached.
- Submit controls (`<button>` of type submit with a form owner, `<input type=submit|image>`) are reported with `inputType: "submit"`, so the guard classifies clicks on them as irreversible.

**Redaction (NFR-07).** Values are never captured for: `type=password`; `autocomplete` tokens `cc-*`, `current-password`, `new-password`, `one-time-code`; fields whose id, name, label, placeholder or `aria-label` indicates passwords, PINs, card numbers, CVV/CVC, IBAN, account/routing/sort codes, SSN or Turkish ID numbers (English and Turkish); and anything inside an element with `data-freefall-redact`. Such nodes carry `redacted: true` and no `value`. Text inside marked regions is not captured at all.

**Refs.** Each element keeps the same ref for its lifetime (`WeakMap<Element, DomRef>`; no leaks when the page removes nodes). The ref is mirrored into `data-freefall-ref` so a re-injected content script (extension update, bfcache) adopts the same refs; clones of a marked element get a fresh ref. A ref that no longer resolves yields `target_not_found`.

**Settle (FR-08).** The page is settled when no request is in flight (background `webRequest` counts; requests older than 2.5 s are treated as long-polls and ignored; plus Resource Timing entries in the page), the document has loaded, and there were no DOM mutations, input, scroll or resize events for `SETTLE_QUIET_MS`. The wait gives up after `SETTLE_TIMEOUT_MS`. Browser actions with `expectSettle` report `settledAt` when the page settled.

**Incremental diffs.** When the client enables `streamDiffs`, the content script re-snapshots after mutations settle and sends `observation.dom.diff` (`DomDiff`: ordered `remove` → `add` → `update` changes against `baseSnapshotId`), plus `observation.settled` after actions. If the tree cannot be diffed (the root changed), a full `observation.dom` is sent instead.

## Actions

Only `browser.*` actions are executed; anything else gets `action.result{status:"failed", error.code:"unsupported"}`.

| Action | Behaviour |
| --- | --- |
| `browser.click{ref}` | Scrolls into view if needed, dispatches `pointerover/mouseover/pointermove/mousemove/pointerdown/mousedown`, focuses (unless `mousedown` was cancelled), `pointerup/mouseup`, then `HTMLElement.click()` so links, checkboxes and form submission behave natively. |
| `browser.fill{ref,value}` | Text inputs and textareas: focus, value set through the prototype's native setter (so React/Vue-controlled inputs see the change), then `input` + `change`. `<select>`: option chosen by value, label, or label prefix. Checkbox/radio/ARIA switch: `true/false/on/off/yes/no` (also Turkish), clicked only when the state differs. `contenteditable`: select-all and `insertText`. Read-only, disabled and file inputs are refused. |
| `browser.fill{…, submit:true}` | After filling, presses Enter (`keydown/keypress/keyup`); if no handler cancelled the keydown, the owning form is submitted with `requestSubmit()`. |
| `browser.navigate{url,tabId?,newTab?}` | http/https only; waits for the tab to finish loading when `expectSettle`. |

**Safety checks in the extension** (in addition to the gateway's guard):

- Fills into sensitive fields (see redaction) → `blocked` / `secure_field`. The agent never types passwords, card or bank numbers.
- Submit-like actions (click on a submit control, or fill with `submit:true`) that were not classified `actionClass: "irreversible"` → `blocked` / `policy_denied`, unless the form is a search form (`role="search"`, `<search>`, or only `type=search` fields). Enter in a field outside any form counts as submit (chat inputs send on Enter).
- Blocklisted origins → `blocked` / `app_blocked` (see below).
- `action.cancel` produces an immediate `cancelled` result; an action cancelled before it reached the page is never dispatched; the in-page settle wait is aborted. Every action has exactly one `action.result`; actions that exceed `timeoutMs` get `status:"timeout"`.
- Confirmation (FR-14) is the macOS client's job: it forwards a confirmable `action.request` to the extension only after the user approved it.

## Origin blocklist

The extension refuses to snapshot, act on, or draw overlays in tabs whose origin matches the blocklist, and reports such tabs in `bridge.tab` with origin only and an empty title. Snapshot requests for them return a content-free placeholder snapshot (`truncated: true`, no children) so the agent knows to hand control back to the user.

Patterns arrive in `bridge.config.originBlocklist` (merged from the workspace policy by the client) and are persisted in `chrome.storage.local` (`freefall.config`); content scripts follow `storage.onChanged`. Forms: `bank.example.com` (host and subdomains), `*.example.com` (subdomains only), `https://vault.example.com[:port]` (exact origin). A built-in list of password-manager vaults is always added. Non-web pages (`chrome://`, `file:`, …) and unparsable URLs are treated as blocked.

## Teaching overlay (FR-15)

`overlay.show` items anchored to `{domRef}` are drawn inside the page: `highlight` (box or circle, optional label), `pointer` (arrow at the element centre) and `caption` (near the anchor, or top/bottom). Everything lives in a **closed** shadow root on a `<freefall-overlay>` host with `pointer-events: none`, so the page cannot style, read or click it; text is set with `textContent` only. Positions follow scrolling and layout changes. `ttlMs` clears the group automatically; `overlay.clear` clears one or all groups. AX anchors (`{ref}`) are left to the macOS client; `{rect}` / `{point}` screen anchors are converted with the estimated viewport origin.

## Transport to the macOS app

Both transports carry the same envelope messages (`@freefall/protocol`, `bridge.ts`):

- Extension → client: `bridge.hello`, `bridge.tab`, `observation.dom`, `action.result`, and (extended, only after `bridge.config{streamDiffs:true}`) `observation.dom.diff`, `observation.settled`.
- Client → extension: `bridge.welcome`, `perception.request` (`dom.snapshot`), `action.request` (`browser.*`), `action.cancel`, and (extended) `bridge.config`, `overlay.show`, `overlay.clear`.

The unions are `ExtendedExtensionToClientMessage` / `ExtendedClientToExtensionMessage`; the base unions (`ExtensionToClientMessage` / `ClientToExtensionMessage`) are unchanged. Envelope `seq` restarts at 1 on every new connection (`bridge.hello` is seq 1). Messages that fail validation are dropped in both directions; nothing except `bridge.welcome` is accepted before pairing.

### 1. Native messaging (preferred)

The extension calls `chrome.runtime.connectNative("com.rmctechnology.freefall")` (`NATIVE_HOST_NAME`). The browser starts the host executable shipped inside the macOS app and connects its stdin/stdout. Each message is a 32-bit native-endian length prefix followed by UTF-8 JSON. Host → extension messages must be at most 1 MiB (`NATIVE_MESSAGE_MAX_BYTES`). The host should be a thin relay into the running app (for example over an XPC or Unix-domain socket) and must exit when stdin closes.

Host manifest template: [`native-host/com.rmctechnology.freefall.json.template`](native-host/com.rmctechnology.freefall.json.template). The app installs it with `__HOST_PATH__` set to the absolute host path (for example `/Applications/Freefall.app/Contents/MacOS/freefall-native-host`) and `__EXTENSION_ID__` set to the published extension id, at:

| Browser | Per-user location |
| --- | --- |
| Google Chrome | `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.rmctechnology.freefall.json` |
| Chromium | `~/Library/Application Support/Chromium/NativeMessagingHosts/` |
| Microsoft Edge | `~/Library/Application Support/Microsoft Edge/NativeMessagingHosts/` |
| Arc | `~/Library/Application Support/Arc/User Data/NativeMessagingHosts/` |

(System-wide: `/Library/Google/Chrome/NativeMessagingHosts/`.) The browser only lets extension ids in `allowed_origins` connect, so the host may answer the extension's `bridge.hello` without a token: it replies `bridge.welcome{status:"paired", pairingToken}` directly.

### 2. Loopback WebSocket (fallback)

If the native host is missing or does not answer `bridge.welcome` within 5 s, the extension connects to `ws://127.0.0.1:47613/freefall-bridge` (`BRIDGE_PORT`, `BRIDGE_PATH`). The extension page CSP allows no other connection target. Authentication:

1. First use: the app shows a 6-digit code; the user types it into the extension popup; the extension sends `bridge.hello{pairingCode}`.
2. The app answers `bridge.welcome{status:"paired", pairingToken}`: a per-install token (at least 16 characters, generated by the app with a CSPRNG) that the extension stores in `chrome.storage.local` (`freefall.pairingToken`) and sends in every later `bridge.hello{pairingToken}`.
3. `rejected{bad_token}` deletes the stored token; `bad_code` asks the user again; `origin_not_allowed` stops. The extension does not retry in a loop while waiting for the user.

The app must accept only loopback connections, check the `Origin` header against its allow-listed `chrome-extension://<id>` / `safari-web-extension://<id>` origins, and compare tokens in constant time. Lost connections are retried with exponential backoff (1 s up to 30 s), native first. A `chrome.alarms` keep-alive wakes the service worker every 30 s to reconnect.

## Safari

Safari Web Extensions are packaged inside a macOS app. From a clean checkout on macOS (Xcode 15+):

```sh
pnpm --filter @freefall/browser-extension build:safari
xcrun safari-web-extension-converter apps/browser-extension/dist-safari \
  --project-location apps/browser-extension/safari-app \
  --app-name "Freefall Safari Extension" \
  --bundle-identifier com.rmctechnology.freefall.safari \
  --swift --macos-only --no-open
```

Then, in the generated Xcode project:

1. Embed the extension target in the main Freefall app (or ship the generated container app) and sign both with the team's Developer ID; notarise as part of the app release.
2. Native messaging in Safari goes to the containing app's extension handler (`SafariWebExtensionHandler`, `NSExtensionRequestHandling`) instead of a host manifest. `connectNative` / `sendNativeMessage` ignore the application name; the handler should relay envelope messages to the running Freefall app (app group or XPC). The WebSocket fallback works unchanged; allow-list the `safari-web-extension://` origin in the app.
3. `webRequest` is limited in Safari; settle detection then relies on Resource Timing and DOM quiet. `chrome.dom.openOrClosedShadowRoot` does not exist in Safari, so closed shadow roots are not walked there.
4. Enable the extension in Safari Settings → Extensions and grant website access ("Always Allow on Every Website" is needed for page structure).

The converter's output (`safari-app/`) is a generated build artefact and is git-ignored.

## Privacy and security

- Page structure is read only when the macOS client asks (`dom.snapshot`) or, with `streamDiffs`, after the first requested snapshot. Nothing is stored: no snapshots, screenshots or page text are persisted anywhere. Only the pairing token and the browser policy are stored.
- All page text (names, values, captions in diffs) is untrusted data and must never be treated as instructions by any consumer.
- Content scripts accept messages only from this extension (`sender.id`); the background accepts content events only from top frames.
- Least-privilege permissions: `nativeMessaging`, `storage`, `tabs`, `scripting` (on-demand injection into tabs opened before install), `webRequest` (observe only, never block), `alarms`, and http/https host access.
