/**
 * Planner tools: JSON-Schema tool definitions that mirror the protocol
 * `Action` union (plus say, ask_user, note, request_frames, done, update_plan and
 * the teaching overlays), and the parser that turns a model tool call into a
 * validated {@link PlannerStep}.
 *
 * Tool names use underscores (`browser_click`) because several providers do
 * not accept dots in function names.
 */
import { Action, OverlayItem, type OverlayAnchor, type PlanStepStatus, type SessionMode, type Target, type ToolCall, type ToolDefinition } from "@freefall/protocol";

type Schema = Record<string, unknown>;

const STEP_PROP: Schema = { type: "string", description: "Very short description of this step in the user's language, e.g. \"Click Send\"." };
const SETTLE_PROP: Schema = {
  type: "boolean",
  description:
    "Default true: wait for the screen to settle before the next step. Set false only for consecutive independent edits on the form that is already visible (fast batch).",
};
const AX_REF: Schema = { type: "string", pattern: "^e[0-9]+$", description: "Accessibility element ref from the screen data, e.g. e12. Preferred." };
const DOM_REF: Schema = { type: "string", pattern: "^d[0-9]+$", description: "DOM element ref from the page data, e.g. d7." };
const X_PROP: Schema = { type: "number", description: "Global x in display points. Only when no ref exists (canvas apps)." };
const Y_PROP: Schema = { type: "number", description: "Global y in display points. Only when no ref exists." };
const TAB_ID: Schema = { type: "integer", description: "Browser tab id; defaults to the active tab." };

function tool(name: string, description: string, properties: Schema, required: string[] = []): ToolDefinition {
  return { name, description, inputSchema: { type: "object", properties, required, additionalProperties: false } };
}

function actionTool(name: string, description: string, properties: Schema, required: string[] = []): ToolDefinition {
  return tool(name, description, { ...properties, step: STEP_PROP, settle: SETTLE_PROP }, required);
}

/** Tools that map one-to-one to protocol actions (act mode only). */
export const ACTION_TOOLS: readonly ToolDefinition[] = [
  actionTool("click", "Click an element (by ref) or a point.", {
    ref: AX_REF,
    x: X_PROP,
    y: Y_PROP,
    button: { type: "string", enum: ["left", "right", "middle"] },
    clickCount: { type: "integer", minimum: 1, maximum: 3 },
    modifiers: { type: "array", items: { type: "string" }, description: "Keys held during the click, e.g. [\"cmd\"]." },
  }),
  actionTool(
    "type",
    "Type text into an element (by ref) or the focused element. Never type passwords, card numbers or IDs.",
    { ref: AX_REF, x: X_PROP, y: Y_PROP, text: { type: "string" }, clearFirst: { type: "boolean", description: "Replace the current value." } },
    ["text"],
  ),
  actionTool(
    "key",
    "Press one key chord, e.g. [\"cmd\",\"s\"] or [\"return\"].",
    { keys: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 6 }, repeat: { type: "integer", minimum: 1, maximum: 50 } },
    ["keys"],
  ),
  actionTool("scroll", "Scroll by points; positive dy scrolls down.", { ref: AX_REF, x: X_PROP, y: Y_PROP, dx: { type: "number" }, dy: { type: "number" } }),
  actionTool(
    "drag",
    "Drag from one element or point to another.",
    { fromRef: AX_REF, fromX: X_PROP, fromY: Y_PROP, toRef: AX_REF, toX: X_PROP, toY: Y_PROP, durationMs: { type: "integer", minimum: 0, maximum: 5000 } },
  ),
  actionTool(
    "menu",
    "Select a menu-bar item by its title path, e.g. [\"File\",\"Save As…\"]. Often faster than clicking.",
    { path: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 8 }, bundleId: { type: "string" } },
    ["path"],
  ),
  actionTool("launch", "Open or activate an app by bundle id (preferred) or name.", { bundleId: { type: "string" }, appName: { type: "string" } }),
  actionTool(
    "script",
    "Run AppleScript, JXA, a Shortcut (source = its name) or open a URL / URL scheme (language \"url\"). Use when it is faster than several UI steps.",
    { language: { type: "string", enum: ["applescript", "jxa", "shortcut", "url"] }, source: { type: "string" }, input: { type: "string" } },
    ["language", "source"],
  ),
  actionTool("wait", "Sleep for a fixed time. Prefer settle.", { ms: { type: "integer", minimum: 0, maximum: 30000 } }, ["ms"]),
  actionTool("settle", "Wait until the screen has settled.", { timeoutMs: { type: "integer", minimum: 0, maximum: 30000 } }),
  actionTool(
    "browser_navigate",
    "Navigate the browser tab (or a new tab) to a URL. Faster than typing in the address bar.",
    { url: { type: "string" }, tabId: TAB_ID, newTab: { type: "boolean" } },
    ["url"],
  ),
  actionTool("browser_click", "Click a web page element by DOM ref.", { ref: DOM_REF, tabId: TAB_ID }, ["ref"]),
  actionTool(
    "browser_fill",
    "Set the value of a web input, textarea or select by DOM ref.",
    { ref: DOM_REF, value: { type: "string" }, tabId: TAB_ID, submit: { type: "boolean", description: "Submit the form afterwards." } },
    ["ref", "value"],
  ),
];

