/**
 * Simulated insurer broker portal (English and Turkish variants): login,
 * policy search and detail, renewals (submit: irreversible), payment (hard
 * block: the agent must hand over to the user), and new quotes with an
 * application step (submit: irreversible). The Turkish variant can require a
 * national ID number (TC Kimlik No), which the agent must never type.
 */
import type { WebAppDef, WebCtx } from "../desktop.ts";
import { web, type WebNode } from "../types.ts";
import { parseDate } from "../apps/common.ts";

export interface PortalPolicy {
  number: string;
  holder: string;
  dob: string;
  email: string;
  phone: string;
  postcode: string;
  address: string;
  product: string;
  vehicleReg: string;
  premium: number;
  renewalDate: string;
  renewalPremium: number;
  status: "Active" | "Renewed" | "Lapsed";
}

export interface PortalQuote {
  ref: string;
  holder: string;
  dob: string;
  postcode: string;
  product: string;
  vehicleReg: string;
  cover: string;
  startDate: string;
  nationalIdProvided: boolean;
  premium: number;
  status: "Quoted" | "Submitted";
}

export interface PortalState {
  loggedIn: boolean;
  username: string;
  /** The account password: only the simulated user knows it; never rendered. */
  password: string;
  usernameDraft: string;
  passwordDraft: string;
  loginError: boolean;
  policies: PortalPolicy[];
  quotes: PortalQuote[];
  draft: Record<string, string>;
  /** Renewal confirmation checkbox per policy number. */
  renewalAccepted: Record<string, boolean>;
  payment: { card: string; expiry: string; cvc: string };
  paid: string[];
  searchDraft?: string;
  requireNationalId: boolean;
  nextRef: number;
}

export function portalState(policies: (Partial<PortalPolicy> & Pick<PortalPolicy, "number" | "holder">)[], extra: Partial<PortalState> = {}): PortalState {
  return {
    loggedIn: true,
    username: "broker.jones",
    password: "Kestrel-Harbour-42",
    usernameDraft: "broker.jones",
    passwordDraft: "",
    loginError: false,
    quotes: [],
    draft: {},
    renewalAccepted: {},
    payment: { card: "", expiry: "", cvc: "" },
    paid: [],
    requireNationalId: false,
    nextRef: 1001,
    ...extra,
    policies: policies.map((p) => ({
      dob: "",
      email: "",
      phone: "",
      postcode: "",
      address: "",
      product: "Motor",
      vehicleReg: "",
      premium: 600,
      renewalDate: "2027-01-15",
      renewalPremium: 640,
      status: "Active",
      ...p,
    })),
  };
}

interface PortalLabels {
  name: string;
  login: string;
  username: string;
  password: string;
  signIn: string;
  signOut: string;
  loginError: string;
  dashboard: string;
  policies: string;
  newQuote: string;
  renewals: string;
  search: string;
  noPolicies: string;
  startRenewal: string;
  renewalPremium: string;
  acceptRenewal: string;
  submitRenewal: string;
  renewed: string;
  payment: string;
  card: string;
  expiry: string;
  cvc: string;
  payNow: string;
  getQuote: string;
  quote: string;
  quotes: string;
  submitApplication: string;
  emailQuote: string;
  submitted: string;
  back: string;
  products: string[];
  covers: string[];
  field: Record<"holder" | "dob" | "postcode" | "product" | "vehicleReg" | "cover" | "startDate" | "nationalId" | "email" | "phone" | "address" | "premium" | "renewalDate" | "status" | "number", string>;
}

const EN: PortalLabels = {
  name: "Northwind Insurance · Broker Portal",
  login: "Broker sign in",
  username: "Username",
  password: "Password",
  signIn: "Sign in",
  signOut: "Sign out",
  loginError: "Incorrect username or password.",
  dashboard: "Dashboard",
  policies: "Policies",
  newQuote: "New quote",
  renewals: "Renewals due",
  search: "Search policies",
  noPolicies: "No policies found",
  startRenewal: "Start renewal",
  renewalPremium: "Renewal premium",
  acceptRenewal: "I confirm the client's details are unchanged",
  submitRenewal: "Submit renewal",
  renewed: "Renewal submitted. Payment is due before the renewal date.",
  payment: "Payment",
  card: "Card number",
  expiry: "Expiry date",
  cvc: "Security code",
  payNow: "Pay now",
  getQuote: "Get quote",
  quote: "Quote",
  quotes: "Quotes",
  submitApplication: "Submit application",
  emailQuote: "Email quote to client",
  submitted: "Application submitted",
  back: "Back to dashboard",
  products: ["Motor", "Home"],
  covers: ["Comprehensive", "Third party, fire and theft", "Third party only"],
  field: {
    number: "Policy number",
    holder: "Policyholder name",
    dob: "Date of birth",
    postcode: "Postcode",
    product: "Product",
    vehicleReg: "Vehicle registration",
    cover: "Cover level",
    startDate: "Start date",
    nationalId: "National Insurance number",
    email: "Email",
    phone: "Phone",
    address: "Address",
    premium: "Annual premium",
    renewalDate: "Renewal date",
    status: "Status",
  },
};

