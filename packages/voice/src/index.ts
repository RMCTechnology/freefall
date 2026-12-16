/**
 * @freefall/voice
 *
 * Server-side real-time voice pipeline (FR-02, FR-03, FR-04, FR-12, NFR-01):
 *
 * - VAD: energy + zero-crossing classifier with adaptive noise floor
 *   ({@link EnergyZcrClassifier}, pluggable {@link FrameClassifier}),
 *   endpointing with configurable silence ({@link Endpointer}), and an
 *   echo-suppression gate driven by agent playback ({@link EchoSuppressionGate}).
 * - {@link TurnManager}: speechStart, partialTranscript (with stable prefix),
 *   finalTranscript, bargeIn, endOfTurn, languageChange.
 * - EN/TR language detection and session tracking ({@link detectLanguage},
 *   {@link LanguageTracker}).
 * - Streaming STT adapters (OpenAI Realtime, Deepgram, Gemini Live, RMC
 *   pipeline) and TTS adapters (OpenAI, Google, ElevenLabs-compatible, RMC
 *   pipeline) implementing the `SttProvider` / `TtsProvider` ports.
 * - {@link SpeechPlayer}: clause-first chunked, paced, instantly cancellable TTS.
 * - {@link RealtimeVoiceSession} / {@link createVoiceSessionFactory}: the
 *   `VoiceSession` port used by agent-core (`AgentDependencies.createVoice`).
 *
 * Audio is processed in memory only and never persisted (NFR-07).
 */

/** Package identifier, useful for diagnostics and telemetry resource attributes. */
export const PACKAGE_NAME = "@freefall/voice" as const;

export * from "./audio/pcm.ts";
export * from "./audio/synthetic.ts";
export * from "./errors.ts";
export * from "./lang/detector.ts";
export * from "./vad/classifier.ts";
export * from "./vad/endpointer.ts";
export * from "./vad/echo-gate.ts";
export * from "./turn/stable-prefix.ts";
export * from "./turn/turn-manager.ts";
export * from "./stt/ws-stream.ts";
export * from "./stt/openai-realtime.ts";
export * from "./stt/deepgram.ts";
export * from "./stt/gemini-live.ts";
export * from "./stt/rmc-pipeline.ts";
export * from "./tts/chunker.ts";
export * from "./tts/http.ts";
export * from "./tts/adapters.ts";
export * from "./tts/player.ts";
export * from "./session.ts";
export * from "./providers.ts";
export { AsyncQueue } from "./util/async-queue.ts";
export { TypedEmitter, type Listener } from "./util/emitter.ts";
export { abortableSleep } from "./util/abort.ts";
