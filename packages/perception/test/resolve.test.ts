import { describe, expect, it } from "vitest";
import type { AXSnapshot } from "@freefall/protocol";
import { AxTree, DomTree, findAxElements, findDomElements, hitTestAx, parseElementQuery, remapAxRefs, scoreText } from "../src/index.ts";
import { ax, finderSnapshot, insurerPortalSnapshot, mailComposeSnapshot } from "./fixtures.ts";

const mail = AxTree.fromSnapshot(mailComposeSnapshot());
const finder = AxTree.fromSnapshot(finderSnapshot());
const portal = DomTree.fromSnapshot(insurerPortalSnapshot());

function turkishMail(): AXSnapshot {
  return {
    snapshotId: "tr-1",
    app: { bundleId: "com.apple.mail", name: "Mail", pid: 1, windowTitle: "Yeni İleti" },
    capturedAt: 0,
    truncated: false,
    root: ax("e1", "AXWindow", { label: "Yeni İleti", frame: { x: 0, y: 0, w: 800, h: 600 } }, [
      ax("e2", "AXButton", { label: "Gönder", frame: { x: 10, y: 10, w: 60, h: 24 } }),
      ax("e3", "AXButton", { label: "Ek Dosya İliştir", frame: { x: 80, y: 10, w: 60, h: 24 } }),
      ax("e4", "AXStaticText", { value: "Konu:", frame: { x: 10, y: 50, w: 50, h: 20 } }),
      ax("e5", "AXTextField", { value: "", frame: { x: 70, y: 50, w: 500, h: 22 } }),
      ax("e6", "AXTextField", { label: "Şifre", secure: true, subrole: "AXSecureTextField", frame: { x: 70, y: 80, w: 200, h: 22 } }),
      ax("e7", "AXButton", { label: "Çıkış", enabled: false, frame: { x: 700, y: 10, w: 60, h: 24 } }),
    ]),
  };
}
const trMail = AxTree.fromSnapshot(turkishMail());

describe("parseElementQuery", () => {
  it("separates role words from text in English and Turkish", () => {
    expect(parseElementQuery("the Send button")).toEqual({ text: "send", role: "button" });
    expect(parseElementQuery("Gönder düğmesine")).toEqual({ text: "gonder", role: "dugme" });
    expect(parseElementQuery("Kaydet butonuna")).toEqual({ text: "kaydet", role: "buton" });
    expect(parseElementQuery("konu alanına")).toEqual({ text: "konu", role: "alan" });
    expect(parseElementQuery("Subject field")).toEqual({ text: "subject", role: "field" });
    expect(parseElementQuery("Downloads")).toEqual({ text: "downloads" });
  });
});

describe("scoreText", () => {
  it("ranks exact > prefix > words > substring > fuzzy", () => {
    const exact = scoreText("send", "send")!.score;
    const prefix = scoreText("send", "send later")!.score;
    const words = scoreText("quote renewal", "renewal quote")!.score;
    const sub = scoreText("new", "renewal")!.score;
    const fuzzy = scoreText("sned", "send")!;
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(words);
    expect(words).toBeGreaterThan(sub);
    expect(fuzzy.kind).toBe("fuzzy");
    expect(sub).toBeGreaterThan(fuzzy.score);
    expect(scoreText("xyz", "send")).toBeUndefined();
  });
});