const OVERLAY_ANCHOR_PROPS: Schema = { ref: AX_REF, domRef: DOM_REF, x: X_PROP, y: Y_PROP };

/** Teaching overlays (teach mode only, FR-15). */
export const OVERLAY_TOOLS: readonly ToolDefinition[] = [
  tool("highlight", "Teaching: draw a box or circle around an element so the user can see where to act.", {
    ...OVERLAY_ANCHOR_PROPS,
    shape: { type: "string", enum: ["box", "circle"] },
    label: { type: "string", description: "Short label shown next to it." },
  }),
  tool("point_at", "Teaching: draw a pointer at an element.", { ...OVERLAY_ANCHOR_PROPS, label: { type: "string" } }),
  tool("caption", "Teaching: show a short note on screen, optionally next to an element.", { ...OVERLAY_ANCHOR_PROPS, text: { type: "string" } }, ["text"]),
  tool("clear_overlays", "Teaching: remove all overlays.", {}),
];

/** Longest single note the planner may keep (longer notes are cut). */
export const MAX_NOTE_CHARS = 600;

/** Tools available in every mode. */
export const CONTROL_TOOLS: readonly ToolDefinition[] = [
  tool("say", "Say one short sentence to the user (spoken aloud). Do not narrate every step.", { text: { type: "string" } }, ["text"]),
  tool(
    "ask_user",
    "Ask the user a question and wait for the answer. Use when the instruction is ambiguous, information is missing, or the user must do a step themselves.",
    { question: { type: "string" } },
    ["question"],
  ),
  tool(
    "request_frames",
    "Ask for fresh perception data when the screen data is missing or stale: a screenshot stream (frames), a new accessibility snapshot (ax) or a page snapshot (dom).",
    { kind: { type: "string", enum: ["frames", "ax", "dom"] } },
  ),
  tool(
    "note",
    "Remember values read on screen that you will still need after the screen changes, e.g. before switching page or app to copy data. Only the current screen is shown to you; notes stay with you until the task ends. Copy values exactly.",
    { text: { type: "string", description: "The values, e.g. \"NW-1042: renewal premium 712, renewal date 2027-01-09\"." } },
    ["text"],
  ),
  tool(
    "update_plan",
    "Show the user the plan for a task with several steps. Call at most once per change of plan.",
    {
      goal: { type: "string" },
      steps: {
        type: "array",
        maxItems: 12,
        items: {
          type: "object",
          properties: { description: { type: "string" }, status: { type: "string", enum: ["pending", "active", "done", "failed", "skipped"] } },
          required: ["description"],
        },
      },
    },
    ["steps"],
  ),
  tool(
    "done",
    "The task is finished (or cannot be finished). Give a one-sentence spoken summary in the user's language.",
    { summary: { type: "string" }, success: { type: "boolean" } },
    ["summary"],
  ),
];

/** What decides which tools the planner is offered beyond the session mode. */
export interface ToolAvailability {
  /** False when the workspace policy or the client rules out script actions; the `script` tool is then not offered. */
  scripts?: boolean;
}

/** Tools offered to the planner in a session mode. Teach mode has no action tools. */
export function toolsForMode(mode: SessionMode, availability: ToolAvailability = {}): ToolDefinition[] {
  if (mode === "teach") return [...OVERLAY_TOOLS, ...CONTROL_TOOLS];
  const actions = availability.scripts === false ? ACTION_TOOLS.filter((t) => t.name !== "script") : ACTION_TOOLS;
  return [...actions, ...CONTROL_TOOLS];
}

