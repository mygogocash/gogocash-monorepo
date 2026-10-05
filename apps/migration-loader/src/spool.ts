// A sorted spool (#3022): COPY lines wait on disk until every document has
// been transformed, then come back in key order. Only the keys and each
// payload's offset stay in memory; payloads go to one append-only file in a
// fresh 0700 directory (mode 0600), which dispose() removes. Keys compare as
// UTF-8 bytes (./keys.ts compareKeys); equal keys keep the order they were
// added in, so a duplicate primary key reaches COPY, which refuses it.
//
// Reads go through a small block cache: an archive dumped in natural order
// is close to _id order, so sorted reads are mostly sequential.

import { closeSync, fchmodSync, mkdtempSync, openSync, readSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";

import { compareKeys } from "./keys.ts";

export interface SortedSpool {
  add(key: string, payload: Uint8Array): Promise<void>;
  readonly size: number;
  sorted(): AsyncIterable<{ key: string; payload: Uint8Array }>;
  dispose(): Promise<void>;
}

class SpoolError extends Error {
  readonly code: "spool-sealed" | "spool-disposed" | "spool-short-io";

  constructor(code: "spool-sealed" | "spool-disposed" | "spool-short-io") {
    super(code);
    this.name = "SpoolError";
    this.code = code;
  }
}

/** A read or write that moved no byte would loop forever: the file changed under the spool. */
function progress(bytes: number): number {
  if (bytes <= 0) throw new SpoolError("spool-short-io");
  return bytes;
}

const WRITE_BUFFER = 4 * 1024 * 1024;
const BLOCK = 1024 * 1024;
const CACHE_BLOCKS = 32;

export async function createSortedSpool(dir: string): Promise<SortedSpool> {
  const home = mkdtempSync(join(dir, "loader-spool-"));
  const path = join(home, "payloads");
  let fd: number | null = null;
  try {
    // mkdtemp makes the directory 0700 already; the file is created 0600.
    fd = openSync(path, "wx+", 0o600);
    fchmodSync(fd, 0o600);
  } catch (error) {
    if (fd !== null) closeSync(fd);
    rmSync(home, { recursive: true, force: true });
    throw error;
  }

  const keys: string[] = [];
  const offsets: number[] = [];
  const lengths: number[] = [];
  let written = 0;
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  let sealed = false;
  let disposed = false;

  const flush = () => {
    if (pendingBytes === 0) return;
    const chunk = Buffer.concat(pending, pendingBytes);
    let at = 0;
    while (at < chunk.length) at += progress(writeSync(fd!, chunk, at, chunk.length - at, written + at));
    written += chunk.length;
    pending = [];
    pendingBytes = 0;
  };

  const cache = new Map<number, Buffer>();
  const block = (index: number): Buffer => {
    let found = cache.get(index);
    if (found !== undefined) {
      cache.delete(index);
      cache.set(index, found);
      return found;
    }
    const start = index * BLOCK;
    const size = Math.min(BLOCK, written - start);
    found = Buffer.allocUnsafe(size);
    let at = 0;
    while (at < size) at += progress(readSync(fd!, found, at, size - at, start + at));
    cache.set(index, found);
    if (cache.size > CACHE_BLOCKS) cache.delete(cache.keys().next().value!);
    return found;
  };

  const read = (offset: number, length: number): Uint8Array => {
    if (length === 0) return new Uint8Array(0);
    const first = Math.floor(offset / BLOCK);
    if (first === Math.floor((offset + length - 1) / BLOCK)) {
      const from = offset - first * BLOCK;
      return Uint8Array.prototype.slice.call(block(first), from, from + length);
    }
    const out = new Uint8Array(length);
    let at = 0;
    while (at < length) at += progress(readSync(fd!, out, at, length - at, offset + at));
    return out;
  };

  return {
    get size() {
      return keys.length;
    },
    async add(key, payload) {
      if (disposed) throw new SpoolError("spool-disposed");
      if (sealed) throw new SpoolError("spool-sealed");
      keys.push(key);
      offsets.push(written + pendingBytes);
      lengths.push(payload.length);
      pending.push(payload);
      pendingBytes += payload.length;
      if (pendingBytes >= WRITE_BUFFER) flush();
    },
    async *sorted() {
      if (disposed) throw new SpoolError("spool-disposed");
      sealed = true;
      flush();
      const order = Array.from({ length: keys.length }, (_, i) => i);
      // Array.prototype.sort is stable, so equal keys keep their insertion order.
      order.sort((a, b) => compareKeys(keys[a]!, keys[b]!));
      for (const index of order) {
        if (disposed) throw new SpoolError("spool-disposed");
        yield { key: keys[index]!, payload: read(offsets[index]!, lengths[index]!) };
      }
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      cache.clear();
      pending = [];
      try {
        if (fd !== null) closeSync(fd);
      } finally {
        fd = null;
        rmSync(home, { recursive: true, force: true });
      }
    },
  };
}
