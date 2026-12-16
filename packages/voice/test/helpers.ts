/** Shared test doubles: virtual clock, scripted STT/TTS providers, recording outbound channel. */
import type {
  Lang,
  Locale,
  MediaFrame,
  OutboundChannel,
  ServerMessageType,
  ServerPayloadInput,
  SttEvent,
  SttProvider,
  SttStream,
  TtsProvider,
} from "@freefall/protocol";
import { AsyncQueue } from "../src/util/async-queue.ts";
import { toPcmFrames } from "../src/audio/synthetic.ts";

/** Manually advanced clock. */
export class VirtualClock {
  t: number;
  constructor(start = 1_000_000) {
    this.t = start;
  }
  now(): number {
    return this.t;
  }
  advance(ms: number): number {
    this.t += ms;
    return this.t;
  }
}

/** Let pending promise callbacks / async iterators run. */
export async function flush(rounds = 5): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((r) => setImmediate(r));
}

/** Push samples into `sink` as 20 ms frames, advancing the clock per frame. */
export function feed(sink: (pcm: Uint8Array, at: number) => void, samples: Int16Array, clock: VirtualClock, frameMs = 20): void {
  for (const frame of toPcmFrames(samples, frameMs)) sink(frame, clock.advance(frameMs));
}

export interface ScriptedUtterance {
  partials?: string[];
  final: string;
  lang?: Lang;
  confidence?: number;
}

export class ScriptedSttStream implements SttStream {
  readonly queue = new AsyncQueue<SttEvent>();
  readonly events: AsyncIterable<SttEvent> = this.queue;
  bytes = 0;
  ended = false;
  aborted = false;
  #partialIndex = 0;

  constructor(
    readonly script: ScriptedUtterance,
    readonly locale: Locale,
    readonly bytesPerPartial: number,
  ) {}

  write(pcm: Uint8Array): void {
    if (this.ended || this.aborted) return;
    this.bytes += pcm.byteLength;
    const partials = this.script.partials ?? [];
    while (this.#partialIndex < partials.length && this.bytes >= (this.#partialIndex + 1) * this.bytesPerPartial) {
      this.queue.push({ type: "partial", text: partials[this.#partialIndex++] as string });
    }
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    const final: SttEvent = { type: "final", text: this.script.final, lang: this.script.lang ?? (this.locale === "tr" ? "tr" : "en") };
    if (this.script.confidence !== undefined) final.confidence = this.script.confidence;
    queueMicrotask(() => {
      this.queue.push(final);
      this.queue.close();
    });
  }

  abort(): void {
    this.aborted = true;
    this.queue.close();
  }
}

/** STT provider replaying scripted utterances in order (last one repeats). */
export class ScriptedSttProvider implements SttProvider {
  readonly provider = "scripted";
  supportsAutoLanguage = true;
  readonly streams: ScriptedSttStream[] = [];
  readonly opened: Locale[] = [];
  failOpen = false;
  constructor(
    readonly script: ScriptedUtterance[],
    readonly bytesPerPartial = 6400,
  ) {}

  async open(options: { locale: Locale; sampleRate: 16_000 }): Promise<SttStream> {
    this.opened.push(options.locale);
    if (this.failOpen) throw new Error("connect failed");
    const s = this.script[Math.min(this.streams.length, this.script.length - 1)] ?? { final: "" };
    const stream = new ScriptedSttStream(s, options.locale, this.bytesPerPartial);
    this.streams.push(stream);
    return stream;
  }
}

/** TTS that yields `chunkMs` chunks of a constant tone per text, optionally with delays. */
export class FakeTtsProvider implements TtsProvider {
  readonly provider = "fake-tts";
  readonly calls: { text: string; lang: Lang; voice?: string; at: number }[] = [];
  readonly signals: AbortSignal[] = [];
  constructor(
    readonly options: { msPerChar?: number; chunkMs?: number; delayMs?: number; failOn?: string; never?: boolean } = {},
  ) {}

  async *synthesize(text: string, options: { lang: Lang; voice?: string; sampleRate: 24_000 }, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
    const call: { text: string; lang: Lang; voice?: string; at: number } = { text, lang: options.lang, at: Date.now() };
    if (options.voice) call.voice = options.voice;
    this.calls.push(call);
    if (signal) this.signals.push(signal);
    if (this.options.failOn && text.includes(this.options.failOn)) throw new Error("synthesis failed");
    const totalMs = text.length * (this.options.msPerChar ?? 10);
    const chunkMs = this.options.chunkMs ?? 100;
    for (let ms = 0; ms < totalMs; ms += chunkMs) {
      if (this.options.delayMs) await new Promise((r) => setTimeout(r, this.options.delayMs));
      if (this.options.never) await new Promise<void>((r) => signal?.addEventListener("abort", () => r(), { once: true }));
      if (signal?.aborted) return;
      const n = Math.round((Math.min(chunkMs, totalMs - ms) * 24_000) / 1000);
      const bytes = new Uint8Array(n * 2);
      bytes.fill(1);
      yield bytes;
    }
  }
}

export type SentMessage = { [T in ServerMessageType]: { type: T; payload: ServerPayloadInput<T> } }[ServerMessageType];

/** Outbound channel that records everything. */
export class RecordingChannel implements OutboundChannel {
  readonly messages: SentMessage[] = [];
  readonly media: (Omit<MediaFrame, "flags"> & { flags?: number })[] = [];
  send<T extends ServerMessageType>(type: T, payload: ServerPayloadInput<T>): void {
    this.messages.push({ type, payload } as SentMessage);
  }
  sendMedia(frame: Omit<MediaFrame, "flags"> & { flags?: number }): void {
    this.media.push(frame);
  }
  ofType<T extends ServerMessageType>(type: T): ServerPayloadInput<T>[] {
    return this.messages.filter((m) => m.type === type).map((m) => m.payload as ServerPayloadInput<T>);
  }
}
