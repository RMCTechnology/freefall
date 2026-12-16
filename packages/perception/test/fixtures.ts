/**
 * Realistic observation fixtures for perception tests: a Mail compose
 * window, a Finder window (Turkish UI), a canvas app, an insurer web portal
 * form and a generated 5,000-node tree.
 */
import type { AppContext, AXNode, AXSnapshot, DomNode, DomSnapshot, Rect } from "@freefall/protocol";
import { FIXTURE_NOW } from "@freefall/protocol/fixtures";

type AxInit = Partial<Omit<AXNode, "ref" | "role" | "children">>;

/** Build an AX node. */
export function ax(ref: string, role: string, init: AxInit = {}, children: AXNode[] = []): AXNode {
  return {
    ref,
    role,
    frame: { x: 0, y: 0, w: 100, h: 22 },
    enabled: true,
    focused: false,
    secure: false,
    actions: role === "AXButton" || role === "AXMenuItem" || role === "AXMenuBarItem" ? ["AXPress"] : [],
    ...init,
    children,
  };
}

function r(x: number, y: number, w: number, h: number): Rect {
  return { x, y, w, h };
}

export const mailApp: AppContext = { bundleId: "com.apple.mail", name: "Mail", pid: 501, windowTitle: "Re: Renewal quote" };

/**
 * Mail compose window inside the application element: menu bar, toolbar,
 * header fields with static-text captions, a scrolling body, scroll bars,
 * a splitter and decorative images.
 */
export function mailComposeSnapshot(): AXSnapshot {
  const menuBar = ax("e2", "AXMenuBar", { frame: r(0, 0, 1440, 24) }, [
    ax("e3", "AXMenuBarItem", { label: "Apple", frame: r(10, 0, 30, 24) }),
    ax("e4", "AXMenuBarItem", { label: "Mail", frame: r(40, 0, 40, 24) }),
    ax("e5", "AXMenuBarItem", { label: "File", frame: r(80, 0, 40, 24) }),
    ax("e6", "AXMenuBarItem", { label: "Edit", frame: r(120, 0, 40, 24) }),
    ax("e7", "AXMenuBarItem", { label: "Format", frame: r(160, 0, 50, 24) }),
  ]);
  const toolbar = ax("e11", "AXToolbar", { frame: r(200, 128, 800, 40) }, [
    ax("e12", "AXButton", { label: "Send", description: "Send", frame: r(210, 134, 30, 28) }),
    ax("e13", "AXGroup", { frame: r(250, 134, 200, 28) }, [
      ax("e14", "AXButton", { label: "Attach", description: "Attach a file", frame: r(250, 134, 30, 28) }),
      ax("e15", "AXButton", { description: "Format", frame: r(290, 134, 30, 28) }),
      ax("e16", "AXImage", { frame: r(330, 134, 20, 20) }),
    ]),
  ]);
  const header = ax("e20", "AXGroup", { frame: r(200, 168, 800, 120) }, [
    ax("e21", "AXStaticText", { value: "To:", frame: r(210, 172, 30, 20) }),
    ax("e22", "AXTextField", { label: "To:", value: "ayse@example.com", frame: r(250, 170, 700, 22), actions: ["AXConfirm"] }),
    ax("e23", "AXStaticText", { value: "Cc:", frame: r(210, 198, 30, 20) }),
    ax("e24", "AXTextField", { label: "Cc:", value: "", frame: r(250, 196, 700, 22) }),
    ax("e25", "AXStaticText", { value: "Subject:", frame: r(210, 224, 60, 20) }),
    ax("e26", "AXTextField", { label: "Subject:", value: "Re: Renewal quote", frame: r(280, 222, 670, 22) }),
    ax("e27", "AXPopUpButton", { label: "From:", value: "Mert <mert@example.com>", frame: r(250, 250, 300, 22), actions: ["AXPress", "AXShowMenu"] }),
  ]);
  const body = ax("e30", "AXScrollArea", { frame: r(200, 290, 800, 400) }, [
    ax("e31", "AXTextArea", {
      label: "Message body",
      value: "Hi Ayşe,\n\nThanks for the renewal quote. I'll call you tomorrow.\n\nBest,\nMert",
      focused: true,
      frame: r(200, 290, 785, 800),
    }),
    ax("e32", "AXScrollBar", { frame: r(985, 290, 15, 400) }, [ax("e33", "AXValueIndicator", { frame: r(985, 290, 15, 100) })]),
  ]);
  const window = ax(
    "e10",
    "AXWindow",
    { label: "Re: Renewal quote", frame: r(200, 100, 800, 600), actions: ["AXRaise"] },
    [
      ax("e40", "AXButton", { subrole: "AXCloseButton", frame: r(208, 106, 14, 14) }),
      ax("e41", "AXButton", { subrole: "AXMinimizeButton", frame: r(228, 106, 14, 14) }),
      ax("e42", "AXStaticText", { value: "Re: Renewal quote", frame: r(500, 104, 200, 16) }),
      toolbar,
      header,
      ax("e35", "AXSplitter", { frame: r(200, 288, 800, 2) }),
      body,
      // Zero-size and offscreen noise.
      ax("e50", "AXGroup", { frame: r(0, 0, 0, 0) }),
      ax("e51", "AXButton", { label: "Hidden action", frame: r(3000, 3000, 20, 20) }),
    ],
  );
  return {
    snapshotId: "mail-1",
    app: mailApp,
    focusedRef: "e31",
    capturedAt: FIXTURE_NOW,
    truncated: false,
    root: ax("e1", "AXApplication", { label: "Mail", frame: r(0, 0, 0, 0) }, [menuBar, window]),
  };
}

