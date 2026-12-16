/**
 * Scripted speech-to-text for simulated speech.
 *
 * The simulated client sends synthetic audio, which no recogniser can
 * transcribe. Instead, the words the simulated user "says" are queued here
 * just before the audio is sent, and the gateway's voice pipeline (configured
 * with this provider as its mock STT) returns them as the transcript of the
 * next utterance it opens.
 */
import type { Lang, Locale, SttProvider, SttStream } from "@freefall/protocol";
import { MockSttProvider } from "@freefall/providers";

/** One thing the simulated user is about to say. */
export interface ScriptedUtterance {
  text: string;
  lang?: Lang;
  confidence?: number;
}

/** An STT provider whose transcripts are scripted utterance by utterance. */
export class ScriptedSttProvider implements SttProvider {
  readonly provider = "mock";
  /** Locales passed to `open()`, for assertions. */
  readonly opened: Locale[] = [];
  readonly #queue: ScriptedUtterance[] = [];
  readonly #partials: boolean;

  constructor(options: { partials?: boolean } = {}) {
    this.#partials = options.partials ?? true;
  }

  /** Queue the transcript of the next utterance. Call before the audio is sent. */
  expect(utterance: ScriptedUtterance): void {
    this.#queue.push(utterance);
  }

  /** Utterances queued but not yet consumed by the voice pipeline. */
  get pending(): number {
    return this.#queue.length;
  }

  open(options: { locale: Locale; sampleRate: 16_000; hints?: string[] }): Promise<SttStream> {
    this.opened.push(options.locale);
    // An utterance nobody scripted (noise) transcribes to nothing.
    const utterance = this.#queue.shift() ?? { text: "" };
    return new MockSttProvider({ utterances: [utterance], partials: this.#partials }).open(options);
  }
}
