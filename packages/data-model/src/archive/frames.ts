// Incremental frame reader over a byte stream. It keeps only the chunks the
// current frame spans, so memory stays bounded by the largest frame
// (MAX_FRAME), whatever the archive's size. Every frame it returns is a copy
// the caller owns.

import { ArchiveError, MAX_FRAME, MIN_DOCUMENT, TERMINATOR } from "./format.ts";

export type Frame =
  | { readonly terminator: true; readonly offset: number }
  | {
      readonly terminator: false;
      readonly offset: number;
      readonly bytes: Uint8Array;
    };

export class FrameReader {
  private readonly chunks: Uint8Array[] = [];
  /** Bytes buffered across `chunks`, from `head` in chunks[0]. */
  private buffered = 0;
  private head = 0;
  /** Absolute offset of the next unread byte, for error reports. */
  private position = 0;
  private done = false;
  private readonly iterator: AsyncIterator<Uint8Array>;

  constructor(source: AsyncIterable<Uint8Array>) {
    this.iterator = source[Symbol.asyncIterator]();
  }

  get offset(): number {
    return this.position;
  }

  /** Buffers at least `count` bytes; false when the stream ends first. */
  private async fill(count: number): Promise<boolean> {
    while (this.buffered < count) {
      if (this.done) return false;
      const next = await this.iterator.next();
      if (next.done) {
        this.done = true;
        return this.buffered >= count;
      }
      if (next.value.length > 0) {
        this.chunks.push(next.value);
        this.buffered += next.value.length;
      }
    }
    return true;
  }

  /** Copies `count` bytes out and releases the chunks they used. */
  private take(count: number): Uint8Array {
    const out = new Uint8Array(count);
    let written = 0;
    while (written < count) {
      const chunk = this.chunks[0]!;
      const available = chunk.length - this.head;
      const step = Math.min(available, count - written);
      out.set(chunk.subarray(this.head, this.head + step), written);
      written += step;
      this.head += step;
      if (this.head === chunk.length) {
        this.chunks.shift();
        this.head = 0;
      }
    }
    this.buffered -= count;
    this.position += count;
    return out;
  }

  private peekInt32(): number {
    const bytes = new Uint8Array(4);
    let index = 0;
    for (const [i, chunk] of this.chunks.entries()) {
      for (
        let at = i === 0 ? this.head : 0;
        at < chunk.length && index < 4;
        at += 1
      ) {
        bytes[index] = chunk[at]!;
        index += 1;
      }
      if (index === 4) break;
    }
    return bytes[0]! | (bytes[1]! << 8) | (bytes[2]! << 16) | (bytes[3]! << 24);
  }

  /** Exactly `count` bytes, or a `truncated` error. */
  async readExact(count: number): Promise<Uint8Array> {
    if (!(await this.fill(count))) {
      throw new ArchiveError("truncated", this.position);
    }
    return this.take(count);
  }

  async readInt32(): Promise<number> {
    const bytes = await this.readExact(4);
    return bytes[0]! | (bytes[1]! << 8) | (bytes[2]! << 16) | (bytes[3]! << 24);
  }

  /** True when no byte is left. */
  async atEnd(): Promise<boolean> {
    return !(await this.fill(1));
  }

  /**
   * One BSON document, or the terminator that sits where a length would.
   * A document is checked for its length bounds and trailing NUL only; its
   * contents are the consumer's to walk.
   */
  async readFrame(): Promise<Frame> {
    const offset = this.position;
    if (!(await this.fill(4))) throw new ArchiveError("truncated", offset);
    const length = this.peekInt32();
    if (length === TERMINATOR) {
      this.take(4);
      return { terminator: true, offset };
    }
    if (length < MIN_DOCUMENT) throw new ArchiveError("bad-length", offset);
    if (length > MAX_FRAME) throw new ArchiveError("frame-too-large", offset);
    if (!(await this.fill(length))) throw new ArchiveError("truncated", offset);
    const bytes = this.take(length);
    if (bytes[length - 1] !== 0x00) {
      throw new ArchiveError("missing-terminator", offset + length - 1);
    }
    return { terminator: false, offset, bytes };
  }
}
