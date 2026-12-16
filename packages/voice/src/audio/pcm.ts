/**
 * PCM16 little-endian mono helpers. All audio in the pipeline is processed in
 * memory only and never persisted (NFR-07).
 */
import { AUDIO_IN_FORMAT, AUDIO_OUT_FORMAT } from "@freefall/protocol";

/** Microphone sample rate (client -> gateway). */
export const MIC_SAMPLE_RATE = AUDIO_IN_FORMAT.sampleRate;
/** Agent speech sample rate (gateway -> client). */
export const SPEAKER_SAMPLE_RATE = AUDIO_OUT_FORMAT.sampleRate;
/** Level reported for digital silence. */
export const SILENCE_DBFS = -120;

/** Decode PCM16LE bytes into samples (a trailing odd byte is ignored). */
export function pcm16ToSamples(bytes: Uint8Array): Int16Array {
  const count = bytes.byteLength >> 1;
  const out = new Int16Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, count * 2);
  for (let i = 0; i < count; i++) out[i] = view.getInt16(i * 2, true);
  return out;
}

/** Encode samples as PCM16LE bytes. */
export function samplesToPcm16(samples: Int16Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) view.setInt16(i * 2, samples[i] ?? 0, true);
  return out;
}

/** Number of bytes of PCM16 mono audio for `ms` milliseconds at `sampleRate`. */
export function pcm16Bytes(ms: number, sampleRate: number): number {
  return Math.round((sampleRate * ms) / 1000) * 2;
}

/** RMS level of the samples in dBFS (full scale = 0 dB), floored at {@link SILENCE_DBFS}. */
export function levelDbfs(samples: Int16Array): number {
  if (samples.length === 0) return SILENCE_DBFS;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = (samples[i] ?? 0) / 32768;
    sum += v * v;
  }
  const rms = Math.sqrt(sum / samples.length);
  if (rms <= 0) return SILENCE_DBFS;
  return Math.max(SILENCE_DBFS, 20 * Math.log10(rms));
}

/** Fraction of adjacent sample pairs whose sign differs (0..1). */
export function zeroCrossingRate(samples: Int16Array): number {
  if (samples.length < 2) return 0;
  let crossings = 0;
  let prev = samples[0] ?? 0;
  for (let i = 1; i < samples.length; i++) {
    const cur = samples[i] ?? 0;
    if ((prev >= 0 && cur < 0) || (prev < 0 && cur >= 0)) crossings++;
    prev = cur;
  }
  return crossings / (samples.length - 1);
}

/**
 * Linear-interpolation resampler. Adequate for speech between 16 and 24 kHz
 * (provider format adaptation); not intended for music.
 */
export function resampleLinear(samples: Int16Array, fromRate: number, toRate: number): Int16Array {
  if (fromRate === toRate || samples.length === 0) return samples;
  const outLength = Math.max(1, Math.round((samples.length * toRate) / fromRate));
  const out = new Int16Array(outLength);
  const ratio = fromRate / toRate;
  const last = samples.length - 1;
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx = Math.min(Math.floor(pos), last);
    const frac = pos - idx;
    const a = samples[idx] ?? 0;
    const b = samples[Math.min(idx + 1, last)] ?? a;
    out[i] = Math.round(a + (b - a) * frac);
  }
  return out;
}

/** Resample PCM16LE bytes. */
export function resamplePcm16(bytes: Uint8Array, fromRate: number, toRate: number): Uint8Array {
  if (fromRate === toRate) return bytes;
  return samplesToPcm16(resampleLinear(pcm16ToSamples(bytes), fromRate, toRate));
}

/** Concatenate byte arrays. */
export function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/**
 * Keeps PCM16 chunk boundaries on whole samples: network chunks may split a
 * sample across two reads; the odd byte is carried to the next chunk.
 */
export class Pcm16Aligner {
  #carry: number | undefined;

  /** Return the sample-aligned part of `chunk` (prefixed by any carried byte). */
  push(chunk: Uint8Array): Uint8Array {
    let data = chunk;
    if (this.#carry !== undefined) {
      data = new Uint8Array(chunk.byteLength + 1);
      data[0] = this.#carry;
      data.set(chunk, 1);
      this.#carry = undefined;
    }
    if (data.byteLength % 2 === 1) {
      this.#carry = data[data.byteLength - 1];
      data = data.subarray(0, data.byteLength - 1);
    }
    return data;
  }

