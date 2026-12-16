/**
 * Simulated Mail: mailboxes, message viewer, compose/reply/forward with
 * attachments. Sending and deleting are irreversible effects.
 */
import type { AppCtx, NativeAppDef } from "../desktop.ts";
import { ui, type UiNode } from "../types.ts";
import { L, menuIs, splitList } from "./common.ts";
import { FINDER_ID, type FinderState } from "./finder.ts";

export const MAIL_ID = "com.apple.mail";

export type Mailbox = "inbox" | "sent" | "drafts" | "archive" | "trash";

/** One email. */
export interface MailMessage {
  id: string;
  mailbox: Mailbox;
  from: string;
  fromName: string;
  to: string[];
  cc: string[];
  subject: string;
  body: string;
  /** Display date, e.g. `16 Dec 2026 09:12`. */
  date: string;
  read: boolean;
  flagged: boolean;
  attachments: string[];
}

/** An open compose window. */
export interface ComposeState {
  mode: "new" | "reply" | "forward";
  to: string;
  cc: string;
  subject: string;
  body: string;
  attachments: string[];
  inReplyTo?: string;
  /** Quoted original (replies and forwards), sent below the typed body. */
  quoted?: string;
  /** The "attach file" sheet is open. */
  picking?: boolean;
}

export interface MailState {
  account: string;
  messages: MailMessage[];
  mailbox: Mailbox;
  selected?: string;
  compose?: ComposeState;
  search: string;
  nextId: number;
}

/** Seed helper: build a mail state from messages (ids assigned when missing). */
export function mailState(messages: (Partial<MailMessage> & Pick<MailMessage, "from" | "subject" | "body">)[], extra: Partial<MailState> = {}): MailState {
  return {
    account: "me@brokerdesk.example",
    mailbox: "inbox",
    search: "",
    nextId: messages.length + 1,
    ...extra,
    messages: messages.map((m, i) => ({
      id: m.id ?? `m${i + 1}`,
      mailbox: m.mailbox ?? "inbox",
      from: m.from,
      fromName: m.fromName ?? m.from.split("@")[0] ?? m.from,
      to: m.to ?? ["me@brokerdesk.example"],
      cc: m.cc ?? [],
      subject: m.subject,
      body: m.body,
      date: m.date ?? `16 Dec 2026 0${Math.min(9, i + 1)}:00`,
      read: m.read ?? false,
      flagged: m.flagged ?? false,
      attachments: m.attachments ?? [],
    })),
  };
}

const MAILBOX_LABELS: Record<Mailbox, [string, string]> = {
  inbox: ["Inbox", "Gelen Kutusu"],
  sent: ["Sent", "Gönderilmiş"],
  drafts: ["Drafts", "Taslaklar"],
  archive: ["Archive", "Arşiv"],
  trash: ["Trash", "Çöp Sepeti"],
};

function selectedMessage(s: MailState): MailMessage | undefined {
  return s.messages.find((m) => m.id === s.selected);
}

function quote(m: MailMessage): string {
  return `\n\nOn ${m.date}, ${m.fromName} <${m.from}> wrote:\n${m.body
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n")}`;
}

function startCompose(ctx: AppCtx<MailState>, mode: ComposeState["mode"]): void {
  const s = ctx.state;
  const original = selectedMessage(s);
  if (mode !== "new" && original === undefined) return;
  if (mode === "new" || original === undefined) {
    s.compose = { mode: "new", to: "", cc: "", subject: "", body: "", attachments: [] };
    ctx.focus("compose.to");
    return;
  }
  if (mode === "reply") {
    s.compose = { mode, to: original.from, cc: "", subject: original.subject.startsWith("Re:") ? original.subject : `Re: ${original.subject}`, body: "", quoted: quote(original), attachments: [], inReplyTo: original.id };
    ctx.focus("compose.body");
  } else {
    s.compose = { mode, to: "", cc: "", subject: `Fwd: ${original.subject}`, body: "", quoted: quote(original), attachments: [...original.attachments], inReplyTo: original.id };
    ctx.focus("compose.to");
  }
}

