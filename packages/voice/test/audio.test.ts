import { describe, expect, it } from "vitest";
import {
  ByteFramer,
  concatBytes,
  levelDbfs,
  parseWav,
  Pcm16Aligner,
  pcm16Bytes,
  pcm16ToSamples,
  resampleLinear,
  samplesToPcm16,
  wavToPcm16Mono,
  zeroCrossingRate,
} from "../src/audio/pcm.ts";
import { concatSamples, mixSamples, silence, sine, speechLike, toPcmFrames, whiteNoise } from "../src/audio/synthetic.ts";

function wav(samples: Int16Array, sampleRate: number, channels = 1): Uint8Array {
  const data = samplesToPcm16(samples);
  const out = new Uint8Array(44 + data.byteLength);
  const v = new DataView(out.buffer);
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF");
  v.setUint32(4, 36 + data.byteLength, true);
  w(8, "WAVE");
  w(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, channels, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2 * channels, true);
  v.setUint16(32, 2 * channels, true);
  v.setUint16(34, 16, true);
  w(36, "data");
  v.setUint32(40, data.byteLength, true);
  out.set(data, 44);
  return out;
}

describe("pcm helpers", () => {
  it("round-trips samples through PCM16LE bytes", () => {
    const s = new Int16Array([0, 1, -1, 32767, -32768, 1234]);
    const bytes = samplesToPcm16(s);
    expect(bytes[2]).toBe(1);
    expect(bytes[3]).toBe(0);
    expect([...pcm16ToSamples(bytes)]).toEqual([...s]);
  });

  it("measures level and zero-crossing rate", () => {
    expect(levelDbfs(silence(20))).toBe(-120);
    const tone = sine(1000, 100, { amplitude: 0.5 });
    expect(levelDbfs(tone)).toBeCloseTo(20 * Math.log10(0.5 / Math.SQRT2), 0);
    expect(zeroCrossingRate(tone)).toBeCloseTo(2000 / 16000, 2);
    expect(zeroCrossingRate(whiteNoise(100))).toBeGreaterThan(0.4);
    expect(zeroCrossingRate(speechLike(400))).toBeLessThan(0.2);
  });

  it("frames byte streams and carries odd bytes", () => {
    const framer = new ByteFramer(4);
    expect(framer.push(new Uint8Array([1, 2, 3]))).toEqual([]);
    expect(framer.push(new Uint8Array([4, 5, 6, 7, 8, 9]))).toEqual([new Uint8Array([1, 2, 3, 4]), new Uint8Array([5, 6, 7, 8])]);
    expect(framer.flush()).toEqual(new Uint8Array([9]));
    const aligner = new Pcm16Aligner();
    expect(aligner.push(new Uint8Array([1, 2, 3])).byteLength).toBe(2);
    expect([...aligner.push(new Uint8Array([4, 5]))]).toEqual([3, 4]);
    expect(pcm16Bytes(20, 16000)).toBe(640);
    expect(concatBytes([new Uint8Array([1]), new Uint8Array([2, 3])])).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("resamples 16 kHz to 24 kHz preserving duration and pitch", () => {
    const tone = sine(500, 100);
    const up = resampleLinear(tone, 16000, 24000);
    expect(up.length).toBe(2400);
    expect(zeroCrossingRate(up)).toBeCloseTo(1000 / 24000, 2);
  });

  it("parses WAV and converts to mono 24 kHz", () => {
    const tone = sine(440, 50, { sampleRate: 16000 });
    const parsed = parseWav(wav(tone, 16000));
    expect(parsed).toMatchObject({ sampleRate: 16000, channels: 1, bitsPerSample: 16 });
    const pcm = wavToPcm16Mono(parsed!, 24000);
    expect(pcm.byteLength).toBe(1200 * 2);
    expect(parseWav(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]))).toBeUndefined();
    const stereo = new Int16Array([100, 300, -100, -300]);
    const mono = pcm16ToSamples(wavToPcm16Mono(parseWav(wav(stereo, 24000, 2))!, 24000));
    expect([...mono]).toEqual([200, -200]);
  });

  it("generators are deterministic and composable", () => {
    expect(whiteNoise(20, { seed: 7 })).toEqual(whiteNoise(20, { seed: 7 }));
    const joined = concatSamples(silence(20), sine(100, 20));
    expect(joined.length).toBe(640);
    expect(mixSamples(new Int16Array([30000]), new Int16Array([30000, 5]))).toEqual(new Int16Array([32767, 5]));
    expect(toPcmFrames(silence(50)).map((f) => f.byteLength)).toEqual([640, 640, 320]);
  });
});
