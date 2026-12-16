/**
 * Binding numeric targets and defaults derived from the BRD's non-functional
 * requirements. Services read these instead of hard-coding numbers.
 */
import { AUDIO_IN_FORMAT, AUDIO_OUT_FORMAT, MAX_BINARY_FRAME_BYTES } from "./binary.ts";
import type { SessionLimits } from "./server-messages.ts";

/** NFR-01: voice end-of-phrase to first action. */
export const VOICE_TO_FIRST_ACTION_P50_MS = 800;
export const VOICE_TO_FIRST_ACTION_P95_MS = 2000;
/** NFR-02: action to next action on a settled screen (AX-driven). */
export const ACTION_TO_ACTION_P50_MS = 300;
/** NFR-03: maximum UI actions per minute. */
export const MAX_ACTIONS_PER_MINUTE = 300;
/** NFR-04: user takeover stops agent input within this time (client-local). */
export const TAKEOVER_STOP_MS = 50;
/** FR-03: barge-in updates or cancels the current plan within this time. */
export const BARGE_IN_MS = 500;
/** NFR-06: automatic reconnect of the stream within this time. */
export const RECONNECT_TARGET_MS = 2000;
/** How long the gateway keeps a dropped session resumable. */
export const RESUME_WINDOW_MS = 30_000;
/** NFR-05: screen stream bitrate cap. */
export const MAX_VIDEO_KBPS = 2000;
/** FR-07: frame-rate bounds for the fallback stream. */
export const MIN_FPS = 2;
export const MAX_FPS = 10;
/** FR-08: default settle detection parameters (client). */
export const SETTLE_QUIET_MS = 120;
export const SETTLE_TIMEOUT_MS = 3000;
/** Default per-action client timeout. */
export const DEFAULT_ACTION_TIMEOUT_MS = 10_000;
/** Session ends after this long without speech, text or actions. */
export const IDLE_TIMEOUT_MS = 10 * 60_000;
/** Active-minute metering: a minute counts as active if any activity happened in it (FR-19). */
export const METERING_GRANULARITY_MS = 60_000;

/**
 * Per-hop latency budget (ms) for the p50 voice-to-first-action path
 * (NFR-01, 800 ms). Sum must not exceed {@link VOICE_TO_FIRST_ACTION_P50_MS}.
 */
export const LATENCY_BUDGET_MS = {
  /** VAD end-of-phrase detection (client hangover). */
  endpointing: 150,
  /** Final transcript after end of speech (streaming STT). */
  sttFinal: 150,
  /** Planner first tool call (fast-first-token model, prompt cached, perception precomputed). */
  plannerFirstAction: 350,
  /** Guard check (small in-region or on-device model / rules fast-path). */
  guard: 60,
  /** Gateway -> client network + client dispatch to AX/CGEvent. */
  dispatch: 60,
  /** Slack. */
  margin: 30,
} as const;

/** Default limits sent in `session.ready`. */
export const DEFAULT_SESSION_LIMITS: SessionLimits = {
  minFps: MIN_FPS,
  maxFps: MAX_FPS,
  maxVideoKbps: MAX_VIDEO_KBPS,
  maxBinaryFrameBytes: MAX_BINARY_FRAME_BYTES,
  maxActionsPerMinute: MAX_ACTIONS_PER_MINUTE,
  resumeWindowMs: RESUME_WINDOW_MS,
  audioIn: { ...AUDIO_IN_FORMAT },
  audioOut: { ...AUDIO_OUT_FORMAT },
};
