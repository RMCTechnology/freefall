/**
 * Deterministic synthetic audio generators (sine, noise, silence and a
 * speech-like voiced signal) for VAD, endpointing and barge-in timing tests.
 * Exported so other packages can drive the voice pipeline in their own tests.
 */
import { MIC_SAMPLE_RATE, samplesToPcm16 } from "./pcm.ts";

/** Common generator options. `amplitude` is a fraction of full scale (0..1). */
export interface SynthOptions {
  sampleRate?: number;
  amplitude?: number;
}

function sampleCount(ms: number, sampleRate: number): number {
  return Math.max(0, Math.round((ms * sampleRate) / 1000));
}

function clip(v: number): number {
  return Math.max(-32768, Math.min(32767, Math.round(v)));
}

/** Seeded PRNG (mulberry32) returning floats in [0, 1). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Digital silence. */
export function silence(ms: number, options: Pick<SynthOptions, "sampleRate"> = {}): Int16Array {
  return new Int16Array(sampleCount(ms, options.sampleRate ?? MIC_SAMPLE_RATE));
}

/** Pure tone. */
export function sine(freqHz: number, ms: number, options: SynthOptions = {}): Int16Array {
  const rate = options.sampleRate ?? MIC_SAMPLE_RATE;
  const amp = (options.amplitude ?? 0.3) * 32767;
  const n = sampleCount(ms, rate);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = clip(amp * Math.sin((2 * Math.PI * freqHz * i) / rate));
  return out;
}

/** Uniform white noise (broadband, high zero-crossing rate). */
export function whiteNoise(ms: number, options: SynthOptions & { seed?: number } = {}): Int16Array {
  const rate = options.sampleRate ?? MIC_SAMPLE_RATE;
  const amp = (options.amplitude ?? 0.05) * 32767;
  const rand = seededRandom(options.seed ?? 1);
  const n = sampleCount(ms, rate);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = clip(amp * (rand() * 2 - 1));
  return out;
}

/**
 * Speech-like voiced signal: a harmonic series on a slowly gliding pitch,
 * amplitude-modulated into syllables (`syllableHz`) with short low-energy
 * gaps between them, like connected speech. Low zero-crossing rate.
 */
export function speechLike(
  ms: number,
  options: SynthOptions & { f0?: number; syllableHz?: number; gapFraction?: number } = {},
): Int16Array {
  const rate = options.sampleRate ?? MIC_SAMPLE_RATE;
  const amp = (options.amplitude ?? 0.3) * 32767;
  const f0 = options.f0 ?? 140;
  const syllableHz = options.syllableHz ?? 4;
  const gap = options.gapFraction ?? 0.25;
  const n = sampleCount(ms, rate);
  const out = new Int16Array(n);
  const harmonics = [1, 0.6, 0.45, 0.3, 0.2, 0.12];
  const norm = harmonics.reduce((a, b) => a + b, 0);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const pitch = f0 * (1 + 0.08 * Math.sin(2 * Math.PI * 1.3 * t));
    phase += (2 * Math.PI * pitch) / rate;
    let v = 0;
    for (let h = 0; h < harmonics.length; h++) v += (harmonics[h] ?? 0) * Math.sin((h + 1) * phase);
    const cycle = (t * syllableHz) % 1;
    // Syllable envelope: raised sine over (1 - gap) of the cycle, near-silent gap after.
    const env = cycle < 1 - gap ? Math.sin((Math.PI * cycle) / (1 - gap)) ** 0.6 : 0.02;
    out[i] = clip((amp * env * v) / norm);
  }
  return out;
}

/** Concatenate sample arrays. */
export function concatSamples(...parts: Int16Array[]): Int16Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Int16Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/** Sample-wise sum (clipped); the result has the length of the longer input. */
export function mixSamples(a: Int16Array, b: Int16Array): Int16Array {
  const out = new Int16Array(Math.max(a.length, b.length));
  for (let i = 0; i < out.length; i++) out[i] = clip((a[i] ?? 0) + (b[i] ?? 0));
  return out;
}

/** Split samples into PCM16LE frames of `frameMs` (last partial frame is kept). */
export function toPcmFrames(samples: Int16Array, frameMs = 20, sampleRate = MIC_SAMPLE_RATE): Uint8Array[] {
  const per = sampleCount(frameMs, sampleRate);
  const frames: Uint8Array[] = [];
  for (let i = 0; i < samples.length; i += per) frames.push(samplesToPcm16(samples.subarray(i, i + per)));
  return frames;
}
