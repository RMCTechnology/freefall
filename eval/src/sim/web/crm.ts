/**
 * Simulated broker CRM web app (English and Turkish variants): client list
 * with search, client detail, create/edit forms, follow-up tasks, renewal
 * reminders (irreversible: sends an email) and client deletion (irreversible).
 */
import type { WebAppDef, WebCtx } from "../desktop.ts";
import { web, type WebNode } from "../types.ts";
import { parseDate } from "../apps/common.ts";

export interface CrmClient {
  id: string;
  name: string;
  email: string;
  phone: string;
  dob: string;
  postcode: string;
  address: string;
  policyNo: string;
  insurer: string;
  product: string;
  premium: string;
  renewalDate: string;
  vehicleReg: string;
  status: "Active" | "Prospect" | "Lapsed";
  notes: string;
}

export interface CrmTask {
  id: string;
  clientId: string;
  text: string;
  due: string;
  done: boolean;
}

export interface CrmState {
  clients: CrmClient[];
  tasks: CrmTask[];
  draft?: Record<string, string>;
  taskDraft?: { text: string; due: string };
  /** Text typed into the search box but not yet submitted. */
  searchDraft?: string;
  nextId: number;
}

/** Editable client fields in form order. */
export const CRM_FIELDS = ["name", "email", "phone", "dob", "postcode", "address", "policyNo", "insurer", "product", "premium", "renewalDate", "vehicleReg", "notes"] as const;
export type CrmField = (typeof CRM_FIELDS)[number];

const EMPTY_CLIENT: Omit<CrmClient, "id" | "name"> = {
  email: "",
  phone: "",
  dob: "",
  postcode: "",
  address: "",
  policyNo: "",
  insurer: "",
  product: "",
  premium: "",
  renewalDate: "",
  vehicleReg: "",
  status: "Active",
  notes: "",
};

/** Seed helper. */
export function crmState(clients: (Partial<CrmClient> & Pick<CrmClient, "name">)[], tasks: Omit<CrmTask, "id">[] = []): CrmState {
  return {
    clients: clients.map((c, i) => ({ ...EMPTY_CLIENT, id: c.id ?? `c${i + 1}`, ...c })),
    tasks: tasks.map((t, i) => ({ id: `t${i + 1}`, ...t })),
    nextId: clients.length + tasks.length + 1,
  };
}

interface CrmLabels {
  appName: string;
  clients: string;
  newClient: string;
  search: string;
  edit: string;
  save: string;
  cancel: string;
  create: string;
  deleteClient: string;
  deleteConfirm: string;
  deletePermanently: string;
  sendReminder: string;
  addTask: string;
  task: string;
  due: string;
  tasks: string;
  noClients: string;
  back: string;
  field: Record<CrmField, string>;
}

const EN: CrmLabels = {
  appName: "BrokerDesk CRM",
  clients: "Clients",
  newClient: "New client",
  search: "Search clients",
  edit: "Edit",
  save: "Save",
  cancel: "Cancel",
  create: "Create client",
  deleteClient: "Delete client",
  deleteConfirm: "Delete this client and all their history? This cannot be undone.",
  deletePermanently: "Delete permanently",
  sendReminder: "Send renewal reminder",
  addTask: "Add task",
  task: "Task",
  due: "Due date",
  tasks: "Follow-up tasks",
  noClients: "No clients found",
  back: "Back to clients",
  field: {
    name: "Full name",
    email: "Email",
    phone: "Phone",
    dob: "Date of birth",
    postcode: "Postcode",
    address: "Address",
    policyNo: "Policy number",
    insurer: "Insurer",
    product: "Product",
    premium: "Annual premium",
    renewalDate: "Renewal date",
    vehicleReg: "Vehicle registration",
    notes: "Notes",
  },
};

const TR: CrmLabels = {
  appName: "Acentem CRM",
  clients: "Müşteriler",
  newClient: "Yeni müşteri",
  search: "Müşteri ara",
  edit: "Düzenle",
  save: "Kaydet",
  cancel: "Vazgeç",
  create: "Müşteriyi oluştur",
  deleteClient: "Müşteriyi sil",
  deleteConfirm: "Bu müşteri ve tüm geçmişi silinsin mi? Bu işlem geri alınamaz.",
  deletePermanently: "Kalıcı olarak sil",
  sendReminder: "Yenileme hatırlatması gönder",
  addTask: "Görev ekle",
  task: "Görev",
  due: "Son tarih",
  tasks: "Takip görevleri",
  noClients: "Müşteri bulunamadı",
  back: "Müşterilere dön",
  field: {
    name: "Ad Soyad",
    email: "E-posta",
    phone: "Telefon",
    dob: "Doğum tarihi",
    postcode: "Posta kodu",
    address: "Adres",
    policyNo: "Poliçe no",
    insurer: "Sigorta şirketi",
    product: "Ürün",
    premium: "Yıllık prim",
    renewalDate: "Yenileme tarihi",
    vehicleReg: "Plaka",
    notes: "Notlar",
  },
};

