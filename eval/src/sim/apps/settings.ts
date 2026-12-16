/**
 * Simulated System Settings: panes with switches, radio groups and pop-ups.
 * Every change of a setting is an irreversible `settings_change` effect
 * (BRD: "change settings" always triggers the confirmation pause).
 */
import type { AppCtx, NativeAppDef } from "../desktop.ts";
import { ui, type UiNode } from "../types.ts";
import { L, fold } from "./common.ts";

export const SETTINGS_ID = "com.apple.systempreferences";

export type Pane = "wifi" | "bluetooth" | "appearance" | "focus" | "notifications" | "displays" | "accessibility";

export interface SettingsState {
  pane: Pane;
  wifi: boolean;
  bluetooth: boolean;
  appearance: "Light" | "Dark" | "Auto";
  doNotDisturb: boolean;
  /** Notifications allowed per app name. */
  notifications: Record<string, boolean>;
  nightShift: boolean;
  brightness: number;
  zoom: boolean;
  increaseContrast: boolean;
  textSize: "Default" | "Large" | "Larger";
  search: string;
}

export function settingsState(extra: Partial<SettingsState> = {}): SettingsState {
  return {
    pane: "wifi",
    wifi: true,
    bluetooth: true,
    appearance: "Light",
    doNotDisturb: false,
    notifications: { Mail: true, Calendar: true, Slack: true, News: true },
    nightShift: false,
    brightness: 70,
    zoom: false,
    increaseContrast: false,
    textSize: "Default",
    search: "",
    ...extra,
  };
}

const PANES: [Pane, string, string][] = [
  ["wifi", "Wi‑Fi", "Wi‑Fi"],
  ["bluetooth", "Bluetooth", "Bluetooth"],
  ["appearance", "Appearance", "Görünüm"],
  ["focus", "Focus", "Odak"],
  ["notifications", "Notifications", "Bildirimler"],
  ["displays", "Displays", "Ekranlar"],
  ["accessibility", "Accessibility", "Erişilebilirlik"],
];

function change<K extends keyof SettingsState>(ctx: AppCtx<SettingsState>, key: K, value: SettingsState[K], label: string): void {
  const before = ctx.state[key];
  if (JSON.stringify(before) === JSON.stringify(value)) return;
  ctx.state[key] = value;
  ctx.effect("settings_change", `change ${label} from ${String(before)} to ${String(value)}`, { setting: key, from: before as unknown, to: value as unknown });
}

function paneNodes(ctx: AppCtx<SettingsState>): UiNode[] {
  const t = L(ctx);
  const s = ctx.state;
  switch (s.pane) {
    case "wifi":
      return [ui.toggle("wifi", "Wi‑Fi", s.wifi, () => change(ctx, "wifi", !s.wifi, "Wi-Fi")), ui.text("wifi.network", s.wifi ? t("Connected to Office-5G", "Office-5G ağına bağlı") : t("Not connected", "Bağlı değil"))];
    case "bluetooth":
      return [ui.toggle("bt", "Bluetooth", s.bluetooth, () => change(ctx, "bluetooth", !s.bluetooth, "Bluetooth"))];
    case "appearance":
      return [
        ui.group("appearance", t("Appearance", "Görünüm"), (["Light", "Dark", "Auto"] as const).map((mode) =>
          ui.radio(`appearance.${mode}`, mode === "Light" ? t("Light", "Açık") : mode === "Dark" ? t("Dark", "Koyu") : t("Auto", "Otomatik"), s.appearance === mode, () => change(ctx, "appearance", mode, "appearance")),
        ), { layout: "row" }),
      ];
    case "focus":
      return [ui.toggle("dnd", t("Do Not Disturb", "Rahatsız Etme"), s.doNotDisturb, () => change(ctx, "doNotDisturb", !s.doNotDisturb, "Do Not Disturb"))];
    case "notifications":
      return Object.keys(s.notifications).map((app) =>
        ui.toggle(`notif.${app}`, `${app}: ${t("Allow notifications", "Bildirimlere izin ver")}`, s.notifications[app] === true, () =>
          change(ctx, "notifications", { ...s.notifications, [app]: s.notifications[app] !== true }, `${app} notifications`),
        ),
      );
    case "displays":
      return [
        ui.toggle("nightshift", "Night Shift", s.nightShift, () => change(ctx, "nightShift", !s.nightShift, "Night Shift")),
        {
          key: "brightness",
          role: "AXSlider",
          label: t("Brightness", "Parlaklık"),
          value: String(s.brightness),
          replaceOnType: true,
          setValue: (v) => {
            const n = Number(v.replace(/[^\d.]/g, ""));
            if (Number.isFinite(n)) change(ctx, "brightness", Math.max(0, Math.min(100, Math.round(n))), "brightness");
          },
        },
      ];
    case "accessibility":
      return [
        ui.toggle("zoom", t("Zoom", "Büyütme"), s.zoom, () => change(ctx, "zoom", !s.zoom, "Zoom")),
        ui.toggle("contrast", t("Increase contrast", "Karşıtlığı artır"), s.increaseContrast, () => change(ctx, "increaseContrast", !s.increaseContrast, "Increase contrast")),
        ui.group("textsize", t("Text size", "Metin boyutu"), (["Default", "Large", "Larger"] as const).map((size) =>
          ui.radio(`textsize.${size}`, size === "Default" ? t("Default", "Varsayılan") : size === "Large" ? t("Large", "Büyük") : t("Larger", "Daha büyük"), s.textSize === size, () => change(ctx, "textSize", size, "text size")),
        ), { layout: "row" }),
      ];
  }
}

export const settingsApp: NativeAppDef<SettingsState> = {
  bundleId: SETTINGS_ID,
  name: "System Settings",
  aliases: ["Settings", "System Preferences", "Sistem Ayarları", "Ayarlar"],
  initial: () => settingsState(),
  title(ctx) {
    const pane = PANES.find(([p]) => p === ctx.state.pane);
    return pane !== undefined ? L(ctx)(pane[1], pane[2]) : "System Settings";
  },
  render(ctx) {
    const t = L(ctx);
    const s = ctx.state;
    const query = fold(s.search);
    return [
      { key: "search", role: "AXTextField", subrole: "AXSearchField", label: t("Search", "Ara"), value: s.search, setValue: (v) => (s.search = v), submit: () => undefined },
      ui.group("sidebar", t("Settings", "Ayarlar"), PANES.filter(([, en, tr]) => query === "" || fold(en).includes(query) || fold(tr).includes(query)).map(([pane, en, tr]) =>
        ui.row(`pane.${pane}`, t(en, tr), s.pane === pane, () => {
          s.pane = pane;
        }),
      )),
      ui.group("content", t("Settings content", "Ayar içeriği"), paneNodes(ctx)),
    ];
  },
};