describe("findAxElements", () => {
  it("finds the Send button by text and role", () => {
    const [best] = findAxElements(mail, { text: "send", role: "button" });
    expect(best).toMatchObject({ ref: "e12", role: "button", matchKind: "exact", source: "ax" });
  });

  it("finds a field by its label and maps captions to the field they label", () => {
    expect(findAxElements(mail, { text: "Subject" })[0]!.ref).toBe("e26");
    const [konu] = findAxElements(trMail, { text: "konu", interactiveOnly: true });
    expect(konu).toMatchObject({ ref: "e5", matchKind: "label_for" });
  });

  it("is diacritic- and dotless-i-insensitive (EN/TR)", () => {
    expect(findAxElements(trMail, { text: "gonder" })[0]!.ref).toBe("e2");
    expect(findAxElements(trMail, { text: "GÖNDER" })[0]!.ref).toBe("e2");
    expect(findAxElements(trMail, { text: "ek dosya ilistir" })[0]!.ref).toBe("e3");
    expect(findAxElements(trMail, { text: "sifre" })[0]!.ref).toBe("e6");
    expect(findAxElements(trMail, { text: "cikis" })[0]!.ref).toBe("e7");
    expect(findAxElements(finder, { text: "indirilenler", role: "row" })[0]!.ref).toBe("e35");
    expect(findAxElements(finder, { text: "MASAÜSTÜ" })[0]!.ref).toBe("e33"); // the clickable row, named by its text
  });

  it("uses Turkish role words", () => {
    const q = parseElementQuery("Gönder düğmesine");
    expect(findAxElements(trMail, q)[0]!.ref).toBe("e2");
  });

  it("tolerates typos", () => {
    const [m] = findAxElements(mail, { text: "atach" });
    expect(m).toMatchObject({ ref: "e14", matchKind: "fuzzy" });
  });

  it("matches values of normal fields but never of secure ones", () => {
    expect(findAxElements(mail, { text: "ayse@example.com" })[0]!.ref).toBe("e22");
    expect(findAxElements(finder, { text: "Teklif_Formu" })[0]!.ref).toBe("e4001");
  });

  it("ranks disabled elements lower and can exclude them", () => {
    expect(findAxElements(trMail, { text: "cikis", enabledOnly: true })).toHaveLength(0);
  });

  it("lists elements by role only, nearest to a reference first", () => {
    const res = findAxElements(trMail, { role: "düğme", near: "e3", limit: 3 });
    expect(res.map((r) => r.ref)).toEqual(["e3", "e2", "e7"]);
    expect(res.every((r) => r.matchKind === "role")).toBe(true);
  });

  it("returns nothing for unrelated text", () => {
    expect(findAxElements(mail, { text: "kubernetes cluster" })).toEqual([]);
  });
});

describe("findDomElements", () => {
  it("finds inputs and buttons on the insurer portal", () => {
    expect(findDomElements(portal, { text: "postcode" })[0]!.ref).toBe("d27");
    expect(findDomElements(portal, { text: "get quote", role: "button" })[0]!.ref).toBe("d34");
    expect(findDomElements(portal, { text: "date of birth", interactiveOnly: true })[0]!.ref).toBe("d25");
  });

  it("does not match password values", () => {
    expect(findDomElements(portal, { text: "4111 1111" })).toEqual([]);
  });
});

describe("hitTestAx", () => {
  it("returns the deepest interactive element under a point", () => {
    expect(hitTestAx(mail, { x: 225, y: 148 })!.ref).toBe("e12");
    expect(hitTestAx(mail, { x: 500, y: 400 })!.ref).toBe("e31");
    expect(hitTestAx(mail, { x: 5000, y: 5000 })).toBeUndefined();
  });
});

describe("ref stability", () => {
  it("maps re-allocated refs to the same elements", () => {
    const prev = AxTree.fromSnapshot(turkishMail());
    const relaunched = turkishMail();
    relaunched.snapshotId = "tr-2";
    const renumber = (n: (typeof relaunched)["root"]): void => {
      n.ref = n.ref === "e1" ? "e1" : `e${Number(n.ref.slice(1)) + 100}`;
      n.children.forEach(renumber);
    };
    renumber(relaunched.root);
    const map = remapAxRefs(prev, AxTree.fromSnapshot(relaunched));
    expect(map.get("e2")).toBe("e102");
    expect(map.get("e6")).toBe("e106");
    expect(map.get("e5")).toBeUndefined(); // anonymous field: no identity
  });
});