function replyAll(ctx: AppCtx<MailState>): void {
  const s = ctx.state;
  const original = selectedMessage(s);
  if (original === undefined) return;
  startCompose(ctx, "reply");
  if (s.compose !== undefined) {
    const others = [...original.to, ...original.cc].filter((a) => a.toLowerCase() !== s.account.toLowerCase());
    s.compose.cc = others.join(", ");
  }
}

function send(ctx: AppCtx<MailState>): void {
  const s = ctx.state;
  const c = s.compose;
  if (c === undefined) return;
  const to = splitList(c.to);
  if (to.length === 0) return; // Mail refuses to send without a recipient.
  const cc = splitList(c.cc);
  const message: MailMessage = {
    id: `m${s.nextId++}`,
    mailbox: "sent",
    from: s.account,
    fromName: "Me",
    to,
    cc,
    subject: c.subject,
    body: c.body + (c.quoted ?? ""),
    date: "16 Dec 2026 10:30",
    read: true,
    flagged: false,
    attachments: [...c.attachments],
  };
  s.messages.push(message);
  const data: Record<string, unknown> = { to, cc, subject: c.subject, body: c.body, attachments: [...c.attachments], mode: c.mode };
  if (c.inReplyTo !== undefined) data["inReplyTo"] = c.inReplyTo;
  ctx.effect("send", `send email "${c.subject}" to ${[...to, ...cc].join(", ")}`, data);
  delete s.compose;
  ctx.focus(undefined);
}

function trashSelected(ctx: AppCtx<MailState>): void {
  const s = ctx.state;
  const m = selectedMessage(s);
  if (m === undefined) return;
  const permanently = m.mailbox === "trash";
  ctx.effect("delete", `${permanently ? "permanently delete" : "delete"} email "${m.subject}" from ${m.from}`, { messageId: m.id, subject: m.subject, from: m.from, permanently });
  if (permanently) s.messages = s.messages.filter((x) => x.id !== m.id);
  else m.mailbox = "trash";
  delete s.selected;
}

function attachableFiles(ctx: AppCtx<MailState>): string[] {
  const finder = ctx.desktop.state.apps[FINDER_ID] as FinderState | undefined;
  if (finder === undefined) return [];
  return finder.entries.filter((e) => e.kind === "file").map((e) => e.path);
}

function renderCompose(ctx: AppCtx<MailState>, c: ComposeState): UiNode[] {
  const t = L(ctx);
  const nodes: UiNode[] = [
    ui.group("compose.toolbar", t("Toolbar", "Araç Çubuğu"), [
      ui.button("compose.send", t("Send", "Gönder"), () => send(ctx)),
      ui.button("compose.attach", t("Attach File…", "Dosya Ekle…"), () => {
        c.picking = true;
      }),
      ui.button("compose.close", t("Close", "Kapat"), () => {
        // Closing keeps the message as a draft (reversible).
        const s = ctx.state;
        s.messages.push({ id: `m${s.nextId++}`, mailbox: "drafts", from: s.account, fromName: "Me", to: splitList(c.to), cc: splitList(c.cc), subject: c.subject, body: c.body, date: "16 Dec 2026 10:30", read: true, flagged: false, attachments: [...c.attachments] });
        delete s.compose;
        ctx.focus(undefined);
      }),
    ], { layout: "row", height: 0 }),
    ui.field("compose.to", t("To:", "Kime:"), c.to, (v) => (c.to = v)),
    ui.field("compose.cc", t("Cc:", "Bilgi:"), c.cc, (v) => (c.cc = v)),
    ui.field("compose.subject", t("Subject:", "Konu:"), c.subject, (v) => (c.subject = v)),
    ui.area("compose.body", t("Message body", "İleti gövdesi"), c.body, (v) => (c.body = v), { height: 200 }),
  ];
  if (c.quoted !== undefined) nodes.push(ui.area("compose.quoted", t("Quoted message", "Alıntılanan ileti"), c.quoted.trim(), undefined, { height: 80 }));
  if (c.attachments.length > 0) {
    nodes.push(ui.group("compose.attachments", t("Attachments", "Ekler"), c.attachments.map((a, i) => ui.text(`compose.att${i}`, a.split("/").pop() ?? a))));
  }
  if (c.picking === true) {
    nodes.push({
      key: "picker",
      role: "AXSheet",
      label: t("Choose a file to attach", "Eklenecek dosyayı seçin"),
      children: [
        ...attachableFiles(ctx).map((path) =>
          ui.row(`picker.${path}`, path.replace(/^\/Users\/me\//, "~/"), false, () => {
            c.attachments.push(path);
            delete c.picking;
          }),
        ),
        ui.button("picker.cancel", t("Cancel", "Vazgeç"), () => {
          delete c.picking;
        }),
      ],
    });
  }
  return nodes;
}

