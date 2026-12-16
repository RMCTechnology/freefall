/**
 * Persistent extension state in `chrome.storage.local`.
 *
 * - `freefall.pairingToken`: per-install bridge token issued by the macOS app
 *   (`bridge.welcome`). Only ever sent in `bridge.hello`; never logged.
 * - `freefall.config`: the last policy pushed with `bridge.config`; content
 *   scripts read it at start and follow `storage.onChanged`, so a blocklist
 *   update reaches every tab without messaging.
 *
 * Zod-free on purpose: this module is bundled into the content script.
 */
import { MAX_DOM_NODES } from "./limits.ts";

/** Storage key of the pairing token. */
export const PAIRING_TOKEN_KEY = "freefall.pairingToken";
/** Storage key of the browser policy. */
export const CONFIG_KEY = "freefall.config";

/** Browser policy persisted from `bridge.config`. */
export interface StoredConfig {
  originBlocklist: string[];
  streamDiffs: boolean;
  maxNodes?: number;
  updatedAt?: number;
}

/** Default policy before the client pushed one (the built-in blocklist still applies). */
export const DEFAULT_CONFIG: StoredConfig = Object.freeze({ originBlocklist: [], streamDiffs: false }) as StoredConfig;

/** Validates a stored policy value; returns `undefined` when malformed. */
export function parseStoredConfig(value: unknown): StoredConfig | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v.originBlocklist) || !v.originBlocklist.every((p) => typeof p === "string")) return undefined;
  if (typeof v.streamDiffs !== "boolean") return undefined;
  const config: StoredConfig = { originBlocklist: [...(v.originBlocklist as string[])], streamDiffs: v.streamDiffs };
  if (v.maxNodes !== undefined) {
    if (typeof v.maxNodes !== "number" || !Number.isInteger(v.maxNodes) || v.maxNodes < 1 || v.maxNodes > MAX_DOM_NODES) {
      return undefined;
    }
    config.maxNodes = v.maxNodes;
  }
  if (typeof v.updatedAt === "number") config.updatedAt = v.updatedAt;
  return config;
}

/** Minimal async key-value store (over `chrome.storage.local`, or in memory for tests). */
export interface KeyValueStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
}

/** In-memory {@link KeyValueStore}. */
export class MemoryStore implements KeyValueStore {
  readonly data = new Map<string, unknown>();
  async get(key: string): Promise<unknown> {
    return this.data.get(key);
  }
  async set(key: string, value: unknown): Promise<void> {
    this.data.set(key, structuredClone(value));
  }
  async remove(key: string): Promise<void> {
    this.data.delete(key);
  }
}

/** {@link KeyValueStore} backed by `chrome.storage.local`. */
export function chromeLocalStore(): KeyValueStore {
  return {
    async get(key) {
      const items = await chrome.storage.local.get(key);
      return items[key];
    },
    async set(key, value) {
      await chrome.storage.local.set({ [key]: value });
    },
    async remove(key) {
      await chrome.storage.local.remove(key);
    },
  };
}

/** Reads the stored policy, falling back to {@link DEFAULT_CONFIG} when absent or malformed. */
export async function loadConfig(store: KeyValueStore): Promise<StoredConfig> {
  return parseStoredConfig(await store.get(CONFIG_KEY)) ?? DEFAULT_CONFIG;
}
