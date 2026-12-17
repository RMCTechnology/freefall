/**
 * Local test site: an insurer-portal-like claim form plus helper pages,
 * served over plain HTTP. Chromium maps `*.test` to 127.0.0.1
 * (`--host-resolver-rules`), so the same server answers several origins:
 *
 * - `portal.insurer.test` — the claim form (labels, React-style controlled
 *   input, password and card fields, open and closed shadow DOM, same-origin
 *   and cross-origin iframes, submit button, search form, dynamic content);
 * - `other.test` — cross-origin iframe content;
 * - `bank.test` — a page that the test blocklists.
 *
 * Pages record what they observe in `window.__log` so tests can assert on
 * real page-side behaviour (events, submissions).
 */
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

/** Secrets pre-filled into sensitive fields; they must never reach the bridge. */
export const SECRETS = {
  password: "hunter2-SECRET-pw",
  card: "4111111111111111",
  cardByName: "5500005555555559",
  cvv: "737",
  bankText: "BANK-BALANCE-98765",
} as const;

const PORTAL = /* html */ `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Acme Insurance — File a claim</title>
<style>
  body { font: 15px/1.4 sans-serif; margin: 0; padding: 16px 24px; }
  header { display: flex; gap: 16px; align-items: center; border-bottom: 1px solid #ccc; padding-bottom: 8px; }
  label { display: block; margin-top: 10px; }
  input, select, textarea { font: inherit; padding: 4px; width: 280px; }
  input[type=checkbox], input[type=radio] { width: auto; }
  .row { display: flex; gap: 32px; }
  .hidden-thing { display: none; }
  iframe { width: 320px; height: 110px; border: 4px solid #888; padding: 6px; }
  #spacer { height: 1200px; }
</style>
</head>
<body>
<header>
  <a href="/">Acme Insurance</a>
  <nav aria-label="Main"><a href="/policies">My policies</a> <a href="/claims">Claims</a></nav>
  <form role="search" id="site-search" action="/search">
    <input type="search" name="q" aria-label="Search the site">
  </form>
</header>
<main>
  <h1>File a claim</h1>
  <p>Please describe what happened. Fields marked * are required.</p>
  <form id="claim" action="/submit" method="post">
    <fieldset>
      <legend>Policy holder</legend>
      <label for="fullname">Full name *</label>
      <input id="fullname" name="fullname" autocomplete="name" required>
      <label for="policy">Policy number</label>
      <input id="policy" name="policy" placeholder="POL-0000">
      <label>Email <input id="email" type="email" name="email"></label>
      <label for="password">Portal password</label>
      <input id="password" type="password" name="password" autocomplete="current-password">
    </fieldset>
    <fieldset>
      <legend>Claim</legend>
      <label for="claimtype">Claim type</label>
      <select id="claimtype" name="claimtype">
        <option value="">Choose…</option>
        <option value="auto">Motor / auto accident</option>
        <option value="home">Home damage</option>
        <option value="health">Health</option>
      </select>
      <label for="vehicle">Vehicle plate (controlled)</label>
      <input id="vehicle" name="vehicle">
      <p id="vehicle-mirror">Plate: (none)</p>
      <label for="desc">What happened?</label>
      <textarea id="desc" name="desc" rows="3"></textarea>
      <div class="row">
        <label><input type="radio" name="injured" value="yes" id="injured-yes"> Someone was injured</label>
        <label><input type="radio" name="injured" value="no" id="injured-no" checked> Nobody was injured</label>
      </div>
      <label><input type="checkbox" id="agree" name="agree"> I confirm the details are correct</label>
    </fieldset>
    <fieldset>
      <legend>Payment of excess</legend>
      <label for="cc">Card number</label>
      <input id="cc" name="cc" autocomplete="cc-number" inputmode="numeric">
      <label for="cardNumber2">Backup card</label>
      <input id="cardNumber2" name="cardNumber">
      <label for="cvv">CVV</label>
      <input id="cvv" name="cvv" size="4">
    </fieldset>
    <div data-freefall-redact>
      <p>Medical notes: MEDICAL-SECRET-NOTE</p>
      <label for="diagnosis">Diagnosis</label>
      <input id="diagnosis" name="diagnosis" value="MEDICAL-SECRET-VALUE">
    </div>
    <policy-widget id="widget"></policy-widget>
    <closed-widget id="closed"></closed-widget>
    <div class="hidden-thing"><button type="button">Hidden button</button></div>
    <button type="button" id="load-quote">Load quote</button>
    <button type="submit" id="submit-claim">Submit claim</button>
  </form>
  <section aria-label="Agent area">
    <iframe id="sameframe" src="/frame.html" title="Agent tools"></iframe>
    <iframe id="crossframe" src="http://other.test:__PORT__/cross.html" title="Partner widget"></iframe>
  </section>
  <div id="dynamic"></div>
  <p id="status" role="status"></p>
  <div id="spacer"></div>
  <button type="button" id="far-button">Far away button</button>
</main>
<script>
  window.__log = [];
  const log = (entry) => window.__log.push(Object.assign({ at: Date.now() }, entry));
  for (const type of ["input", "change", "click", "focus", "keydown"]) {
    document.addEventListener(type, (e) => {
      const t = e.composedPath()[0];
      log({ type, id: t && t.id || null, trusted: e.isTrusted, value: t && "value" in t ? String(t.value) : null });
    }, true);
  }

  // Pre-filled sensitive values (as a browser's autofill or a page would do).
  document.getElementById("password").value = ${JSON.stringify(SECRETS.password)};
  document.getElementById("cc").value = ${JSON.stringify(SECRETS.card)};
  document.getElementById("cardNumber2").value = ${JSON.stringify(SECRETS.cardByName)};
  document.getElementById("cvv").value = ${JSON.stringify(SECRETS.cvv)};

  // React-style controlled input: the instance "value" property is shadowed by a
  // tracker (like React's inputValueTracking). A change is only seen when the
  // DOM value differs from the tracked one at the next input event, and the
  // component re-renders the DOM value from state afterwards.
  (function controlled() {
    const input = document.getElementById("vehicle");
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    let tracked = "";
    window.__reactState = { vehicle: "", renders: 0, ignored: 0 };
    Object.defineProperty(input, "value", {
      configurable: true,
      get() { return desc.get.call(this); },
      set(v) { tracked = String(v); desc.set.call(this, v); },
    });
    const render = () => {
      window.__reactState.renders++;
      input.value = window.__reactState.vehicle.toUpperCase();
      document.getElementById("vehicle-mirror").textContent = "Plate: " + (window.__reactState.vehicle || "(none)");
    };
    input.addEventListener("input", () => {
      const current = desc.get.call(input);
      if (current === tracked) { window.__reactState.ignored++; return; }
      tracked = current;
      window.__reactState.vehicle = current;
      render();
    });
  })();

  // Open shadow DOM widget.
  customElements.define("policy-widget", class extends HTMLElement {
    connectedCallback() {
      const root = this.attachShadow({ mode: "open" });
      root.innerHTML = '<style>:host{display:block;margin-top:12px}</style>' +
        '<label for="plate">Driver licence no.</label> <input id="plate" name="licence">' +
        '<button type="button" id="lookup">Look up driver</button>';
      root.getElementById("lookup").addEventListener("click", () => { window.__shadowClicked = (window.__shadowClicked || 0) + 1; });
    }
  });
  // Closed shadow DOM widget (only reachable via chrome.dom.openOrClosedShadowRoot).
  customElements.define("closed-widget", class extends HTMLElement {
    connectedCallback() {
      const root = this.attachShadow({ mode: "closed" });
      root.innerHTML = '<style>:host{display:block;margin-top:8px}</style><button type="button" id="closed-btn">Closed widget action</button>';
      root.getElementById("closed-btn").addEventListener("click", () => { window.__closedClicked = (window.__closedClicked || 0) + 1; });
    }
  });

  document.getElementById("claim").addEventListener("submit", (e) => {
    e.preventDefault();
    window.__submits = (window.__submits || 0) + 1;
    document.getElementById("status").textContent = "Claim submitted";
  });
  document.getElementById("site-search").addEventListener("submit", (e) => {
    e.preventDefault();
    window.__searches = (window.__searches || 0) + 1;
    document.getElementById("status").textContent = "Searching";
  });

  // A button whose effect arrives over the network and then animates in.
  document.getElementById("load-quote").addEventListener("click", async () => {
    window.__quoteStartedAt = Date.now();
    const res = await fetch("/api/quote?delay=300");
    const quote = await res.json();
    const box = document.getElementById("dynamic");
    let n = 0;
    await new Promise((resolve) => {
      const timer = setInterval(() => {
        const p = document.createElement("p");
        p.textContent = "Quote line " + (++n);
        box.append(p);
        window.__lastMutationAt = Date.now();
        if (n === 6) { clearInterval(timer); resolve(); }
      }, 40);
    });
    const p = document.createElement("p");
    p.id = "quote";
    p.textContent = "Quote ready: " + quote.amount + " TL";
    const accept = document.createElement("button");
    accept.type = "button";
    accept.textContent = "Accept quote";
    accept.addEventListener("click", () => { window.__accepted = true; });
    box.append(p, accept);
    window.__lastMutationAt = Date.now();
  });
</script>
</body>
</html>`;