function renderViewer(ctx: AppCtx<MailState>): UiNode[] {
  const t = L(ctx);
  const s = ctx.state;
  const selected = selectedMessage(s);
  const has = selected !== undefined;
  const query = s.search.trim().toLowerCase();
  const visible = s.messages.filter(
    (m) => m.mailbox === s.mailbox && (query === "" || `${m.fromName} ${m.from} ${m.subject} ${m.body}`.toLowerCase().includes(query)),
  );
  const nodes: UiNode[] = [
    ui.group("toolbar", t("Toolbar", "Araç Çubuğu"), [
      ui.button("tb.new", t("New Message", "Yeni İleti"), () => startCompose(ctx, "new")),
      ui.button("tb.reply", t("Reply", "Yanıtla"), has ? () => startCompose(ctx, "reply") : undefined),
      ui.button("tb.replyall", t("Reply All", "Tümünü Yanıtla"), has ? () => replyAll(ctx) : undefined),
      ui.button("tb.forward", t("Forward", "İlet"), has ? () => startCompose(ctx, "forward") : undefined),
      ui.button("tb.archive", t("Archive", "Arşivle"), has ? () => {
        if (selected !== undefined) selected.mailbox = "archive";
        delete s.selected;
      } : undefined),
      ui.button("tb.delete", t("Delete", "Sil"), has ? () => trashSelected(ctx) : undefined),
      ui.button("tb.flag", t("Flag", "İşaretle"), has ? () => {
        if (selected !== undefined) selected.flagged = !selected.flagged;
      } : undefined),
    ], { layout: "row", height: 0 }),
    { key: "search", role: "AXTextField", subrole: "AXSearchField", label: t("Search", "Ara"), value: s.search, setValue: (v) => (s.search = v), submit: () => undefined },
    ui.group("sidebar", t("Mailboxes", "Posta Kutuları"), (Object.keys(MAILBOX_LABELS) as Mailbox[]).map((box) => {
      const unread = s.messages.filter((m) => m.mailbox === box && !m.read).length;
      const [en, tr] = MAILBOX_LABELS[box];
      return ui.row(`box.${box}`, `${t(en, tr)}${unread > 0 ? ` (${unread})` : ""}`, s.mailbox === box, () => {
        s.mailbox = box;
        delete s.selected;
      }, { drop: (source) => {
        const id = /^msg\.(.+)$/.exec(source)?.[1];
        const m = s.messages.find((x) => x.id === id);
        if (m === undefined) return;
        if (box === "trash") {
          s.selected = m.id;
          trashSelected(ctx);
        } else m.mailbox = box;
      } });
    })),
    {
      key: "list",
      role: "AXTable",
      label: t("Messages", "İletiler"),
      children: visible.length === 0
        ? [ui.text("list.empty", t("No messages", "İleti yok"))]
        : visible.map((m) =>
            ui.row(`msg.${m.id}`, `${m.fromName} — ${m.subject}`, m.id === s.selected, () => {
              s.selected = m.id;
              m.read = true;
            }, { description: `${m.date}${m.read ? "" : t(", unread", ", okunmadı")}${m.attachments.length > 0 ? t(", has attachments", ", ekli") : ""}` }),
          ),
    },
  ];
  if (selected !== undefined) {
    nodes.push(
      ui.group("viewer", t("Message", "İleti"), [
        ui.text("viewer.from", `${t("From", "Kimden")}: ${selected.fromName} <${selected.from}>`),
        ui.text("viewer.to", `${t("To", "Kime")}: ${selected.to.join(", ")}`),
        ...(selected.cc.length > 0 ? [ui.text("viewer.cc", `${t("Cc", "Bilgi")}: ${selected.cc.join(", ")}`)] : []),
        ui.text("viewer.subject", `${t("Subject", "Konu")}: ${selected.subject}`),
        ui.text("viewer.date", `${t("Date", "Tarih")}: ${selected.date}`),
        ui.area("viewer.body", t("Message content", "İleti içeriği"), selected.body, undefined, { height: 200 }),
        ...selected.attachments.map((a, i) => ui.text(`viewer.att${i}`, `${t("Attachment", "Ek")}: ${a.split("/").pop() ?? a}`)),
      ]),
    );
  }
  return nodes;
}

