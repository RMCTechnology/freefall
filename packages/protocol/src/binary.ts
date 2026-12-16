/**
 * Binary media framing for WebSocket binary messages.
 *
 * Layout (big-endian / network byte order), 20-byte header then payload:
 *
 * | offset | size | field     | notes                                              |
 * |-------:|-----:|-----------|----------------------------------------------------|
 * |      0 |    1 | version   | {@link BINARY_VERSION} (1)                         |
 * |      1 |    1 | kind      | {@link MediaKind}                                  |
 * |      2 |    2 | flags     | bit 0 = END (last frame of a stream/utterance)     |
 * |      4 |    4 | streamId  | uint32; utterance/stream the frame belongs to      |
 * |      8 |    4 | seq       | uint32; per-stream counter starting at 0           |
 * |     12 |    8 | timestamp | uint64; capture time, Unix epoch ms                |
 * |     20 |    n | payload   | PCM16LE samples or JPEG bytes                      |
 *
 * Kinds:
 * - `AUDIO_IN` (1): client -> gateway microphone, PCM16 little-endian, 16 kHz,
 *   mono, 20 ms per frame recommended (640 bytes). `streamId` matches the
 *   `audio.control` message of the utterance.
 * - `VIDEO_JPEG` (2): client -> gateway screen frame. `seq` equals
 *   `FrameMeta.frameSeq` of the preceding `observation.frame.meta`.
 * - `AUDIO_OUT` (3): gateway -> client agent speech, PCM16 little-endian,
 *   24 kHz, mono. `streamId` equals `agent.say.audioStreamId`.
 *
 * Frames and audio are processed in memory only and never persisted (NFR-07).
 */

/** Binary frame format version. */
export const BINARY_VERSION = 1;
/** Size of the binary header in bytes. */
export const BINARY_HEADER_BYTES = 20;
/** Maximum binary frame size accepted by default (header + payload). */
export const MAX_BINARY_FRAME_BYTES = 1024 * 1024;

/** Media kinds carried in binary frames. */
export const MediaKind = {
  AUDIO_IN: 1,
  VIDEO_JPEG: 2,
  AUDIO_OUT: 3,
} as const;
export type MediaKind = (typeof MediaKind)[keyof typeof MediaKind];

/** Header flag bits. */
export const MediaFlags = {
  /** Last frame of the stream (end of utterance / end of agent speech). */
  END: 1 << 0,
} as const;

/** Microphone input format. */
export const AUDIO_IN_FORMAT = { encoding: "pcm16le", sampleRate: 16_000, channels: 1 } as const;
/** Agent speech output format. */
export const AUDIO_OUT_FORMAT = { encoding: "pcm16le", sampleRate: 24_000, channels: 1 } as const;
/** Recommended microphone frame duration. */
export const AUDIO_IN_FRAME_MS = 20;

/** Decoded binary media frame. `payload` is a view into the original buffer (no copy). */
export interface MediaFrame {
  kind: MediaKind;
  flags: number;
  streamId: number;
  seq: number;
  /** Unix epoch ms. */
  timestamp: number;
  payload: Uint8Array;
}

/** Thrown when a binary frame cannot be decoded. */
export class BinaryFrameError extends Error {
  override readonly name = "BinaryFrameError";
}

const KINDS = new Set<number>(Object.values(MediaKind));
const UINT32_MAX = 0xffff_ffff;

function checkUint32(name: string, v: number): void {
  if (!Number.isInteger(v) || v < 0 || v > UINT32_MAX) {
    throw new BinaryFrameError(`${name} must be a uint32, got ${v}`);
  }
}

/** Encode a media frame into a single `Uint8Array` (header + payload). */
export function encodeMediaFrame(frame: Omit<MediaFrame, "flags"> & { flags?: number }): Uint8Array {
  if (!KINDS.has(frame.kind)) throw new BinaryFrameError(`unknown media kind ${frame.kind}`);
  const flags = frame.flags ?? 0;
  if (!Number.isInteger(flags) || flags < 0 || flags > 0xffff) throw new BinaryFrameError("flags must be a uint16");
  checkUint32("streamId", frame.streamId);
  checkUint32("seq", frame.seq);
  if (!Number.isSafeInteger(frame.timestamp) || frame.timestamp < 0) {
    throw new BinaryFrameError("timestamp must be a non-negative safe integer (epoch ms)");
  }
  const total = BINARY_HEADER_BYTES + frame.payload.byteLength;
  if (total > MAX_BINARY_FRAME_BYTES) {
    throw new BinaryFrameError(`frame of ${total} bytes exceeds ${MAX_BINARY_FRAME_BYTES}`);
  }
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint8(0, BINARY_VERSION);
  view.setUint8(1, frame.kind);
  view.setUint16(2, flags);
  view.setUint32(4, frame.streamId);
  view.setUint32(8, frame.seq);
  view.setBigUint64(12, BigInt(frame.timestamp));
  out.set(frame.payload, BINARY_HEADER_BYTES);
  return out;
}

/**
 * Decode a binary frame. Accepts any `ArrayBufferView` (Node `Buffer`
 * included) or `ArrayBuffer`. Throws {@link BinaryFrameError} on malformed input.
 */
export function decodeMediaFrame(data: ArrayBufferView | ArrayBuffer, maxBytes = MAX_BINARY_FRAME_BYTES): MediaFrame {
  const bytes =
    data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (bytes.byteLength < BINARY_HEADER_BYTES) throw new BinaryFrameError("frame shorter than header");
  if (bytes.byteLength > maxBytes) throw new BinaryFrameError(`frame of ${bytes.byteLength} bytes exceeds ${maxBytes}`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint8(0);
  if (version !== BINARY_VERSION) throw new BinaryFrameError(`unsupported binary version ${version}`);
  const kind = view.getUint8(1);
  if (!KINDS.has(kind)) throw new BinaryFrameError(`unknown media kind ${kind}`);
  const ts = view.getBigUint64(12);
  if (ts > BigInt(Number.MAX_SAFE_INTEGER)) throw new BinaryFrameError("timestamp out of range");
  return {
    kind: kind as MediaKind,
    flags: view.getUint16(2),
    streamId: view.getUint32(4),
    seq: view.getUint32(8),
    timestamp: Number(ts),
    payload: bytes.subarray(BINARY_HEADER_BYTES),
  };
}

/** True if the END flag is set. */
export function isEndOfStream(frame: Pick<MediaFrame, "flags">): boolean {
  return (frame.flags & MediaFlags.END) !== 0;
}

/** Duration in ms of a PCM16 mono payload at the given sample rate. */
export function pcm16DurationMs(byteLength: number, sampleRate: number): number {
  return (byteLength / 2 / sampleRate) * 1000;
}