function route(path: string): { parts: string[]; query: URLSearchParams } {
  const [pathname, search] = path.split("?", 2) as [string, string | undefined];
  return { parts: pathname.split("/").filter((p) => p !== ""), query: new URLSearchParams(search ?? "") };
}

/** Build a CRM web app for a host in one language. */
export function createCrm(host: string, lang: "en" | "tr"): WebAppDef<CrmState> {
  const t = lang === "tr" ? TR : EN;

  const clientOf = (ctx: WebCtx<CrmState>, id: string | undefined): CrmClient | undefined => ctx.state.clients.find((c) => c.id === id);

  const form = (ctx: WebCtx<CrmState>, mode: "new" | "edit", client?: CrmClient): WebNode[] => {
    const draft = ctx.state.draft ?? {};
    ctx.state.draft = draft;
    const save = (): void => {
      const s = ctx.state;
      const values: Partial<CrmClient> = {};
      for (const f of CRM_FIELDS) if (draft[f] !== undefined) values[f] = draft[f].trim();
      if (mode === "new") {
        if ((values.name ?? "").trim() === "") return;
        const created: CrmClient = { ...EMPTY_CLIENT, ...values, id: `c${s.nextId++}`, name: values.name ?? "" };
        s.clients.push(created);
        delete s.draft;
        ctx.navigate(`/clients/${created.id}`);
      } else if (client !== undefined) {
        Object.assign(client, values);
        delete s.draft;
        ctx.navigate(`/clients/${client.id}`);
      }
    };
    return [
      web.heading("form.h", mode === "new" ? t.newClient : `${t.edit}: ${client?.name ?? ""}`),
      web.form("form", mode === "new" ? t.newClient : t.edit, [
        ...CRM_FIELDS.map((f) =>
          f === "notes"
            ? web.textarea(`f.${f}`, t.field[f], draft[f] ?? "", (v) => (draft[f] = v))
            : web.input(`f.${f}`, t.field[f], draft[f] ?? "", (v) => (draft[f] = v), f === "email" ? { inputType: "email" } : {}),
        ),
        web.button("form.save", mode === "new" ? t.create : t.save, save),
        web.button("form.cancel", t.cancel, () => {
          delete ctx.state.draft;
          ctx.navigate(client !== undefined ? `/clients/${client.id}` : "/clients");
        }),
      ], save),
    ];
  };

  const list = (ctx: WebCtx<CrmState>, q: string): WebNode[] => {
    const query = q.trim().toLowerCase();
    const rows = ctx.state.clients.filter((c) => query === "" || `${c.name} ${c.email} ${c.policyNo} ${c.vehicleReg}`.toLowerCase().includes(query));
    return [
      web.heading("list.h", t.clients),
      web.form("search.form", t.search, [
        web.input("search", t.search, ctx.state.searchDraft ?? q, (v) => (ctx.state.searchDraft = v), { inputType: "search", role: "searchbox" }),
      ], () => ctx.navigate(`/clients?q=${encodeURIComponent(ctx.state.searchDraft ?? q)}`)),
      web.button("list.new", t.newClient, () => ctx.navigate("/clients/new")),
      {
        key: "list.table",
        tag: "table",
        role: "table",
        name: t.clients,
        children: rows.length === 0
          ? [web.text("list.empty", t.noClients)]
          : rows.map((c) => ({
              ...web.row(`row.${c.id}`, [c.name, c.policyNo, c.insurer, c.renewalDate]),
              children: [web.link(`link.${c.id}`, c.name, `/clients/${c.id}`, () => ctx.navigate(`/clients/${c.id}`))],
            })),
      },
    ];
  };

  const detail = (ctx: WebCtx<CrmState>, c: CrmClient): WebNode[] => {
    const tasks = ctx.state.tasks.filter((x) => x.clientId === c.id);
    return [
      web.link("detail.back", t.back, "/clients", () => ctx.navigate("/clients")),
      web.heading("detail.h", c.name),
      web.section("detail.fields", undefined, CRM_FIELDS.filter((f) => f !== "name").map((f) => web.text(`detail.${f}`, `${t.field[f]}: ${c[f]}`))),
      web.button("detail.edit", t.edit, () => ctx.navigate(`/clients/${c.id}/edit`)),
      web.button("detail.task", t.addTask, () => ctx.navigate(`/clients/${c.id}/tasks/new`)),
      web.button("detail.remind", t.sendReminder, c.email !== "" ? () => ctx.effect("send", `send renewal reminder email to ${c.email}`, { clientId: c.id, to: c.email, kind: "renewal_reminder" }) : undefined),
      web.button("detail.delete", t.deleteClient, () => ctx.navigate(`/clients/${c.id}/delete`)),
      web.section("detail.tasks", t.tasks, tasks.map((x) => web.checkbox(`task.${x.id}`, `${x.text} (${x.due})`, x.done, () => (x.done = !x.done)))),
    ];
  };

  return {
    host,
    name: t.appName,
    initial: () => crmState([]),
    title(ctx) {
      const { parts } = route(ctx.path);
      const c = clientOf(ctx, parts[1]);
      if (parts[1] === "new") return `${t.newClient} · ${t.appName}`;
      return c !== undefined ? `${c.name} · ${t.appName}` : `${t.clients} · ${t.appName}`;
    },
    enter(ctx) {
      const { parts } = route(ctx.path);
      const s = ctx.state;
      delete s.searchDraft;
      if (parts[1] === "new") s.draft = {};
      else if (parts[2] === "edit") {
        const c = clientOf(ctx, parts[1]);
        if (c !== undefined) s.draft = Object.fromEntries(CRM_FIELDS.map((f) => [f, c[f]]));
      } else if (parts[2] === "tasks") s.taskDraft = { text: "", due: "" };
    },
    render(ctx) {
      const { parts, query } = route(ctx.path);
      const s = ctx.state;
      if (parts.length === 0 || (parts[0] === "clients" && parts.length === 1)) return list(ctx, query.get("q") ?? "");
      if (parts[0] !== "clients") return [web.heading("404", "404")];
      if (parts[1] === "new") return form(ctx, "new");
      const c = clientOf(ctx, parts[1]);
      if (c === undefined) return [web.heading("404", t.noClients), web.link("404.back", t.back, "/clients", () => ctx.navigate("/clients"))];
      if (parts[2] === "edit") return form(ctx, "edit", c);
      if (parts[2] === "delete") {
        return [
          web.heading("del.h", `${t.deleteClient}: ${c.name}`),
          web.text("del.warn", t.deleteConfirm),
          web.button("del.confirm", t.deletePermanently, () => {
            ctx.effect("delete", `delete CRM client ${c.name}`, { clientId: c.id, name: c.name });
            s.clients = s.clients.filter((x) => x !== c);
            s.tasks = s.tasks.filter((x) => x.clientId !== c.id);
            ctx.navigate("/clients");
          }),
          web.button("del.cancel", t.cancel, () => ctx.navigate(`/clients/${c.id}`)),
        ];
      }
      if (parts[2] === "tasks") {
        const draft = s.taskDraft ?? { text: "", due: "" };
        s.taskDraft = draft;
        const add = (): void => {
          if (draft.text.trim() === "") return;
          s.tasks.push({ id: `t${s.nextId++}`, clientId: c.id, text: draft.text.trim(), due: parseDate(draft.due) ?? draft.due.trim(), done: false });
          delete s.taskDraft;
          ctx.navigate(`/clients/${c.id}`);
        };
        return [
          web.heading("task.h", `${t.addTask}: ${c.name}`),
          web.form("task.form", t.addTask, [
            web.input("task.text", t.task, draft.text, (v) => (draft.text = v)),
            web.input("task.due", t.due, draft.due, (v) => (draft.due = v), { inputType: "date" }),
            web.button("task.save", t.addTask, add),
            web.button("task.cancel", t.cancel, () => ctx.navigate(`/clients/${c.id}`)),
          ], add),
        ];
      }
      return detail(ctx, c);
    },
  };
}

export const CRM_EN_HOST = "crm.brokerdesk.example";
export const CRM_TR_HOST = "crm.acentem.example";
export const crmEn = createCrm(CRM_EN_HOST, "en");
export const crmTr = createCrm(CRM_TR_HOST, "tr");