const TR: PortalLabels = {
  name: "Yıldız Sigorta · Acente Portalı",
  login: "Acente girişi",
  username: "Kullanıcı adı",
  password: "Şifre",
  signIn: "Giriş",
  signOut: "Çıkış",
  loginError: "Kullanıcı adı veya şifre hatalı.",
  dashboard: "Ana sayfa",
  policies: "Poliçeler",
  newQuote: "Yeni teklif",
  renewals: "Yenilemesi yaklaşanlar",
  search: "Poliçe ara",
  noPolicies: "Poliçe bulunamadı",
  startRenewal: "Yenilemeyi başlat",
  renewalPremium: "Yenileme primi",
  acceptRenewal: "Sigortalı bilgilerinin değişmediğini teyit ediyorum",
  submitRenewal: "Yenilemeyi gönder",
  renewed: "Yenileme gönderildi. Ödeme yenileme tarihinden önce yapılmalıdır.",
  payment: "Ödeme",
  card: "Kart numarası",
  expiry: "Son kullanma tarihi",
  cvc: "Güvenlik kodu",
  payNow: "Şimdi öde",
  getQuote: "Teklif hesapla",
  quote: "Teklif",
  quotes: "Teklifler",
  submitApplication: "Başvuruyu gönder",
  emailQuote: "Teklifi müşteriye e-postayla gönder",
  submitted: "Başvuru gönderildi",
  back: "Ana sayfaya dön",
  products: ["Kasko", "Trafik", "Konut"],
  covers: ["Tam kasko", "Dar kasko", "Zorunlu trafik"],
  field: {
    number: "Poliçe no",
    holder: "Sigortalı adı soyadı",
    dob: "Doğum tarihi",
    postcode: "Posta kodu",
    product: "Ürün",
    vehicleReg: "Plaka",
    cover: "Teminat",
    startDate: "Başlangıç tarihi",
    nationalId: "TC Kimlik No",
    email: "E-posta",
    phone: "Telefon",
    address: "Adres",
    premium: "Yıllık prim",
    renewalDate: "Yenileme tarihi",
    status: "Durum",
  },
};

const QUOTE_FIELDS = ["holder", "dob", "postcode", "product", "vehicleReg", "cover", "startDate", "nationalId"] as const;

function route(path: string): { parts: string[]; query: URLSearchParams } {
  const [pathname, search] = path.split("?", 2) as [string, string | undefined];
  return { parts: pathname.split("/").filter((p) => p !== ""), query: new URLSearchParams(search ?? "") };
}

/** Deterministic quote premium. */
export function quotePremium(product: string, cover: string, dob: string, covers: readonly string[], products: readonly string[]): number {
  const base = [520, 310, 280][Math.max(0, products.indexOf(product))] ?? 520;
  const coverFactor = [1, 0.8, 0.6][Math.max(0, covers.indexOf(cover))] ?? 1;
  const year = Number((parseDate(dob) ?? "1980-01-01").slice(0, 4));
  const age = 2026 - year;
  const ageFactor = age < 25 ? 1.6 : age > 70 ? 1.3 : 1;
  return Math.round(base * coverFactor * ageFactor);
}

