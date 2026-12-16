import { describe, expect, it } from "vitest";
import { fixtureDomSnapshot } from "@freefall/protocol/fixtures";
import { domNodeLine, serializeDom } from "../src/index.ts";
import { dom, insurerPortalSnapshot } from "./fixtures.ts";

describe("serializeDom: insurer portal form", () => {
  const result = serializeDom(insurerPortalSnapshot());
  const text = result.text;

  it("renders the tab header and form controls", () => {
    expect(text.split("\n")[0]).toBe('tab 42 "New quote · Example Insurer" "https://portal.example-insurer.co.uk/quotes/new" (chrome) · snapshot portal-1');
    expect(text).toContain('[d20] form "Get a quote"');
    expect(text).toContain('[d21] heading2 "Your details"');
    expect(text).toContain('[d23] input[text] "Policy number" value="" (focused)');
    expect(text).toContain('[d25] input[date] "Date of birth" value="1985-04-12"');
    expect(text).toContain('[d28] select "Cover type" value="Comprehensive"');
    expect(text).toContain('[d31] checkbox "I agree to the terms" (unchecked)');
    expect(text).toContain('[d34] button "Get quote"');
    expect(text).toContain('[d35] button "Cancel" (disabled)');
  });

  it("never emits password or card values", () => {
    expect(text).toContain('[d29] input[password] "Password" (redacted)');
    expect(text).toContain('[d30] input[text] "Card number" (sensitive)');
    expect(text).not.toContain("4111");
  });

  it("drops labels duplicated by the control they label, hidden honeypots and decorative svg", () => {
    for (const ref of ["d22", "d24", "d26", "d32", "d6", "d7", "d33"]) expect(result.refs).not.toContain(ref);
  });

  it("shortens same-origin links and keeps cross-origin ones", () => {
    expect(text).toContain('[d3] link "Home" href="/"');
    expect(text).toContain('[d4] link "Claims" href="/claims"');
    expect(text).toContain('[d5] link "Help" href="https://help.example.com/faq"');
  });

  it("keeps the cookie dialog and marks offscreen elements", () => {
    expect(text).toContain('[d10] dialog "Cookies"');
    expect(text).toContain('[d11] text "We use cookies to improve your experience."');
    expect(text).toContain('[d41] link "Privacy policy" href="/privacy" (offscreen)');
  });

  it("can drop offscreen elements", () => {
    const dropped = serializeDom(insurerPortalSnapshot(), { offscreen: "drop" });
    expect(dropped.refs).not.toContain("d41");
    expect(dropped.text).toContain("offscreen elements hidden");
  });

  it("ranks offscreen elements last under a budget", () => {
    const small = serializeDom(insurerPortalSnapshot(), { maxTokens: 150 });
    expect(small.truncated).toBe(true);
    expect(small.refs).toContain("d23");
    expect(small.refs).not.toContain("d41");
  });
});

describe("serializeDom: protocol fixture", () => {
  it("renders the login page with a redacted password", () => {
    const text = serializeDom(fixtureDomSnapshot()).text;
    expect(text).toContain('[d3] input[password] "Password" (redacted)');
    expect(text).toContain('[d4] button "Get quote"');
  });
});

describe("domNodeLine", () => {
  it("drops a value accidentally sent for a password input", () => {
    const line = domNodeLine(dom("d1", "input", { inputType: "password", name: "PIN", value: "1234" }));
    expect(line).toBe('[d1] input[password] "PIN" (redacted)');
  });

  it("renders contenteditable and ARIA roles", () => {
    expect(domNodeLine(dom("d2", "div", { editable: true, name: "Comment" }))).toBe('[d2] div "Comment" (editable)');
    expect(domNodeLine(dom("d3", "div", { role: "switch", name: "Dark mode", checked: true }))).toBe('[d3] switch "Dark mode" (checked)');
  });
});
