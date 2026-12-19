/**
 * Client -> gateway JSON control messages.
 *
 * Every message is an envelope `{ type, seq, ts, sessionId?, ack?, payload }`
 * (see `envelope.ts`). Media (microphone audio, JPEG frames) travels in
 * binary WebSocket frames, see `binary.ts`.
 */
import { z } from "zod";
import { ActionResultBody } from "./actions.ts";
import { Id, Locale, PROTOCOL_VERSION, Seq, SessionMode, Timestamp } from "./common.ts";
import { envelope } from "./envelope.ts";
import { AXDiff, AXSnapshot, BrowserKind, DomSnapshot, FrameMeta, SettleSignal } from "./observation.ts";
import { RecipeArgs, RecipeParam } from "./recipes.ts";
import { AppPolicySnapshot } from "./workspace.ts";

/** Client platform / build information. */
export const ClientInfo = z.object({
  platform: z.enum(["macos", "windows", "browser-extension", "sdk"]),
  appVersion: z.string().max(64),
  osVersion: z.string().max(64),
  /** Primary display size in points, for coordinate sanity checks. */
  display: z.object({ w: z.number().positive(), h: z.number().positive(), scale: z.number().positive() }).optional(),
  /** IANA time zone of the user's machine (e.g. `Europe/Istanbul`), so the agent resolves "Friday" or "tomorrow" in the user's zone. */
  timeZone: z.string().regex(/^[A-Za-z][A-Za-z0-9_+\-]*(?:\/[A-Za-z0-9_+\-]+){0,2}$/).max(64).optional(),
});
export type ClientInfo = z.infer<typeof ClientInfo>;

/** What the client can do right now (permissions granted, extension connected...). */
export const ClientCapabilities = z.object({
  /** Accessibility permission granted (AX read + input injection). */
  accessibility: z.boolean(),
  /** Screen Recording permission granted (frame fallback). */
  screenRecording: z.boolean(),
  microphone: z.boolean(),
  browserExtension: z.object({
    available: z.boolean(),
    browsers: z.array(BrowserKind).default([]),
  }),
  /** Client supports AX diffs (otherwise full snapshots only). */
  axDiff: z.boolean().default(true),
  /** Client can play agent audio (`AUDIO_OUT` binary frames). */
  audioOutput: z.boolean().default(true),
  /** Client can render teaching overlays. */
  overlays: z.boolean().default(true),
  /** Client can run script actions (AppleScript/JXA/Shortcuts/URL). */
  scripts: z.boolean().default(true),
  /** Maximum frame rate the client is willing to stream (2..10). */
  maxFps: z.number().int().min(2).max(10).default(10),
});
export type ClientCapabilities = z.infer<typeof ClientCapabilities>;

/** Open a new session. Sent with `seq: 0` (handshake, outside the sequence). */
export const SessionStart = envelope(
  "session.start",
  z.object({
    protocolVersion: z.string().default(PROTOCOL_VERSION),
    /** Bearer token issued by the account service; validated by the gateway. Never logged. */
    authToken: z.string().min(1),
    workspaceId: Id,
    locale: Locale.default("auto"),
    mode: SessionMode.default("act"),
    client: ClientInfo,
    capabilities: ClientCapabilities,
    appPolicy: AppPolicySnapshot,
  }),
);

/**
 * Resume a dropped connection within the resume window (NFR-06: <= 2 s).
 * Sent with `seq: 0`. `lastSeq` is the highest server `seq` the client
 * processed; the gateway replays everything after it, then sends
 * `session.ready{resumed:true}`.
 */
export const SessionResume = envelope(
  "session.resume",
  z.object({
    resumeToken: z.string().min(1),
    lastSeq: Seq,
  }),
);

/** Typed instruction (FR-05). Treated exactly like a final transcript. */
export const TextInput = envelope(
  "text.input",
  z.object({
    utteranceId: Id,
    text: z.string().min(1).max(4000),
  }),
);

/**
 * Microphone / VAD control (FR-02, FR-03). `vad.start` while the agent is
 * speaking or acting is a barge-in signal. Audio itself is sent as `AUDIO_IN`
 * binary frames tagged with the same numeric `streamId`.
 */
export const AudioControl = envelope(
  "audio.control",
  z.object({
    event: z.enum(["vad.start", "vad.end", "mute", "unmute"]),
    utteranceId: Id.optional(),
    /** `streamId` of the `AUDIO_IN` binary frames belonging to this utterance. */
    streamId: z.number().int().nonnegative().optional(),
    /** Client-side VAD timestamp of the speech edge. */
    at: Timestamp,
  }),
);

/** Accessibility observation: full snapshot or diff. */
export const ObservationAx = envelope(
  "observation.ax",
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("snapshot"), snapshot: AXSnapshot, requestId: Id.optional() }),
    z.object({ kind: z.literal("diff"), diff: AXDiff, requestId: Id.optional() }),
  ]),
);

/** DOM observation relayed from the browser extension. */
export const ObservationDom = envelope(
  "observation.dom",
  z.object({
    snapshot: DomSnapshot,
    requestId: Id.optional(),
  }),
);