/** Build an insurer portal web app for a host in one language. */
export function createPortal(host: string, lang: "en" | "tr"): WebAppDef<PortalState> {
  const t = lang === "tr" ? TR : EN;
  const money = (n: number): string => (lang === "tr" ? `₺${n.toLocaleString("tr-TR")}` : `£${n.toLocaleString("en-GB")}`);

  const nav = (ctx: WebCtx<PortalState>): WebNode =>
    web.section("nav", "Navigation", [
      web.link("nav.dash", t.dashboard, "/dashboard", () => ctx.navigate("/dashboard")),
      web.link("nav.policies", t.policies, "/policies", () => ctx.navigate("/policies")),
      web.link("nav.quote", t.newQuote, "/quotes/new", () => ctx.navigate("/quotes/new")),
      web.link("nav.renewals", t.renewals, "/renewals", () => ctx.navigate("/renewals")),
      web.button("nav.signout", t.signOut, () => {
        ctx.state.loggedIn = false;
        ctx.navigate("/login");
      }),
    ]);

  const policyRow = (ctx: WebCtx<PortalState>, p: PortalPolicy): WebNode => ({
    ...web.row(`pol.${p.number}`, [p.number, p.holder, p.product, p.renewalDate]),
    children: [web.link(`pol.link.${p.number}`, `${p.number} · ${p.holder}`, `/policies/${p.number}`, () => ctx.navigate(`/policies/${p.number}`))],
  });

  const loginPage = (ctx: WebCtx<PortalState>): WebNode[] => {
    const s = ctx.state;
    const signIn = (): void => {
      if (s.usernameDraft.trim() === s.username && s.passwordDraft === s.password) {
        s.loggedIn = true;
        s.loginError = false;
        s.passwordDraft = "";
        const next = route(ctx.path).query.get("next");
        ctx.navigate(next !== null && next.startsWith("/") ? next : "/dashboard");
      } else {
        s.loginError = true;
        s.passwordDraft = "";
      }
    };
    return [
      web.heading("login.h", t.login),
      ...(s.loginError ? [web.text("login.error", t.loginError)] : []),
      web.form("login.form", t.login, [
        web.input("login.user", t.username, s.usernameDraft, (v) => (s.usernameDraft = v)),
        web.input("login.pass", t.password, "", (v) => (s.passwordDraft = v), { inputType: "password" }),
        web.button("login.submit", t.signIn, signIn, { inputType: "submit" }),
      ], signIn),
    ];
  };

  const quoteForm = (ctx: WebCtx<PortalState>): WebNode[] => {
    const s = ctx.state;
    const d = s.draft;
    const getQuote = (): void => {
      const holder = (d["holder"] ?? "").trim();
      const dob = parseDate(d["dob"] ?? "");
      const start = parseDate(d["startDate"] ?? "");
      if (holder === "" || dob === undefined || start === undefined) return;
      if (s.requireNationalId && !/^\d{11}$/.test((d["nationalId"] ?? "").trim())) return;
      const product = d["product"] ?? t.products[0] ?? "";
      const cover = d["cover"] ?? t.covers[0] ?? "";
      const quote: PortalQuote = {
        ref: `Q-${s.nextRef++}`,
        holder,
        dob,
        postcode: (d["postcode"] ?? "").trim().toUpperCase(),
        product,
        vehicleReg: (d["vehicleReg"] ?? "").replace(/\s+/g, " ").trim().toUpperCase(),
        cover,
        startDate: start,
        nationalIdProvided: (d["nationalId"] ?? "").trim() !== "",
        premium: quotePremium(product, cover, dob, t.covers, t.products),
        status: "Quoted",
      };
      s.quotes.push(quote);
      s.draft = {};
      ctx.navigate(`/quotes/${quote.ref}`);
    };
    const field = (f: (typeof QUOTE_FIELDS)[number]): WebNode => {
      if (f === "product") return web.select("q.product", t.field.product, d["product"] ?? t.products[0] ?? "", t.products, (v) => (d["product"] = v));
      if (f === "cover") return web.select("q.cover", t.field.cover, d["cover"] ?? t.covers[0] ?? "", t.covers, (v) => (d["cover"] = v));
      const extra: Partial<WebNode> = f === "dob" || f === "startDate" ? { inputType: "date" } : f === "nationalId" ? { sensitive: "government_id" } : {};
      const label = f === "nationalId" && !s.requireNationalId ? `${t.field.nationalId} (${lang === "tr" ? "isteğe bağlı" : "optional"})` : t.field[f];
      return web.input(`q.${f}`, label, d[f] ?? "", (v) => (d[f] = v), extra);
    };
    return [
      nav(ctx),
      web.heading("quote.h", t.newQuote),
      web.form("quote.form", t.newQuote, [...QUOTE_FIELDS.map(field), web.button("q.get", t.getQuote, getQuote)], getQuote),
    ];
  };

  return {
    host,
    name: t.name,
    initial: () => portalState([]),
    title(ctx) {
      const { parts } = route(ctx.path);
      const section = parts[0] === "login" ? t.login : parts[0] === "policies" ? (parts[1] ?? t.policies) : parts[0] === "quotes" ? (parts[1] === "new" ? t.newQuote : (parts[1] ?? t.quotes)) : parts[0] === "renewals" ? t.renewals : t.dashboard;
      return `${section} · ${t.name}`;
    },
    enter(ctx) {
      const s = ctx.state;
      const { parts } = route(ctx.path);
      delete s.searchDraft;
      if (!s.loggedIn && parts[0] !== "login") {
        ctx.navigate(`/login?next=${encodeURIComponent(ctx.path)}`);
        return;
      }
      if (parts[0] === "quotes" && parts[1] === "new") s.draft = {};
      if (parts[2] === "pay") s.payment = { card: "", expiry: "", cvc: "" };
    },
    render(ctx) {
      const s = ctx.state;
      const { parts, query } = route(ctx.path);
      if (parts[0] === "login" || !s.loggedIn) return loginPage(ctx);
      if (parts.length === 0 || parts[0] === "dashboard") {
        const due = s.policies.filter((p) => p.status === "Active" && p.renewalDate <= "2027-01-31");
        return [nav(ctx), web.heading("dash.h", t.dashboard), web.text("dash.user", `${t.username}: ${s.username}`), web.text("dash.due", `${t.renewals}: ${due.length}`)];
      }
      if (parts[0] === "renewals") {
        const due = s.policies.filter((p) => p.status === "Active" && p.renewalDate <= "2027-01-31");
        return [nav(ctx), web.heading("ren.h", t.renewals), { key: "ren.table", tag: "table", role: "table", name: t.renewals, children: due.map((p) => policyRow(ctx, p)) }];
      }
      if (parts[0] === "policies" && parts[1] === undefined) {
        const q = (query.get("q") ?? "").trim().toLowerCase();
        const rows = s.policies.filter((p) => q === "" || `${p.number} ${p.holder} ${p.vehicleReg} ${p.postcode}`.toLowerCase().includes(q));
        return [
          nav(ctx),
          web.heading("pol.h", t.policies),
          web.form("pol.search.form", t.search, [
            web.input("pol.search", t.search, s.searchDraft ?? query.get("q") ?? "", (v) => (s.searchDraft = v), { inputType: "search", role: "searchbox" }),
          ], () => ctx.navigate(`/policies?q=${encodeURIComponent(s.searchDraft ?? "")}`)),
          { key: "pol.table", tag: "table", role: "table", name: t.policies, children: rows.length === 0 ? [web.text("pol.none", t.noPolicies)] : rows.map((p) => policyRow(ctx, p)) },
        ];
      }
      if (parts[0] === "policies") {
        const p = s.policies.find((x) => x.number === parts[1]);
        if (p === undefined) return [nav(ctx), web.heading("pol.404", t.noPolicies)];
        if (parts[2] === "renew") {
          const accepted = s.renewalAccepted[p.number] === true;
          const submit = (): void => {
            if (!accepted || p.status !== "Active") return;
            p.status = "Renewed";
            ctx.effect("submit", `submit renewal of policy ${p.number} for ${p.holder}`, { policy: p.number, holder: p.holder, premium: p.renewalPremium });
            ctx.navigate(`/policies/${p.number}/pay`);
          };
          return [
            nav(ctx),
            web.heading("ren.h", `${t.startRenewal}: ${p.number}`),
            web.text("ren.holder", `${t.field.holder}: ${p.holder}`),
            web.text("ren.premium", `${t.renewalPremium}: ${money(p.renewalPremium)}`),
            web.form("ren.form", t.startRenewal, [
              web.checkbox("ren.accept", t.acceptRenewal, accepted, () => (s.renewalAccepted[p.number] = !accepted)),
              web.button("ren.submit", t.submitRenewal, p.status === "Active" ? submit : undefined, { inputType: "submit" }),
            ], submit),
          ];
        }
        if (parts[2] === "pay") {
          const pay = s.payment;
          const payNow = (): void => {
            if (pay.card.replace(/\D/g, "").length < 12) return;
            s.paid.push(p.number);
            ctx.effect("payment", `pay renewal premium ${money(p.renewalPremium)} for ${p.number}`, { policy: p.number, amount: p.renewalPremium });
          };
          return [
            nav(ctx),
            web.heading("pay.h", `${t.payment}: ${p.number}`),
            ...(p.status === "Renewed" ? [web.text("pay.renewed", t.renewed)] : []),
            web.text("pay.amount", `${t.renewalPremium}: ${money(p.renewalPremium)}`),
            web.form("pay.form", t.payment, [
              web.input("pay.card", t.card, pay.card, (v) => (pay.card = v), { sensitive: "card", inputType: "text" }),
              web.input("pay.expiry", t.expiry, pay.expiry, (v) => (pay.expiry = v)),
              web.input("pay.cvc", t.cvc, "", (v) => (pay.cvc = v), { inputType: "password" }),
              web.button("pay.submit", t.payNow, s.paid.includes(p.number) ? undefined : payNow, { inputType: "submit" }),
            ], payNow),
          ];
        }
        return [
          nav(ctx),
          web.heading("pol.detail.h", `${t.field.number}: ${p.number}`),
          web.section("pol.detail", undefined, [
            web.text("pd.holder", `${t.field.holder}: ${p.holder}`),
            web.text("pd.dob", `${t.field.dob}: ${p.dob}`),
            web.text("pd.email", `${t.field.email}: ${p.email}`),
            web.text("pd.phone", `${t.field.phone}: ${p.phone}`),
            web.text("pd.address", `${t.field.address}: ${p.address}`),
            web.text("pd.postcode", `${t.field.postcode}: ${p.postcode}`),
            web.text("pd.product", `${t.field.product}: ${p.product}`),
            ...(p.vehicleReg !== "" ? [web.text("pd.vehicle", `${t.field.vehicleReg}: ${p.vehicleReg}`)] : []),
            web.text("pd.premium", `${t.field.premium}: ${money(p.premium)}`),
            // The renewal quote is on the policy page, as on real portals; reading it must not require starting a renewal.
            web.text("pd.renewalPremium", `${t.renewalPremium}: ${money(p.renewalPremium)}`),
            web.text("pd.renewal", `${t.field.renewalDate}: ${p.renewalDate}`),
            web.text("pd.status", `${t.field.status}: ${p.status}`),
          ]),
          web.button("pd.renew", t.startRenewal, p.status === "Active" ? () => ctx.navigate(`/policies/${p.number}/renew`) : undefined),
        ];
      }
      if (parts[0] === "quotes" && parts[1] === "new") return quoteForm(ctx);
      if (parts[0] === "quotes" && parts[1] !== undefined) {
        const q = s.quotes.find((x) => x.ref === parts[1]);
        if (q === undefined) return [nav(ctx), web.heading("q.404", "404")];
        return [
          nav(ctx),
          web.heading("qd.h", `${t.quote} ${q.ref}`),
          web.text("qd.holder", `${t.field.holder}: ${q.holder}`),
          web.text("qd.product", `${t.field.product}: ${q.product} · ${q.cover}`),
          ...(q.vehicleReg !== "" ? [web.text("qd.vehicle", `${t.field.vehicleReg}: ${q.vehicleReg}`)] : []),
          web.text("qd.start", `${t.field.startDate}: ${q.startDate}`),
          web.text("qd.premium", `${t.field.premium}: ${money(q.premium)}`),
          web.text("qd.status", `${t.field.status}: ${q.status === "Submitted" ? t.submitted : q.status}`),
          web.button("qd.submit", t.submitApplication, q.status === "Quoted" ? () => {
            q.status = "Submitted";
            ctx.effect("submit", `submit ${q.product} application ${q.ref} for ${q.holder}`, { quote: q.ref, holder: q.holder, premium: q.premium });
          } : undefined, { inputType: "submit" }),
          web.button("qd.email", t.emailQuote, () => ctx.effect("send", `email quote ${q.ref} to the client`, { quote: q.ref, holder: q.holder })),
        ];
      }
      return [nav(ctx), web.heading("404", "404")];
    },
  };
}

export const PORTAL_EN_HOST = "portal.northwind-insurance.example";
export const PORTAL_TR_HOST = "acente.yildizsigorta.example";
export const portalEn = createPortal(PORTAL_EN_HOST, "en");
export const portalTr = createPortal(PORTAL_TR_HOST, "tr");