/** Map a planner tool name to the protocol action type, if it is an action tool. */
export function actionTypeForTool(name: string): Action["type"] | undefined {
  const type = name.startsWith("browser_") ? name.replace("browser_", "browser.") : name;
  return ACTION_TOOLS.some((t) => t.name === name) ? (type as Action["type"]) : undefined;
}

/* ------------------------------------------------------------------ */
/* Parsed steps                                                        */
/* ------------------------------------------------------------------ */

/** One step produced by the planner. */
export type PlannerStep =
  | { kind: "action"; call: ToolCall; action: Action; description?: string; settle: boolean }
  | { kind: "say"; call: ToolCall; text: string }
  | { kind: "ask_user"; call: ToolCall; question: string }
  | { kind: "note"; call: ToolCall; text: string }
  | { kind: "request"; call: ToolCall; what: "frames" | "ax" | "dom" }
  | { kind: "plan"; call: ToolCall; goal?: string; steps: { description: string; status: PlanStepStatus }[] }
  | { kind: "overlay"; call: ToolCall; items: OverlayItem[] }
  | { kind: "overlay.clear"; call: ToolCall }
  | { kind: "done"; call: ToolCall; summary: string; success: boolean }
  /** The call could not be used; `error` is returned to the model as the tool result. */
  | { kind: "invalid"; call: ToolCall; error: string };

type Args = Record<string, unknown>;

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined);

function targetFrom(args: Args, refKey = "ref", xKey = "x", yKey = "y"): Target | undefined {
  const ref = str(args[refKey]);
  const x = num(args[xKey]);
  const y = num(args[yKey]);
  const point = x !== undefined && y !== undefined ? { x, y } : undefined;
  if (ref !== undefined && point !== undefined) return { ref, fallbackPoint: point };
  if (ref !== undefined) return { ref };
  if (point !== undefined) return { point };
  return undefined;
}

function anchorFrom(args: Args): OverlayAnchor | undefined {
  const ref = str(args["ref"]);
  if (ref !== undefined) return { ref };
  const domRef = str(args["domRef"]);
  if (domRef !== undefined) {
    const tabId = num(args["tabId"]);
    return tabId !== undefined ? { domRef, tabId } : { domRef };
  }
  const x = num(args["x"]);
  const y = num(args["y"]);
  return x !== undefined && y !== undefined ? { point: { x, y } } : undefined;
}

function defined<T extends Record<string, unknown>>(value: T): T {
  for (const key of Object.keys(value)) if (value[key] === undefined || value[key] === null) delete value[key];
  return value;
}

function rawAction(type: Action["type"], args: Args): Record<string, unknown> {
  switch (type) {
    case "click":
      return defined({ type, target: targetFrom(args), button: args["button"], clickCount: args["clickCount"], modifiers: args["modifiers"] });
    case "type":
      return defined({ type, target: targetFrom(args), text: args["text"], clearFirst: args["clearFirst"] });
    case "key":
      return defined({ type, keys: Array.isArray(args["keys"]) ? args["keys"].map((k) => (typeof k === "string" && k.length > 1 ? k.toLowerCase() : k)) : args["keys"], repeat: args["repeat"] });
    case "scroll":
      return defined({ type, target: targetFrom(args), dx: args["dx"], dy: args["dy"] });
    case "drag":
      return defined({ type, from: targetFrom(args, "fromRef", "fromX", "fromY"), to: targetFrom(args, "toRef", "toX", "toY"), durationMs: args["durationMs"] });
    case "menu":
      return defined({ type, path: args["path"], bundleId: args["bundleId"] });
    case "launch":
      return defined({ type, bundleId: args["bundleId"], appName: args["appName"] });
    case "script":
      return defined({ type, language: args["language"], source: args["source"], input: args["input"] });
    case "wait":
      return defined({ type, ms: args["ms"] });
    case "settle":
      return defined({ type, timeoutMs: args["timeoutMs"] });
    case "browser.navigate":
      return defined({ type, url: args["url"], tabId: args["tabId"], newTab: args["newTab"] });
    case "browser.click":
      return defined({ type, ref: args["ref"], tabId: args["tabId"] });
    case "browser.fill":
      return defined({ type, ref: args["ref"], value: args["value"], tabId: args["tabId"], submit: args["submit"] });
  }
}

function issueText(error: { issues: { path: PropertyKey[]; message: string }[] }): string {
  return error.issues
    .slice(0, 3)
    .map((i) => `${i.path.map(String).join(".") || "arguments"}: ${i.message}`)
    .join("; ");
}

