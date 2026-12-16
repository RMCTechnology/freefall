/**
 * SQLite-backed recipe store on Node's built-in `node:sqlite`. Recipes are
 * stored as validated JSON documents; superseded versions go to a history
 * table. Only recipe definitions are persisted: no frames, audio or screen text.
 */
import { DatabaseSync } from "node:sqlite";
import { Recipe, type RecipeSummary } from "@freefall/protocol";
import { fold } from "./text.ts";
import { SHARED_OWNER_ID, summarize, type VersionedRecipeStore } from "./store.ts";

const SCHEMA_VERSION = 1;

interface Row {
  json: string;
}

/** Persistent {@link VersionedRecipeStore}. */
export class SqliteRecipeStore implements VersionedRecipeStore {
  readonly #db: DatabaseSync;
  readonly #owns: boolean;

  /** @param target File path, `":memory:"`, or an already open database (not closed by {@link close}). */
  constructor(target: string | DatabaseSync = ":memory:") {
    this.#owns = typeof target === "string";
    this.#db = typeof target === "string" ? new DatabaseSync(target) : target;
    this.#migrate();
  }

  #migrate(): void {
    const row = this.#db.prepare("PRAGMA user_version").get() as { user_version: number } | undefined;
    const current = row?.user_version ?? 0;
    if (current >= SCHEMA_VERSION) return;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS recipes (
        workspace_id TEXT NOT NULL,
        id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        name_key TEXT NOT NULL,
        version INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        json TEXT NOT NULL,
        PRIMARY KEY (workspace_id, id)
      );
      CREATE INDEX IF NOT EXISTS recipes_owner ON recipes (workspace_id, owner_id);
      CREATE INDEX IF NOT EXISTS recipes_name ON recipes (workspace_id, name_key);
      CREATE TABLE IF NOT EXISTS recipe_versions (
        workspace_id TEXT NOT NULL,
        id TEXT NOT NULL,
        version INTEGER NOT NULL,
        json TEXT NOT NULL,
        PRIMARY KEY (workspace_id, id, version)
      );
      PRAGMA user_version = ${SCHEMA_VERSION};
    `);
  }

  #parse(json: string): Recipe | undefined {
    try {
      const r = Recipe.safeParse(JSON.parse(json));
      return r.success ? r.data : undefined;
    } catch {
      return undefined;
    }
  }

  async list(workspaceId: string, ownerId: string): Promise<RecipeSummary[]> {
    const rows = this.#db
      .prepare("SELECT json FROM recipes WHERE workspace_id = ? AND owner_id IN (?, ?) ORDER BY updated_at DESC")
      .all(workspaceId, ownerId, SHARED_OWNER_ID) as unknown as Row[];
    return rows.flatMap((r) => {
      const rec = this.#parse(r.json);
      return rec === undefined ? [] : [summarize(rec)];
    });
  }

  async get(workspaceId: string, recipeId: string): Promise<Recipe | undefined> {
    const row = this.#db.prepare("SELECT json FROM recipes WHERE workspace_id = ? AND id = ?").get(workspaceId, recipeId) as Row | undefined;
    return row === undefined ? undefined : this.#parse(row.json);
  }

  async findByName(workspaceId: string, ownerId: string, name: string): Promise<Recipe | undefined> {
    const rows = this.#db
      .prepare("SELECT owner_id, json FROM recipes WHERE workspace_id = ? AND name_key = ? AND owner_id IN (?, ?)")
      .all(workspaceId, fold(name), ownerId, SHARED_OWNER_ID) as unknown as Array<Row & { owner_id: string }>;
    const pick = rows.find((r) => r.owner_id === ownerId) ?? rows[0];
    return pick === undefined ? undefined : this.#parse(pick.json);
  }

  async save(recipe: Recipe): Promise<void> {
    const r = Recipe.parse(recipe);
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const prev = this.#db.prepare("SELECT version, json FROM recipes WHERE workspace_id = ? AND id = ?").get(r.workspaceId, r.id) as
        | { version: number; json: string }
        | undefined;
      if (prev !== undefined && prev.version !== r.version) {
        this.#db.prepare("INSERT OR REPLACE INTO recipe_versions (workspace_id, id, version, json) VALUES (?, ?, ?, ?)").run(r.workspaceId, r.id, prev.version, prev.json);
      }
      this.#db
        .prepare(
          `INSERT INTO recipes (workspace_id, id, owner_id, name_key, version, updated_at, json) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (workspace_id, id) DO UPDATE SET owner_id = excluded.owner_id, name_key = excluded.name_key,
             version = excluded.version, updated_at = excluded.updated_at, json = excluded.json`,
        )
        .run(r.workspaceId, r.id, r.ownerId, fold(r.name), r.version, r.updatedAt, JSON.stringify(r));
      this.#db.exec("COMMIT");
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
  }

  async delete(workspaceId: string, recipeId: string): Promise<void> {
    this.#db.prepare("DELETE FROM recipes WHERE workspace_id = ? AND id = ?").run(workspaceId, recipeId);
    this.#db.prepare("DELETE FROM recipe_versions WHERE workspace_id = ? AND id = ?").run(workspaceId, recipeId);
  }

  async history(workspaceId: string, recipeId: string): Promise<Recipe[]> {
    const rows = this.#db
      .prepare("SELECT json FROM recipe_versions WHERE workspace_id = ? AND id = ? ORDER BY version ASC")
      .all(workspaceId, recipeId) as unknown as Row[];
    return rows.flatMap((r) => {
      const rec = this.#parse(r.json);
      return rec === undefined ? [] : [rec];
    });
  }

  /** Close the database if this store opened it. */
  close(): void {
    if (this.#owns) this.#db.close();
  }
}