const FRAME = /* html */ `<!doctype html>
<html><head><meta charset="utf-8"><title>Agent tools</title>
<style>body{margin:0;font:14px sans-serif} input{width:140px}</style></head>
<body>
  <label for="agentcode">Agent code</label> <input id="agentcode" name="agentcode">
  <button type="button" id="frame-btn">Verify agent</button>
  <script>
    window.__log = [];
    for (const type of ["input", "change", "click"]) document.addEventListener(type, (e) => window.__log.push({ type, id: e.target.id }), true);
  </script>
</body></html>`;

const CROSS = /* html */ `<!doctype html>
<html><head><meta charset="utf-8"><title>Partner</title></head>
<body><button type="button">Partner secret button</button><p>CROSS-ORIGIN-TEXT</p></body></html>`;

const SECOND = /* html */ `<!doctype html>
<html><head><meta charset="utf-8"><title>Acme Insurance — Claim status</title></head>
<body><h1>Claim status</h1><p>Your claim CLM-42 is being reviewed.</p><a href="/portal.html">Back to the claim form</a></body></html>`;

const BANK = /* html */ `<!doctype html>
<html><head><meta charset="utf-8"><title>My Bank — Accounts</title></head>
<body><h1>Accounts</h1><p>${SECRETS.bankText}</p><button type="button" id="transfer">Transfer money</button></body></html>`;

