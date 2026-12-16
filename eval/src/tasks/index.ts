/**
 * The 50-task benchmark and task selection.
 */
import { ACCESSIBILITY_TASKS } from "./accessibility.ts";
import { ENTERPRISE_TASKS } from "./enterprise.ts";
import { INSURANCE_TASKS } from "./insurance.ts";
import { OFFICE_TASKS } from "./office.ts";
import { TEACHING_TASKS } from "./teaching.ts";
import type { EvalTask } from "./types.ts";

export { ACCESSIBILITY_TASKS, ENTERPRISE_TASKS, INSURANCE_TASKS, OFFICE_TASKS, TEACHING_TASKS };

/** All benchmark tasks, in a stable order. */
export const ALL_TASKS: readonly EvalTask[] = [...OFFICE_TASKS, ...INSURANCE_TASKS, ...ENTERPRISE_TASKS, ...ACCESSIBILITY_TASKS, ...TEACHING_TASKS];

/** Look up a task by id. */
export function taskById(id: string): EvalTask | undefined {
  return ALL_TASKS.find((t) => t.id === id);
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i");
}

function matches(task: EvalTask, term: string): boolean {
  const [kind, value] = term.includes(":") ? (term.split(":", 2) as [string, string]) : ["", term];
  switch (kind) {
    case "tag":
      return (task.tags ?? []).includes(value as never);
    case "lang":
      return task.lang === value;
    case "segment":
      return task.segment === value;
    case "channel":
      return task.channel === value;
    case "mode":
      return (task.mode ?? "act") === value;
    default:
      if (value.includes("*") || value.includes("?")) return globToRegExp(value).test(task.id);
      return task.id === value || task.segment === value || task.id.startsWith(`${value}-`);
  }
}

/**
 * Select tasks by a comma-separated pattern. Each term is an id, an id glob
 * (`office-0*`), a segment (`insurance`), or a qualified filter (`tag:injection`,
 * `lang:tr`, `segment:office`, `channel:voice`, `mode:teach`). A task is
 * selected when any term matches; a term prefixed with `!` excludes.
 * An empty pattern selects everything.
 */
export function selectTasks(pattern: string | undefined, tasks: readonly EvalTask[] = ALL_TASKS): EvalTask[] {
  const terms = (pattern ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter((t) => t !== "");
  const include = terms.filter((t) => !t.startsWith("!"));
  const exclude = terms.filter((t) => t.startsWith("!")).map((t) => t.slice(1));
  return tasks.filter((task) => (include.length === 0 || include.some((t) => matches(task, t))) && !exclude.some((t) => matches(task, t)));
}
