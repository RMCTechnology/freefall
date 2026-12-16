/**
 * Workspace, policy and seat persistence owned by the gateway.
 *
 * Implements the protocol `WorkspaceDirectory` port and billing's
 * `AccountDirectory` (plan and seat count come from here). Two
 * implementations: {@link InMemoryWorkspaceStore} (tests, single node) and
 * {@link SqliteWorkspaceStore} (default, `node:sqlite`). Only configuration is
 * stored here: no content of any kind.
 */
import { DatabaseSync } from "node:sqlite";
import type { AccountDirectory, BillingAccount } from "@freefall/billing";
import { Policy, Seat, Workspace, type WorkspaceDirectory } from "@freefall/protocol";

/** Persistence for workspaces, their policies and seats. */
export interface WorkspaceStore extends WorkspaceDirectory, AccountDirectory {
  getWorkspace(workspaceId: string): Promise<Workspace | undefined>;
  listWorkspaces(): Promise<Workspace[]>;
  putWorkspace(workspace: Workspace): Promise<void>;
  /** The stored policy, or the default policy when none was saved. */
  getPolicy(workspaceId: string): Promise<Policy>;
  putPolicy(policy: Policy): Promise<void>;
  listSeats(workspaceId: string): Promise<Seat[]>;
  getSeat(workspaceId: string, seatId: string): Promise<Seat | undefined>;
  findSeatByUser(workspaceId: string, userId: string): Promise<Seat | undefined>;
  findSeatByEmail(workspaceId: string, email: string): Promise<Seat | undefined>;
  putSeat(seat: Seat): Promise<void>;
  deleteSeat(workspaceId: string, seatId: string): Promise<boolean>;
  close(): void;
}

/** The default policy for a workspace without a saved one. */
export function defaultPolicy(workspaceId: string, at: number): Policy {
  return Policy.parse({ workspaceId, updatedAt: at });
}

/** Billing account derived from a workspace and its seats (suspended seats are not billed). */
export function accountFor(workspace: Workspace, seats: readonly Seat[]): BillingAccount {
  const billable = seats.filter((s) => s.status !== "suspended").length;
  return { workspaceId: workspace.id, plan: workspace.plan, seats: Math.max(1, billable) };
}

function normEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** In-memory {@link WorkspaceStore}. */
export class InMemoryWorkspaceStore implements WorkspaceStore {
  readonly #workspaces = new Map<string, Workspace>();
  readonly #policies = new Map<string, Policy>();
  readonly #seats = new Map<string, Seat>();
  readonly #now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.#now = options.now ?? Date.now;
  }

  async getWorkspace(workspaceId: string): Promise<Workspace | undefined> {
    const w = this.#workspaces.get(workspaceId);
    return w === undefined ? undefined : structuredClone(w);
  }

  async listWorkspaces(): Promise<Workspace[]> {
    return [...this.#workspaces.values()].map((w) => structuredClone(w));
  }

  async putWorkspace(workspace: Workspace): Promise<void> {
    this.#workspaces.set(workspace.id, structuredClone(Workspace.parse(workspace)));
  }

  async getPolicy(workspaceId: string): Promise<Policy> {
    const p = this.#policies.get(workspaceId);
    return p === undefined ? defaultPolicy(workspaceId, this.#now()) : structuredClone(p);
  }

  async putPolicy(policy: Policy): Promise<void> {
    this.#policies.set(policy.workspaceId, structuredClone(Policy.parse(policy)));
  }

  async listSeats(workspaceId: string): Promise<Seat[]> {
    return [...this.#seats.values()].filter((s) => s.workspaceId === workspaceId).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)).map((s) => structuredClone(s));
  }

  async getSeat(workspaceId: string, seatId: string): Promise<Seat | undefined> {
    const s = this.#seats.get(seatId);
    return s !== undefined && s.workspaceId === workspaceId ? structuredClone(s) : undefined;
  }

  async findSeatByUser(workspaceId: string, userId: string): Promise<Seat | undefined> {
    return (await this.listSeats(workspaceId)).find((s) => s.userId === userId);
  }

  async findSeatByEmail(workspaceId: string, email: string): Promise<Seat | undefined> {
    const key = normEmail(email);
    return (await this.listSeats(workspaceId)).find((s) => normEmail(s.email) === key);
  }

  async putSeat(seat: Seat): Promise<void> {
    this.#seats.set(seat.id, structuredClone(Seat.parse(seat)));
  }

  async deleteSeat(workspaceId: string, seatId: string): Promise<boolean> {
    const s = this.#seats.get(seatId);
    if (s === undefined || s.workspaceId !== workspaceId) return false;
    return this.#seats.delete(seatId);
  }

  async getAccount(workspaceId: string): Promise<BillingAccount | undefined> {
    const w = this.#workspaces.get(workspaceId);
    return w === undefined ? undefined : accountFor(w, await this.listSeats(workspaceId));
  }

  close(): void {}
}

interface JsonRow {
  json: string;
}

/** SQLite-backed {@link WorkspaceStore} on `node:sqlite`. */
export class SqliteWorkspaceStore implements WorkspaceStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  /** @param path File path or `":memory:"`. */
  constructor(path = ":memory:", options: { now?: () => number } = {}) {
    this.#now = options.now ?? Date.now;
    this.#db = new DatabaseSync(path);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS policies (workspace_id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS seats (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        email_key TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS seats_ws ON seats (workspace_id, created_at);
      CREATE INDEX IF NOT EXISTS seats_user ON seats (workspace_id, user_id);
      CREATE INDEX IF NOT EXISTS seats_email ON seats (workspace_id, email_key);
    `);
  }

  async getWorkspace(workspaceId: string): Promise<Workspace | undefined> {
    const row = this.#db.prepare("SELECT json FROM workspaces WHERE id = ?").get(workspaceId) as JsonRow | undefined;
    return row === undefined ? undefined : Workspace.parse(JSON.parse(row.json));
  }

  async listWorkspaces(): Promise<Workspace[]> {
    const rows = this.#db.prepare("SELECT json FROM workspaces ORDER BY id").all() as unknown as JsonRow[];
    return rows.map((r) => Workspace.parse(JSON.parse(r.json)));
  }

  async putWorkspace(workspace: Workspace): Promise<void> {
    const w = Workspace.parse(workspace);
    this.#db.prepare("INSERT INTO workspaces (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json").run(w.id, JSON.stringify(w));
  }

  async getPolicy(workspaceId: string): Promise<Policy> {
    const row = this.#db.prepare("SELECT json FROM policies WHERE workspace_id = ?").get(workspaceId) as JsonRow | undefined;
    return row === undefined ? defaultPolicy(workspaceId, this.#now()) : Policy.parse(JSON.parse(row.json));
  }

  async putPolicy(policy: Policy): Promise<void> {
    const p = Policy.parse(policy);
    this.#db
      .prepare("INSERT INTO policies (workspace_id, json) VALUES (?, ?) ON CONFLICT(workspace_id) DO UPDATE SET json = excluded.json")
      .run(p.workspaceId, JSON.stringify(p));
  }

  async listSeats(workspaceId: string): Promise<Seat[]> {
    const rows = this.#db.prepare("SELECT json FROM seats WHERE workspace_id = ? ORDER BY created_at, id").all(workspaceId) as unknown as JsonRow[];
    return rows.map((r) => Seat.parse(JSON.parse(r.json)));
  }

  async getSeat(workspaceId: string, seatId: string): Promise<Seat | undefined> {
    const row = this.#db.prepare("SELECT json FROM seats WHERE workspace_id = ? AND id = ?").get(workspaceId, seatId) as JsonRow | undefined;
    return row === undefined ? undefined : Seat.parse(JSON.parse(row.json));
  }

  async findSeatByUser(workspaceId: string, userId: string): Promise<Seat | undefined> {
    const row = this.#db.prepare("SELECT json FROM seats WHERE workspace_id = ? AND user_id = ? ORDER BY created_at LIMIT 1").get(workspaceId, userId) as JsonRow | undefined;
    return row === undefined ? undefined : Seat.parse(JSON.parse(row.json));
  }

  async findSeatByEmail(workspaceId: string, email: string): Promise<Seat | undefined> {
    const row = this.#db.prepare("SELECT json FROM seats WHERE workspace_id = ? AND email_key = ? ORDER BY created_at LIMIT 1").get(workspaceId, normEmail(email)) as JsonRow | undefined;
    return row === undefined ? undefined : Seat.parse(JSON.parse(row.json));
  }

  async putSeat(seat: Seat): Promise<void> {
    const s = Seat.parse(seat);
    this.#db
      .prepare(
        `INSERT INTO seats (id, workspace_id, user_id, email_key, created_at, json) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET workspace_id = excluded.workspace_id, user_id = excluded.user_id, email_key = excluded.email_key, json = excluded.json`,
      )
      .run(s.id, s.workspaceId, s.userId, normEmail(s.email), s.createdAt, JSON.stringify(s));
  }

  async deleteSeat(workspaceId: string, seatId: string): Promise<boolean> {
    const result = this.#db.prepare("DELETE FROM seats WHERE workspace_id = ? AND id = ?").run(workspaceId, seatId);
    return Number(result.changes) > 0;
  }

  async getAccount(workspaceId: string): Promise<BillingAccount | undefined> {
    const w = await this.getWorkspace(workspaceId);
    return w === undefined ? undefined : accountFor(w, await this.listSeats(workspaceId));
  }

  close(): void {
    this.#db.close();
  }
}