export const finderApp: AppContext = { bundleId: "com.apple.finder", name: "Finder", pid: 377, windowTitle: "İndirilenler" };

/** Finder window (Turkish UI): sidebar outline, toolbar, a file list in a scroll area with offscreen rows. */
export function finderSnapshot(fileCount = 40): AXSnapshot {
  const sidebarItems = ["AirDrop", "Son Kullanılanlar", "Uygulamalar", "Masaüstü", "Belgeler", "İndirilenler"];
  const sidebar = ax(
    "e20",
    "AXScrollArea",
    { frame: r(100, 152, 180, 548) },
    [
      ax(
        "e21",
        "AXOutline",
        { label: "kenar çubuğu", frame: r(100, 152, 180, 548) },
        [
          ax("e22", "AXRow", { frame: r(100, 152, 180, 20) }, [ax("e23", "AXStaticText", { value: "Favoriler", frame: r(110, 152, 100, 20) })]),
          ...sidebarItems.map((name, i) =>
            ax(`e${30 + i}`, "AXRow", { frame: r(100, 176 + i * 24, 180, 24), selected: name === "İndirilenler" }, [
              ax(`e${130 + i}`, "AXCell", { frame: r(100, 176 + i * 24, 180, 24) }, [
                ax(`e${230 + i}`, "AXImage", { frame: r(108, 178 + i * 24, 16, 16) }),
                ax(`e${330 + i}`, "AXStaticText", { value: name, frame: r(130, 178 + i * 24, 120, 20) }),
              ]),
            ]),
          ),
        ],
      ),
    ],
  );
  const toolbar = ax("e10", "AXToolbar", { frame: r(100, 100, 1000, 52) }, [
    ax("e11", "AXButton", { description: "Geri", frame: r(300, 112, 28, 28), enabled: false }),
    ax("e12", "AXButton", { description: "İleri", frame: r(330, 112, 28, 28), enabled: false }),
    ax("e13", "AXStaticText", { value: "İndirilenler", frame: r(370, 114, 120, 22) }),
    ax("e14", "AXMenuButton", { description: "Görünüm", frame: r(700, 112, 40, 28), actions: ["AXPress", "AXShowMenu"] }),
    ax("e15", "AXTextField", { subrole: "AXSearchField", placeholder: "Ara", frame: r(900, 112, 180, 28) }),
  ]);
  const rows: AXNode[] = [];
  for (let i = 0; i < fileCount; i++) {
    const y = 176 + i * 24;
    const name = i === 0 ? "Sigorta Poliçesi 2026.pdf" : i === 1 ? "Teklif_Formu.docx" : `Rapor ${i}.xlsx`;
    rows.push(
      ax(`e${1000 + i}`, "AXRow", { frame: r(290, y, 800, 24), selected: i === 1 }, [
        ax(`e${2000 + i}`, "AXCell", { frame: r(290, y, 400, 24) }, [
          ax(`e${3000 + i}`, "AXImage", { frame: r(296, y + 4, 16, 16) }),
          ax(`e${4000 + i}`, "AXTextField", { value: name, enabled: true, frame: r(316, y + 2, 360, 20) }),
        ]),
        ax(`e${5000 + i}`, "AXCell", { frame: r(700, y, 200, 24) }, [ax(`e${6000 + i}`, "AXStaticText", { value: "Dün 14:32", frame: r(700, y + 2, 200, 20) })]),
      ]),
    );
  }
  const files = ax("e60", "AXScrollArea", { frame: r(290, 152, 810, 548) }, [
    ax("e61", "AXOutline", { description: "dosyalar", frame: r(290, 152, 810, rows.length * 24 + 24) }, [
      ax("e62", "AXGroup", { frame: r(290, 152, 810, 24) }, [
        ax("e63", "AXButton", { label: "Ad", subrole: "AXSortButton", frame: r(290, 152, 400, 24) }),
        ax("e64", "AXButton", { label: "Değiştirilme Tarihi", subrole: "AXSortButton", frame: r(700, 152, 200, 24) }),
      ]),
      ...rows,
    ]),
  ]);
  return {
    snapshotId: "finder-1",
    app: finderApp,
    capturedAt: FIXTURE_NOW,
    truncated: false,
    root: ax("e1", "AXWindow", { label: "İndirilenler", frame: r(100, 100, 1000, 600) }, [toolbar, ax("e19", "AXSplitGroup", { frame: r(100, 152, 1000, 548) }, [sidebar, files])]),
  };
}

