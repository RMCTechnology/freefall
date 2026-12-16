/**
 * Minimal baseline JPEG encoder for simulated screen frames.
 *
 * Each 8x8 block is encoded by its average colour only (DC coefficient, all
 * AC coefficients zero), which yields a valid baseline JFIF file that any
 * decoder and vision model accepts: a low-detail mosaic at 1/8 resolution,
 * enough to locate shapes on a canvas. Frames are generated in memory and
 * never written to disk (NFR-07).
 */
import type { Rgb } from "./types.ts";

/** Standard luminance DC code lengths (JPEG Annex K.3): categories 0..11. */
const DC_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
/** AC table with only EOB (0x00) and ZRL (0xF0); only EOB is ever emitted. */
const AC_BITS = [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const AC_VALUES = [0x00, 0xf0];

/** Canonical Huffman codes for a (bits, values) table: symbol -> [code, length]. */
function huffmanCodes(bits: readonly number[], values: readonly number[]): Map<number, [number, number]> {
  const codes = new Map<number, [number, number]>();
  let code = 0;
  let k = 0;
  for (let length = 1; length <= 16; length++) {
    for (let i = 0; i < (bits[length - 1] ?? 0); i++) {
      codes.set(values[k++] as number, [code, length]);
      code++;
    }
    code <<= 1;
  }
  return codes;
}

const DC_CODES = huffmanCodes(DC_BITS, DC_VALUES);
const AC_CODES = huffmanCodes(AC_BITS, AC_VALUES);

class BitWriter {
  readonly bytes: number[] = [];
  #buffer = 0;
  #count = 0;

  write(value: number, length: number): void {
    for (let i = length - 1; i >= 0; i--) {
      this.#buffer = (this.#buffer << 1) | ((value >> i) & 1);
      this.#count++;
      if (this.#count === 8) this.#flushByte();
    }
  }

  #flushByte(): void {
    this.bytes.push(this.#buffer);
    if (this.#buffer === 0xff) this.bytes.push(0x00); // Byte stuffing.
    this.#buffer = 0;
    this.#count = 0;
  }

  /** Pad the last byte with 1-bits. */
  finish(): void {
    if (this.#count > 0) this.write((1 << (8 - this.#count)) - 1, 8 - this.#count);
  }
}

function category(value: number): number {
  let v = Math.abs(value);
  let n = 0;
  while (v > 0) {
    n++;
    v >>= 1;
  }
  return n;
}

function segment(marker: number, payload: readonly number[]): number[] {
  const length = payload.length + 2;
  return [0xff, marker, (length >> 8) & 0xff, length & 0xff, ...payload];
}

/**
 * Encode an image as a baseline JPEG.
 *
 * @param width  Image width in pixels (rounded down to a multiple of 8).
 * @param height Image height in pixels (rounded down to a multiple of 8).
 * @param pixel  Colour of a pixel.
 */
export function encodeJpeg(width: number, height: number, pixel: (x: number, y: number) => Rgb): Uint8Array {
  const w = Math.max(8, Math.floor(width / 8) * 8);
  const h = Math.max(8, Math.floor(height / 8) * 8);
  const header: number[] = [0xff, 0xd8];
  header.push(...segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0]));
  header.push(...segment(0xdb, [0x00, ...new Array<number>(64).fill(1)]));
  header.push(...segment(0xc0, [8, (h >> 8) & 0xff, h & 0xff, (w >> 8) & 0xff, w & 0xff, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]));
  header.push(...segment(0xc4, [0x00, ...DC_BITS, ...DC_VALUES, 0x10, ...AC_BITS, ...AC_VALUES]));
  header.push(...segment(0xda, [3, 1, 0x00, 2, 0x00, 3, 0x00, 0, 63, 0]));

  const writer = new BitWriter();
  const previous = [0, 0, 0];
  const [eobCode, eobLength] = AC_CODES.get(0x00) as [number, number];
  for (let by = 0; by < h; by += 8) {
    for (let bx = 0; bx < w; bx += 8) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          const [pr, pg, pb] = pixel(bx + x, by + y);
          r += pr;
          g += pg;
          b += pb;
        }
      }
      r /= 64;
      g /= 64;
      b /= 64;
      const components = [
        0.299 * r + 0.587 * g + 0.114 * b,
        -0.1687 * r - 0.3313 * g + 0.5 * b + 128,
        0.5 * r - 0.4187 * g - 0.0813 * b + 128,
      ];
      components.forEach((value, c) => {
        const dc = Math.max(-1023, Math.min(1023, Math.round(8 * (value - 128))));
        const diff = dc - (previous[c] as number);
        previous[c] = dc;
        const cat = category(diff);
        const [code, length] = DC_CODES.get(cat) as [number, number];
        writer.write(code, length);
        if (cat > 0) writer.write(diff < 0 ? diff + (1 << cat) - 1 : diff, cat);
        writer.write(eobCode, eobLength);
      });
    }
  }
  writer.finish();
  return Uint8Array.from([...header, ...writer.bytes, 0xff, 0xd9]);
}
