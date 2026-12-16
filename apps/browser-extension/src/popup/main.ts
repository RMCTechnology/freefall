/**
 * Popup: shows the bridge status and lets the user enter the one-time
 * pairing code displayed by the macOS app.
 */
import { isBridgeStatus } from "../shared/guards.ts";
import type { BridgeStatus, PopupRequest } from "../shared/internal.ts";

/** Human-readable status line. */
export function describeStatus(status: BridgeStatus): string {
  const via = status.transport === "native" ? "native messaging" : status.transport === "websocket" ? "local connection" : "";
  switch (status.state) {
    case "paired":
      return `Connected to the Freefall app${via ? ` via ${via}` : ""}. ${status.blocklistSize} blocked site patterns.`;
    case "connecting":
      return "Connecting to the Freefall app…";
    case "pairing_required":
      return status.rejectReason === "bad_code"
        ? "That code did not match. Enter the code shown in the Freefall app."
        : "Enter the pairing code shown in the Freefall app.";
    case "rejected":
      return "The Freefall app does not allow this extension.";
    case "disconnected":
      return "The Freefall app is not running. Open it to connect.";
  }
}

async function request(message: PopupRequest): Promise<BridgeStatus | undefined> {
  const response: unknown = await chrome.runtime.sendMessage(message);
  return isBridgeStatus(response) ? response : undefined;
}

function render(status: BridgeStatus | undefined): void {
  const line = document.getElementById("status");
  const form = document.getElementById("pair-form") as HTMLFormElement | null;
  if (line) line.textContent = status ? describeStatus(status) : "The extension is starting…";
  if (form) form.hidden = status?.paired === true;
}

function init(): void {
  const form = document.getElementById("pair-form") as HTMLFormElement | null;
  const input = document.getElementById("code") as HTMLInputElement | null;
  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    const code = (input?.value ?? "").replace(/\D/g, "");
    if (!/^[0-9]{6}$/.test(code)) {
      input?.setAttribute("aria-invalid", "true");
      return;
    }
    input?.removeAttribute("aria-invalid");
    if (input) input.value = "";
    void request({ kind: "pair", code }).then(render);
  });
  document.getElementById("reconnect")?.addEventListener("click", () => void request({ kind: "reconnect" }).then(render));
  document.getElementById("unpair")?.addEventListener("click", () => void request({ kind: "unpair" }).then(render));
  void request({ kind: "status" }).then(render);
  setInterval(() => void request({ kind: "status" }).then(render), 1000);
}

if (typeof document !== "undefined" && typeof chrome !== "undefined" && chrome.runtime?.id) init();
