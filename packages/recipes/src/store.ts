/**
 * Recipe storage: in-memory implementation and the versioned-store contract.
 */
import { Recipe, type RecipeStore, type RecipeSummary } from "@freefall/protocol";
import { fold } from "./text.ts";

/** Owner id used for recipes shared with the whole workspace. */
export const SHARED_OWNER_ID = "__workspace__";

/** A {@link RecipeStore} that also keeps superseded versions. */
export interface VersionedRecipeStore extends RecipeStore {
  /** Previous versions of a recipe (oldest first), excluding the current one. */
  history(workspaceId: string, recipeId: string): Promise<Recipe[]>;
}

/** Summarise a recipe for listings. */
export function summarize(r: Recipe): RecipeSummary {
  const out: RecipeSummary = { id: r.id, name: r.name, params: r.params, updatedAt: r.updatedAt, stepCount: r.steps.length };
  if (r.description !== undefined) out.description = r.description;
  return out;
}

/** Visible to `ownerId`: their own recipes and the workspace-shared ones. */
export function isVisibleTo(r: Pick<Recipe, "ownerId">, ownerId: string): boolean {
  return r.ownerId === ownerId || r.ownerId === SHARED_OWNER_ID;
}

/** Process-local store, suitable for tests and single-node development. */
export class InMemoryRecipeStore implements VersionedRecipeStore {
  readonly #current = new Map<string, Recipe>();
  readonly #history = new Map<string, Recipe[]>();

  #key(workspaceId: string, id: string): string {
    return `${workspaceId}\u0000${id}`;
  }

  async list(workspaceId: string, ownerId: string): Promise<RecipeSummary[]> {
    return [...this.#current.values()]
      .filter((r) => r.workspaceId === workspaceId && isVisibleTo(r, ownerId))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(summarize);
  }

  async get(workspaceId: string, recipeId: string): Promise<Recipe | undefined> {
    const r = this.#current.get(this.#key(workspaceId, recipeId));
    return r === undefined ? undefined : structuredClone(r);
  }

  async findByName(workspaceId: string, ownerId: string, name: string): Promise<Recipe | undefined> {
    const want = fold(name);
    const matches = [...this.#current.values()].filter((r) => r.workspaceId === workspaceId && isVisibleTo(r, ownerId) && fold(r.name) === want);
    const found = matches.find((r) => r.ownerId === ownerId) ?? matches[0];
    return found === undefined ? undefined : structuredClone(found);
  }

  async save(recipe: Recipe): Promise<void> {
    const parsed = Recipe.parse(recipe);
    const key = this.#key(parsed.workspaceId, parsed.id);
    const prev = this.#current.get(key);
    if (prev !== undefined && prev.version !== parsed.version) {
      const h = this.#history.get(key) ?? [];
      h.push(prev);
      this.#history.set(key, h);
    }
    this.#current.set(key, structuredClone(parsed));
  }

  async delete(workspaceId: string, recipeId: string): Promise<void> {
    const key = this.#key(workspaceId, recipeId);
    this.#current.delete(key);
    this.#history.delete(key);
  }

  async history(workspaceId: string, recipeId: string): Promise<Recipe[]> {
    return structuredClone(this.#history.get(this.#key(workspaceId, recipeId)) ?? []);
  }
}