/** Metadata for the next `VIDEO_JPEG` binary frame (sent immediately before it). */
export const ObservationFrameMeta = envelope("observation.frame.meta", z.object({ frame: FrameMeta }));

/** The screen settled (FR-08), either after an action or spontaneously. */
export const ObservationSettled = envelope(
  "observation.settled",
  z.object({
    actionId: Id.optional(),
    settledAt: Timestamp,
    /** Time from the triggering change (or action dispatch) to settled. */
    durationMs: z.number().nonnegative(),
    signal: SettleSignal,
    /** Snapshot id that reflects the settled state, if one was sent. */
    snapshotId: Id.optional(),
  }),
);

/** Exactly one terminal result per `action.request`. */
export const ActionResult = envelope("action.result", ActionResultBody);

/** The user moved the mouse or used the keyboard (FR-13); the client has already halted input. */
export const UserTakeover = envelope(
  "user.takeover",
  z.object({
    source: z.enum(["mouse", "keyboard"]),
    at: Timestamp,
    /** Measured physical-input to agent-input-halted latency (NFR-04). */
    haltLatencyMs: z.number().nonnegative().optional(),
  }),
);

/** The user hands control back to the agent. */
export const UserResume = envelope("user.resume", z.object({ at: Timestamp }));

/** The user ended the session (FR-01). */
export const UserStop = envelope(
  "user.stop",
  z.object({
    source: z.enum(["button", "escape_twice", "hotkey", "voice", "menu"]),
    at: Timestamp,
  }),
);

/** The user's answer to a confirmation pause (FR-14) given on the client. */
export const ConfirmationResponse = envelope(
  "confirmation.response",
  z.object({
    actionId: Id,
    approved: z.boolean(),
    via: z.enum(["click", "key", "countdown_elapsed", "voice"]),
  }),
);

/** The user's decision after an `injection.alert` (continue despite the suspicious text, or stop). */
export const InjectionResponse = envelope(
  "injection.response",
  z.object({
    alertId: Id,
    proceed: z.boolean(),
    via: z.enum(["click", "key", "voice"]),
  }),
);

/** List the caller's recipes. */
export const RecipeList = envelope("recipe.list", z.object({ requestId: Id }));

/** Save the current (or a given) session's completed task as a recipe (FR-16). */
export const RecipeSave = envelope(
  "recipe.save",
  z.object({
    requestId: Id,
    name: z.string().min(1).max(120),
    description: z.string().max(1000).optional(),
    /** Defaults to the current session. */
    sessionId: Id.optional(),
    /** Parameters to extract; when omitted the recipes service proposes them. */
    params: z.array(RecipeParam).optional(),
  }),
);

/** Run a recipe by id or by name. */
export const RecipeRun = envelope(
  "recipe.run",
  z
    .object({
      requestId: Id,
      recipeId: Id.optional(),
      name: z.string().min(1).optional(),
      args: RecipeArgs.default({}),
    })
    .refine((p) => p.recipeId !== undefined || p.name !== undefined, { message: "recipeId or name required" }),
);

/** Delete a recipe. */
export const RecipeDelete = envelope("recipe.delete", z.object({ requestId: Id, recipeId: Id }));

/** Switch between acting and teaching (FR-15). */
export const ModeSet = envelope("mode.set", z.object({ mode: SessionMode }));

/** Change the session locale mid-session (FR-04). */
export const LocaleSet = envelope("locale.set", z.object({ locale: Locale }));

/** Every client -> gateway message (discriminator: `type`). */
export const ClientMessage = z.discriminatedUnion("type", [
  SessionStart,
  SessionResume,
  TextInput,
  AudioControl,
  ObservationAx,
  ObservationDom,
  ObservationFrameMeta,
  ObservationSettled,
  ActionResult,
  UserTakeover,
  UserResume,
  UserStop,
  ConfirmationResponse,
  InjectionResponse,
  RecipeList,
  RecipeSave,
  RecipeRun,
  RecipeDelete,
  ModeSet,
  LocaleSet,
]);
export type ClientMessage = z.infer<typeof ClientMessage>;
/** Input shape (defaults not applied) of {@link ClientMessage}. */
export type ClientMessageInput = z.input<typeof ClientMessage>;
export type ClientMessageType = ClientMessage["type"];
/** Narrow {@link ClientMessage} by type. */
export type ClientMessageOf<T extends ClientMessageType> = Extract<ClientMessage, { type: T }>;
/** Payload of a client message type. */
export type ClientPayload<T extends ClientMessageType> = ClientMessageOf<T>["payload"];
/** Payload input shape (defaults optional) of a client message type. */
export type ClientPayloadInput<T extends ClientMessageType> = Extract<ClientMessageInput, { type: T }>["payload"];

/** All client message type names. */
export const CLIENT_MESSAGE_TYPES = [
  "session.start",
  "session.resume",
  "text.input",
  "audio.control",
  "observation.ax",
  "observation.dom",
  "observation.frame.meta",
  "observation.settled",
  "action.result",
  "user.takeover",
  "user.resume",
  "user.stop",
  "confirmation.response",
  "injection.response",
  "recipe.list",
  "recipe.save",
  "recipe.run",
  "recipe.delete",
  "mode.set",
  "locale.set",
] as const satisfies readonly ClientMessageType[];