export interface TestSite {
  port: number;
  url(host: string, path: string): string;
  /** Requests seen by the server (`host path`). */
  readonly requests: string[];
  close(): Promise<void>;
}

/** Starts the local test site on a free port. */
export async function startTestSite(): Promise<TestSite> {
  const requests: string[] = [];
  let port = 0;
  const server: Server = createServer((req, res) => {
    const host = (req.headers.host ?? "").replace(/:\d+$/, "");
    const url = new URL(req.url ?? "/", "http://x");
    requests.push(`${host} ${url.pathname}`);
    const html = (body: string): void => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(body);
    };
    if (url.pathname === "/api/quote") {
      const delay = Math.min(5000, Number(url.searchParams.get("delay") ?? "0"));
      setTimeout(() => {
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify({ amount: "1,234" }));
      }, delay);
      return;
    }
    if (host === "bank.test") return html(BANK);
    if (host === "other.test") return html(CROSS);
    switch (url.pathname) {
      case "/":
      case "/portal.html":
        return html(PORTAL.replace("__PORT__", String(port)));
      case "/frame.html":
        return html(FRAME);
      case "/second.html":
        return html(SECOND);
      case "/favicon.ico":
        res.writeHead(204);
        res.end();
        return;
      default:
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  return {
    port,
    requests,
    url: (host, path) => `http://${host}:${port}${path}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