  /** Drop any carried partial sample. */
  reset(): void {
    this.#carry = undefined;
  }
}

/** Re-chunks a byte stream into fixed-size frames. */
export class ByteFramer {
  readonly frameBytes: number;
  #buffer: Uint8Array = new Uint8Array(0);

  constructor(frameBytes: number) {
    if (!Number.isInteger(frameBytes) || frameBytes <= 0) throw new RangeError("frameBytes must be a positive integer");
    this.frameBytes = frameBytes;
  }

  /** Append bytes; returns every complete frame now available. */
  push(chunk: Uint8Array): Uint8Array[] {
    const data = this.#buffer.byteLength === 0 ? chunk : concatBytes([this.#buffer, chunk]);
    const frames: Uint8Array[] = [];
    let offset = 0;
    while (data.byteLength - offset >= this.frameBytes) {
      frames.push(data.slice(offset, offset + this.frameBytes));
      offset += this.frameBytes;
    }
    this.#buffer = data.slice(offset);
    return frames;
  }

  /** Remaining bytes (shorter than a frame), clearing the buffer. */
  flush(): Uint8Array {
    const rest = this.#buffer;
    this.#buffer = new Uint8Array(0);
    return rest;
  }

  /** Bytes currently buffered. */
  get pending(): number {
    return this.#buffer.byteLength;
  }
}

/** Base64-encode bytes (for JSON-based streaming APIs). */
export function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

/** Decode base64 into bytes. */
export function fromBase64(text: string): Uint8Array {
  const buf = Buffer.from(text, "base64");
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/** Parsed WAV (RIFF) PCM payload. */
export interface WavPcm {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  data: Uint8Array;
}

/**
 * Parse a RIFF/WAVE container holding uncompressed PCM. Returns `undefined`
 * when `bytes` is not a WAV file (callers then treat it as raw PCM).
 */
export function parseWav(bytes: Uint8Array): WavPcm | undefined {
  if (bytes.byteLength < 12) return undefined;
  const ascii = (o: number) => String.fromCharCode(bytes[o] ?? 0, bytes[o + 1] ?? 0, bytes[o + 2] ?? 0, bytes[o + 3] ?? 0);
  if (ascii(0) !== "RIFF" || ascii(8) !== "WAVE") return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  let fmt: { channels: number; sampleRate: number; bitsPerSample: number; format: number } | undefined;
  while (offset + 8 <= bytes.byteLength) {
    const id = ascii(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === "fmt " && body + 16 <= bytes.byteLength) {
      fmt = {
        format: view.getUint16(body, true),
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bitsPerSample: view.getUint16(body + 14, true),
      };
    } else if (id === "data") {
      if (!fmt) return undefined;
      if (fmt.format !== 1 && fmt.format !== 0xfffe) throw new Error(`unsupported WAV format ${fmt.format}`);
      const end = Math.min(bytes.byteLength, body + size);
      return { sampleRate: fmt.sampleRate, channels: fmt.channels, bitsPerSample: fmt.bitsPerSample, data: bytes.subarray(body, end) };
    }
    offset = body + size + (size % 2);
  }
  return undefined;
}

/**
 * Convert a WAV payload to PCM16LE mono at `targetRate` (down-mixing and
 * resampling as needed). Only 16-bit PCM is supported.
 */
export function wavToPcm16Mono(wav: WavPcm, targetRate: number): Uint8Array {
  if (wav.bitsPerSample !== 16) throw new Error(`unsupported WAV bit depth ${wav.bitsPerSample}`);
  let samples = pcm16ToSamples(wav.data);
  if (wav.channels > 1) {
    const frames = Math.floor(samples.length / wav.channels);
    const mono = new Int16Array(frames);
    for (let i = 0; i < frames; i++) {
      let sum = 0;
      for (let c = 0; c < wav.channels; c++) sum += samples[i * wav.channels + c] ?? 0;
      mono[i] = Math.round(sum / wav.channels);
    }
    samples = mono;
  }
  return samplesToPcm16(resampleLinear(samples, wav.sampleRate, targetRate));
}
