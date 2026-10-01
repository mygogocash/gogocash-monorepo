// The archive's byte source: mongodump --gzip compresses the whole stream, so
// a gzip magic at the start means one gunzip over everything.

import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";

import { ArchiveError } from "./format.ts";

async function* prepend(
  first: Uint8Array,
  rest: AsyncIterator<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  yield first;
  for (;;) {
    const next = await rest.next();
    if (next.done) return;
    yield next.value;
  }
}

async function* gunzip(
  input: AsyncIterable<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  const stream = Readable.from(input).pipe(createGunzip());
  try {
    for await (const chunk of stream) yield chunk as Uint8Array;
  } catch {
    // zlib's own message never reaches the caller: code and offset only.
    throw new ArchiveError("gzip", 0);
  }
}

/** Decompressed archive bytes from `input`, gunzipping when it is gzip. */
export async function* archiveSource(
  input: AsyncIterable<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  const iterator = input[Symbol.asyncIterator]();
  let first = await iterator.next();
  while (!first.done && first.value.length === 0) first = await iterator.next();
  if (first.done) return;
  const chunks = prepend(first.value, iterator);
  if (first.value[0] === 0x1f && first.value[1] === 0x8b) {
    yield* gunzip(chunks);
  } else {
    yield* chunks;
  }
}
