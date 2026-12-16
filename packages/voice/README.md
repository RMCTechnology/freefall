# @freefall/voice

Server-side real-time voice pipeline for Freefall (BRD FR-02, FR-03, FR-04, FR-12, NFR-01).
It implements the `VoiceSession` port from `@freefall/protocol`.

```
mic PCM16 16 kHz ─▶ EnergyZcrClassifier ─▶ Endpointer ─▶ TurnManager ─▶ SttProvider (one stream per utterance, 300 ms pre-roll)
                    (adaptive noise floor)  (onset 40 ms,      │            │
                                             end 280 ms)       │            └▶ partial / final ─▶ LanguageTracker (EN/TR) + StablePrefixTracker
                     EchoSuppressionGate ◀── agent playback ◀──┘
agent text ─▶ SentenceChunker (first clause first) ─▶ TtsProvider ─▶ SpeechPlayer ─▶ AUDIO_OUT PCM16 24 kHz frames (paced, cancellable)
```

## Using it from agent-core / the gateway

```ts
import { createVoiceSessionFactory, registerVoiceProviders } from "@freefall/voice";

registerVoiceProviders(modelRegistry);                 // ModelRegistry from @freefall/providers
const createVoice = createVoiceSessionFactory({ registry: modelRegistry });
// AgentDependencies.createVoice = createVoice
```

The session sends `transcript.partial`, `transcript.final`, `agent.say`, `agent.say.cancel` and the
AUDIO_OUT frames itself. Agent-core consumes `session.events` (`VoiceEvent`), calls `speak()` /
`cancelSpeech()`, and calls `setActing(true|false)` around action execution so speech during actions is
flagged as a barge-in. `speech_start.bargeIn` marks barge-ins; interruptible agent speech is cancelled
automatically. `transcript.partial.stablePrefix` is the part of the partial the planner may act on early.
An utterance can end with no `transcript.final` when nothing was recognised (noise); do not block on it.

## Providers

| Kind | `ModelRef.provider` | Adapter | Credentials / endpoint (env) |
| --- | --- | --- | --- |
| STT | `openai` | Realtime API transcription session (WebSocket) | `OPENAI_API_KEY` |
| STT | `deepgram` | `/v1/listen` live (WebSocket) | `DEEPGRAM_API_KEY` |
| STT | `google` / `gemini` | Gemini Live `BidiGenerateContent` (WebSocket); Vertex AI regional URL via `ModelRef.endpoint` | `GEMINI_API_KEY` or `GOOGLE_API_KEY`, or `GOOGLE_ACCESS_TOKEN` |
| STT | `rmc` | RMC speech pipeline (AkilliArama / CCAgent stack) | `RMC_STT_URL`, optional `RMC_SPEECH_TOKEN` |
| TTS | `openai` | `/v1/audio/speech`, `response_format: pcm` (streamed) | `OPENAI_API_KEY` |
| TTS | `google` | Cloud Text-to-Speech `text:synthesize`, LINEAR16 24 kHz | `GOOGLE_TTS_API_KEY` / `GOOGLE_API_KEY` or `GOOGLE_ACCESS_TOKEN` |
| TTS | `elevenlabs` | ElevenLabs-compatible `/v1/text-to-speech/{voice}/stream?output_format=pcm_24000` | `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID` |
| TTS | `rmc` | RMC speech pipeline (WebSocket) | `RMC_TTS_URL`, optional `RMC_SPEECH_TOKEN` |

`ModelRef.apiKeyEnv` overrides the key variable; `ModelRef.endpoint` overrides the URL (EU / on-prem).
Google Cloud Speech-to-Text v2 streaming is gRPC-only, so Google streaming recognition goes through Gemini Live.

### RMC pipeline wire protocol

STT (`RMC_STT_URL`): client sends `{"type":"start","sampleRate":16000,"encoding":"pcm16le","channels":1,"language":"auto|en|tr","hints"?:[],"model"?:""}`,
waits for `{"type":"ready"}`, streams binary PCM16LE frames, then `{"type":"stop"}`. Server sends
`{"type":"partial","text","lang"?}`, `{"type":"final","text","lang","confidence"?}`, optional
`{"type":"speech_start|speech_end","at"}` and `{"type":"error","code","message"}`.

TTS (`RMC_TTS_URL`): client sends `{"type":"synthesize","text","lang","voice"?,"sampleRate":24000,"encoding":"pcm16le"}`;
server streams binary PCM16LE 24 kHz chunks and ends with `{"type":"done"}` (or `{"type":"error",...}`);
the client sends `{"type":"cancel"}` on barge-in.

## Tuning defaults

| Setting | Default | Where |
| --- | --- | --- |
| Onset confirmation | 40 ms (100 ms while agent audio is audible) | `EndpointerOptions.minSpeechMs` / `bargeInMinSpeechMs` |
| End-of-phrase silence | 280 ms (+400 ms when the partial ends mid-sentence) | `endOfPhraseMs`, `TurnManagerOptions.incompleteExtensionMs` |
| Echo suppression | +12 dB, 250 ms tail | `EchoGateOptions` |
| Pre-roll to STT | 300 ms | `TurnManagerOptions.preRollMs` |
| TTS send lead | 1000 ms ahead of playback, 40 ms frames | `SpeechPlayerOptions` |

Audio and transcripts are processed in memory only; nothing is persisted (NFR-07).