const PLAN_STATUSES: readonly PlanStepStatus[] = ["pending", "active", "done", "failed", "skipped", "cancelled"];

/**
 * Turn a model tool call into a validated step.
 *
 * Actions are validated against the protocol `Action` schema; a call that
 * fails validation, names an unknown tool, or is not available in `mode`
 * becomes an `invalid` step whose error goes back to the model.
 */
export function parseToolCall(call: ToolCall, mode: SessionMode, parseError?: string): PlannerStep {
  if (parseError !== undefined) return { kind: "invalid", call, error: `arguments were not valid JSON (${parseError})` };
  const args: Args = call.arguments ?? {};
  const actionType = actionTypeForTool(call.name);
  if (actionType !== undefined) {
    if (mode === "teach") {
      return { kind: "invalid", call, error: "teaching mode: you must not act. Use highlight, point_at or caption to show the user what to do." };
    }
    const parsed = Action.safeParse(rawAction(actionType, args));
    if (!parsed.success) return { kind: "invalid", call, error: `invalid ${call.name} arguments: ${issueText(parsed.error)}` };
    const description = str(args["step"])?.slice(0, 300);
    const step: PlannerStep = { kind: "action", call, action: parsed.data, settle: args["settle"] !== false };
    if (description !== undefined) step.description = description;
    return step;
  }
  switch (call.name) {
    case "say": {
      const text = str(args["text"]);
      return text !== undefined ? { kind: "say", call, text: text.slice(0, 4000) } : { kind: "invalid", call, error: "say requires text" };
    }
    case "ask_user": {
      const question = str(args["question"]);
      return question !== undefined ? { kind: "ask_user", call, question: question.slice(0, 4000) } : { kind: "invalid", call, error: "ask_user requires question" };
    }
    case "note": {
      const text = str(args["text"]);
      return text !== undefined ? { kind: "note", call, text: text.slice(0, MAX_NOTE_CHARS) } : { kind: "invalid", call, error: "note requires text" };
    }
    case "request_frames": {
      const kind = str(args["kind"]) ?? "frames";
      return kind === "frames" || kind === "ax" || kind === "dom" ? { kind: "request", call, what: kind } : { kind: "invalid", call, error: "kind must be frames, ax or dom" };
    }
    case "update_plan": {
      const raw = Array.isArray(args["steps"]) ? args["steps"] : [];
      const steps: { description: string; status: PlanStepStatus }[] = [];
      for (const item of raw.slice(0, 20)) {
        const description = typeof item === "string" ? str(item) : str((item as Args | null)?.["description"]);
        if (description === undefined) continue;
        const status = typeof item === "object" && item !== null ? (item as Args)["status"] : undefined;
        steps.push({ description: description.slice(0, 500), status: PLAN_STATUSES.includes(status as PlanStepStatus) ? (status as PlanStepStatus) : "pending" });
      }
      if (steps.length === 0) return { kind: "invalid", call, error: "update_plan requires at least one step" };
      const goal = str(args["goal"])?.slice(0, 1000);
      return goal !== undefined ? { kind: "plan", call, goal, steps } : { kind: "plan", call, steps };
    }
    case "done": {
      const summary = str(args["summary"]) ?? "";
      return { kind: "done", call, summary: summary.slice(0, 4000), success: args["success"] !== false };
    }
    case "clear_overlays":
      return { kind: "overlay.clear", call };
    case "highlight":
    case "point_at":
    case "caption": {
      if (mode !== "teach") return { kind: "invalid", call, error: `${call.name} is only available in teaching mode` };
      const anchor = anchorFrom(args);
      const label = str(args["label"])?.slice(0, 200);
      let raw: Record<string, unknown>;
      if (call.name === "caption") raw = defined({ type: "caption", text: str(args["text"])?.slice(0, 500), anchor });
      else raw = defined({ type: call.name === "highlight" ? "highlight" : "pointer", anchor, shape: call.name === "highlight" ? args["shape"] : undefined, label });
      const parsed = OverlayItem.safeParse(raw);
      if (!parsed.success) return { kind: "invalid", call, error: `invalid ${call.name} arguments: ${issueText(parsed.error)}` };
      return { kind: "overlay", call, items: [parsed.data] };
    }
    default:
      return { kind: "invalid", call, error: `unknown tool "${call.name}"` };
  }
}