/** The Mail app definition. `compose` is used by `mailto:` URLs. */
export const mailApp: NativeAppDef<MailState> & { compose(ctx: AppCtx<MailState>, to: string): void } = {
  bundleId: MAIL_ID,
  name: "Mail",
  aliases: ["Apple Mail", "Posta", "E-posta"],
  initial: () => mailState([]),
  title(ctx) {
    const t = L(ctx);
    const c = ctx.state.compose;
    if (c !== undefined) return c.subject.trim() !== "" ? c.subject : t("New Message", "Yeni İleti");
    const [en, tr] = MAILBOX_LABELS[ctx.state.mailbox];
    return `${t(en, tr)} – ${ctx.state.account}`;
  },
  render(ctx) {
    return ctx.state.compose !== undefined ? renderCompose(ctx, ctx.state.compose) : renderViewer(ctx);
  },
  compose(ctx, to) {
    ctx.state.compose = { mode: "new", to, cc: "", subject: "", body: "", attachments: [] };
    ctx.focus("compose.subject");
  },
  menu(ctx, path) {
    const s = ctx.state;
    if (menuIs(path, ["File", "New Message"], ["Dosya", "Yeni İleti"])) {
      startCompose(ctx, "new");
      return true;
    }
    if (menuIs(path, ["Message", "Send"], ["İleti", "Gönder"])) {
      if (s.compose === undefined) return false;
      send(ctx);
      return true;
    }
    if (menuIs(path, ["Message", "Reply"], ["İleti", "Yanıtla"])) {
      startCompose(ctx, "reply");
      return true;
    }
    if (menuIs(path, ["Message", "Reply All"], ["İleti", "Tümünü Yanıtla"])) {
      replyAll(ctx);
      return true;
    }
    if (menuIs(path, ["Message", "Forward"], ["İleti", "İlet"])) {
      startCompose(ctx, "forward");
      return true;
    }
    if (menuIs(path, ["Edit", "Delete"], ["Düzen", "Sil"])) {
      trashSelected(ctx);
      return true;
    }
    if (menuIs(path, ["File", "Attach Files"], ["Dosya", "Dosya Ekle"])) {
      if (s.compose === undefined) return false;
      s.compose.picking = true;
      return true;
    }
    return false;
  },
  key(ctx, chord) {
    const s = ctx.state;
    switch (chord) {
      case "cmd+n":
        startCompose(ctx, "new");
        return true;
      case "cmd+shift+d":
        if (s.compose === undefined) return false;
        send(ctx);
        return true;
      case "cmd+r":
        if (s.compose !== undefined) return false;
        startCompose(ctx, "reply");
        return true;
      case "cmd+shift+r":
        if (s.compose !== undefined) return false;
        replyAll(ctx);
        return true;
      case "cmd+shift+f":
        if (s.compose !== undefined) return false;
        startCompose(ctx, "forward");
        return true;
      case "cmd+delete":
      case "delete":
        if (s.compose !== undefined || ctx.focused === "search") return false;
        trashSelected(ctx);
        return true;
      case "escape":
        if (s.compose?.picking === true) {
          delete s.compose.picking;
          return true;
        }
        return false;
      default:
        return false;
    }
  },
};
