// Child process for memory.spec.ts: streams a generated archive of at least
// TOTAL_MB through gzip and the reader, and prints the peak of heapUsed plus
// arrayBuffers. The archive is generated on the fly; nothing is held whole.

import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { createGzip } from "node:zlib";

import { archiveSource, readArchive } from "../../src/archive/index.ts";
import {
  blockBytes,
  oplogEntry,
  preludeBytes,
  sizedDocument,
} from "../fixtures/archive-writer.ts";

const TOTAL = Number(process.env.TOTAL_MB ?? "200") * 1024 * 1024;
const MiB = 1024 * 1024;

/** A user document of `size` bytes whose payload is incompressible. */
function randomDocument(size: number): Uint8Array {
  const out = sizedDocument(size);
  out.set(randomBytes(size - 13), 12);
  return out;
}

async function* archive(): AsyncGenerator<Uint8Array> {
  yield preludeBytes({ namespaces: [{ db: "app", collection: "blobs" }] });
  let written = 0;
  let n = 0;
  while (written < TOTAL) {
    // Mostly 1 MiB documents, with a 16 MiB one every 40.
    const size = n % 40 === 39 ? 16 * MiB - 1024 : MiB;
    const block = blockBytes({
      db: "app",
      collection: "blobs",
      docs: [randomDocument(size)],
    });
    written += block.length;
    n += 1;
    yield block;
  }
  yield blockBytes({ db: "app", collection: "blobs", eof: true });
  yield blockBytes({ db: "", collection: "oplog", docs: [oplogEntry(1, 1)] });
  yield blockBytes({ db: "", collection: "oplog", eof: true });
}

let peak = 0;
function sample(): void {
  const { heapUsed, arrayBuffers } = process.memoryUsage();
  peak = Math.max(peak, heapUsed + arrayBuffers);
}
const timer = setInterval(sample, 20);

const zipped = Readable.from(archive()).pipe(createGzip({ level: 1 }));
let compressed = 0;
async function* counted(): AsyncGenerator<Uint8Array> {
  for await (const chunk of zipped) {
    compressed += (chunk as Uint8Array).length;
    yield chunk as Uint8Array;
  }
}

// Retained memory is the property: collect garbage before each sample, so
// buffers already released by the reader (and the generator) do not count.
const gc = (globalThis as { gc?: () => void }).gc;
let docs = 0;
for await (const event of readArchive(archiveSource(counted()))) {
  if (event.kind === "document") {
    docs += 1;
    gc?.();
  }
  sample();
}
clearInterval(timer);
process.stdout.write(`${docs} ${compressed} ${peak}\n`);
