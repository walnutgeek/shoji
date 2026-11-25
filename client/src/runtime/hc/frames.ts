// hc framed mode (herdr-core schema/README.md): `[channel u32 LE][kind u8][len u32 LE][payload]`.
// Frames may arrive split anywhere, including inside the header.
// Shaped after IvoryHeart/herdr-world server/src/herdr-core/wire.ts (MIT).

export const HEADER_BYTES = 9;
export const MAX_PAYLOAD = 16 << 20;
/** Each attach stream starts with this much credit. */
export const INITIAL_CREDIT = 256 * 1024;

export const Kind = {
  DATA: 0,
  CREDIT: 1,
  CLOSE: 2,
  RESIZE: 3,
  FOCUS: 4,
  FACTS: 5,
  AUTOMATIC_INPUT: 6,
} as const;

export interface Frame {
  channel: number;
  kind: number;
  payload: Uint8Array;
}

export function encodeFrame(channel: number, kind: number, payload: Uint8Array = new Uint8Array(0)): Uint8Array {
  if (payload.byteLength > MAX_PAYLOAD) throw new Error("hc frame payload over 16 MiB");
  const out = new Uint8Array(HEADER_BYTES + payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, channel >>> 0, true);
  view.setUint8(4, kind);
  view.setUint32(5, payload.byteLength, true);
  out.set(payload, HEADER_BYTES);
  return out;
}

export function u32(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, true);
  return b;
}

export function grid(cols: number, rows: number): Uint8Array {
  const b = new Uint8Array(4);
  const v = new DataView(b.buffer);
  v.setUint16(0, cols, true);
  v.setUint16(2, rows, true);
  return b;
}

/** Incremental decoder: push byte slices, get whole frames. Throws on a frame over the limit. */
export class FrameDecoder {
  private buf = new Uint8Array(0);

  push(chunk: Uint8Array): Frame[] {
    // Copy: the pipe may reuse its buffer.
    const joined = new Uint8Array(this.buf.byteLength + chunk.byteLength);
    joined.set(this.buf);
    joined.set(chunk, this.buf.byteLength);
    const frames: Frame[] = [];
    let at = 0;
    while (joined.byteLength - at >= HEADER_BYTES) {
      const view = new DataView(joined.buffer, at, HEADER_BYTES);
      const len = view.getUint32(5, true);
      if (len > MAX_PAYLOAD) throw new Error(`hc sent a ${len}-byte frame, over the 16 MiB limit`);
      if (joined.byteLength - at < HEADER_BYTES + len) break;
      frames.push({
        channel: view.getUint32(0, true),
        kind: view.getUint8(4),
        payload: joined.subarray(at + HEADER_BYTES, at + HEADER_BYTES + len),
      });
      at += HEADER_BYTES + len;
    }
    this.buf = joined.slice(at);
    return frames;
  }
}