export const canvasApp: AppContext = { bundleId: "com.example.sketchpad", name: "Sketchpad", pid: 912, windowTitle: "Untitled" };

/** A drawing app: a few unlabelled tool buttons and an opaque canvas covering most of the window. */
export function canvasSnapshot(): AXSnapshot {
  return {
    snapshotId: "canvas-1",
    app: canvasApp,
    capturedAt: FIXTURE_NOW,
    truncated: false,
    root: ax("e1", "AXWindow", { label: "Untitled", frame: r(0, 25, 1440, 875) }, [
      ax("e2", "AXGroup", { frame: r(0, 25, 1440, 50) }, [
        ax("e3", "AXButton", { frame: r(10, 30, 40, 40) }),
        ax("e4", "AXButton", { frame: r(60, 30, 40, 40) }),
        ax("e5", "AXButton", { frame: r(110, 30, 40, 40) }),
      ]),
      ax("e6", "AXGroup", { frame: r(0, 75, 1440, 825) }),
    ]),
  };
}

type DomInit = Partial<Omit<DomNode, "ref" | "tag" | "children">>;

/** Build a DOM node. */
export function dom(ref: string, tag: string, init: DomInit = {}, children: DomNode[] = []): DomNode {
  return { ref, tag, rect: r(0, 0, 100, 20), ...init, children };
}

/**
 * Insurer web portal "new quote" form: navigation, a cookie dialog, labelled
 * inputs (incl. password and card number), a select, a checkbox, a submit
 * button, a hidden honeypot and an offscreen footer.
 */
export function insurerPortalSnapshot(): DomSnapshot {
  const form = dom("d20", "form", { name: "Get a quote", rect: r(100, 140, 600, 560) }, [
    dom("d21", "h2", { name: "Your details", rect: r(100, 140, 600, 32) }),
    dom("d22", "label", { name: "Policy number", rect: r(100, 180, 200, 20) }),
    dom("d23", "input", { inputType: "text", name: "Policy number", value: "", editable: true, focused: true, rect: r(100, 202, 300, 32) }),
    dom("d24", "label", { name: "Date of birth", rect: r(100, 242, 200, 20) }),
    dom("d25", "input", { inputType: "date", name: "Date of birth", value: "1985-04-12", editable: true, rect: r(100, 264, 300, 32) }),
    dom("d26", "label", { name: "Postcode", rect: r(100, 304, 200, 20) }),
    dom("d27", "input", { inputType: "text", name: "Postcode", value: "SW1A 1AA", editable: true, rect: r(100, 326, 300, 32) }),
    dom("d28", "select", { name: "Cover type", value: "Comprehensive", rect: r(100, 366, 300, 32) }),
    dom("d29", "input", { inputType: "password", name: "Password", redacted: true, editable: true, rect: r(100, 406, 300, 32) }),
    dom("d30", "input", { inputType: "text", name: "Card number", value: "4111 1111 1111 1111", editable: true, rect: r(100, 446, 300, 32) }),
    dom("d31", "input", { inputType: "checkbox", name: "I agree to the terms", checked: false, rect: r(100, 486, 20, 20) }),
    dom("d32", "input", { inputType: "text", name: "Leave blank", rect: r(0, 0, 0, 0) }),
    dom("d33", "div", { rect: r(100, 520, 600, 40) }, [
      dom("d34", "button", { role: "button", name: "Get quote", rect: r(100, 520, 120, 36) }),
      dom("d35", "button", { role: "button", name: "Cancel", disabled: true, rect: r(230, 520, 120, 36) }),
    ]),
  ]);
  return {
    snapshotId: "portal-1",
    browser: "chrome",
    tabId: 42,
    url: "https://portal.example-insurer.co.uk/quotes/new",
    title: "New quote · Example Insurer",
    viewport: { w: 1280, h: 800, scrollX: 0, scrollY: 0, devicePixelRatio: 2 },
    capturedAt: FIXTURE_NOW,
    truncated: false,
    root: dom("d1", "body", { rect: r(0, 0, 1280, 2400) }, [
      dom("d2", "nav", { name: "Main", rect: r(0, 0, 1280, 60) }, [
        dom("d3", "a", { name: "Home", href: "https://portal.example-insurer.co.uk/", rect: r(20, 20, 60, 20) }),
        dom("d4", "a", { name: "Claims", href: "/claims", rect: r(100, 20, 60, 20) }),
        dom("d5", "a", { name: "Help", href: "https://help.example.com/faq", rect: r(180, 20, 60, 20) }),
        dom("d6", "svg", { rect: r(1200, 20, 24, 24) }, [dom("d7", "path", { rect: r(1200, 20, 24, 24) })]),
      ]),
      dom("d10", "div", { role: "dialog", name: "Cookies", rect: r(800, 600, 400, 160) }, [
        dom("d11", "p", { name: "We use cookies to improve your experience.", rect: r(810, 610, 380, 40) }),
        dom("d12", "button", { name: "Accept all", rect: r(810, 700, 120, 36) }),
      ]),
      dom("d15", "main", { rect: r(0, 60, 1280, 1800) }, [form]),
      dom("d40", "footer", { rect: r(0, 2200, 1280, 200) }, [
        dom("d41", "a", { name: "Privacy policy", href: "/privacy", rect: r(20, 2220, 100, 20) }),
        dom("d42", "a", { name: "Accessibility", href: "/accessibility", rect: r(140, 2220, 100, 20) }),
      ]),
    ]),
  };
}

/**
 * Generate a large, realistic-looking AX tree with exactly `count` nodes:
 * nested groups, rows of labelled buttons, text fields and static text,
 * with roughly half the rows scrolled offscreen.
 */
export function largeSnapshot(count = 5000): AXSnapshot {
  let next = 2;
  const make = (role: string, init: AxInit = {}): AXNode => ax(`e${next++}`, role, init);
  const root = ax("e1", "AXWindow", { label: "Large", frame: r(0, 0, 1440, 900) });
  const scroll = make("AXScrollArea", { frame: r(0, 40, 1440, 860) });
  root.children.push(scroll);
  let created = 2;
  let row = 0;
  while (created < count) {
    const y = 40 + row * 30;
    const group = make("AXGroup", { frame: r(0, y, 1440, 30) });
    created++;
    scroll.children.push(group);
    const kinds = ["AXStaticText", "AXButton", "AXTextField", "AXCheckBox", "AXStaticText", "AXLink", "AXImage"];
    for (let k = 0; k < kinds.length && created < count; k++) {
      const role = kinds[k]!;
      const init: AxInit = { frame: r(k * 200, y, 180, 28) };
      if (role === "AXStaticText") init.value = `Row ${row} text ${k} – açıklama ${row % 17}`;
      else if (role === "AXTextField") {
        init.label = `Field ${row}`;
        init.value = `value ${row}`;
      } else if (role === "AXCheckBox") {
        init.label = `Option ${row}`;
        init.value = row % 2 === 0 ? "1" : "0";
      } else if (role !== "AXImage") init.label = `Action ${row}.${k}`;
      group.children.push(make(role, init));
      created++;
    }
    row++;
  }
  const focus = scroll.children[3]?.children[2];
  if (focus !== undefined) focus.focused = true;
  return { snapshotId: "large-1", app: { bundleId: "com.example.large", name: "Large", pid: 1 }, capturedAt: FIXTURE_NOW, truncated: false, nodeCount: count, root };
}

/** Count nodes in a tree. */
export function countNodes(node: AXNode): number {
  let c = 1;
  for (const ch of node.children) c += countNodes(ch);
  return c;
}
