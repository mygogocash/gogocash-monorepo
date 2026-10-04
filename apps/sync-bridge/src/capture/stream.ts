// Opening and reading the change stream as raw BSON (#3020 S3, plan §7).
//
// Capture mechanism (the choice the plan asks to record). The driver's
// ChangeStream parses each event to track its `_id` for resumption, which
// defeats raw capture: values would pass through JS types before the bridge
// sees them. So, like the capture-probe harness (scripts/migration/
// capture-probes/harness.mjs), the bridge runs its own aggregate/getMore loop
// on db.command under ONE explicit session, with `raw: true`. Under raw the
// driver parses the reply's top level only and leaves each embedded document
// (here `cursor`) as bytes. This module walks those bytes for the batch, the
// postBatchResumeToken and the cursor id, and copies every event out
// unchanged. Resumption is the caller's: it passes the token it committed.
//
// Nothing here logs. Errors carry a code only.

import { BSON, Long, Timestamp, type Db, type Document } from "mongodb";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { BSON_TYPE, type BsonElement } from "../../../../packages/data-model/src/bson-walk.ts";
import { int64At } from "../../../../packages/data-model/src/transform/bson-bytes.ts";
import { CaptureError, elementsOf, nameOf } from "./decode.ts";

/** The §7 stream options, exactly; no other option is ever sent. */
export const STREAM_OPTIONS = Object.freeze({
  fullDocument: "whenAvailable",
  fullDocumentBeforeChange: "off",
  showExpandedEvents: true,
} as const);

/**
 * Where a stream starts: after a committed resume token, or at an archive's
 * first oplog ts (plan §6.1, inclusive).
 */
export type StreamStart =
  | { readonly kind: "resume"; readonly token: Uint8Array }
  | { readonly kind: "archive"; readonly startAt: OplogTs };

export interface StreamBatch {
  /** Each event's raw bytes, in stream order, copied out of the reply. */
  readonly events: readonly Uint8Array[];
  /** The batch's postBatchResumeToken as raw bytes, or null when the reply had none. */
  readonly postBatchResumeToken: Uint8Array | null;
}

export interface StreamOptions {
  readonly batchSize?: number;
  /** The getMore await time (maxTimeMS on the getMore). */
  readonly maxAwaitTimeMS?: number;
  /** Stops the stream before its next getMore; the cursor is then killed. */
  readonly signal?: AbortSignal;
}

const DEFAULT_BATCH_SIZE = 1000;
const DEFAULT_MAX_AWAIT_TIME_MS = 1000;
const CURSOR_NS = "$cmd.aggregate";

/**
 * The aggregate pipeline: a database-level $changeStream with the §7 options
 * and the start position, then $changeStreamSplitLargeEvent, which must be
 * the last stage (probe 4: without it a > 16 MiB event fails the stream).
 */
export function changeStreamPipeline(start: StreamStart): Document[] {
  const position =
    start.kind === "resume"
      ? { startAfter: BSON.deserialize(start.token) }
      : { startAtOperationTime: new Timestamp({ t: start.startAt.t, i: start.startAt.i }) };
  return [{ $changeStream: { ...STREAM_OPTIONS, ...position } }, { $changeStreamSplitLargeEvent: {} }];
}

interface CursorPage {
  readonly batch: StreamBatch;
  /** 0n once the server has closed the cursor. */
  readonly cursorId: bigint;
}

function malformed(): CaptureError {
  return new CaptureError("malformed-event");
}

function find(bytes: Uint8Array, elements: readonly BsonElement[], name: string): BsonElement | undefined {
  return elements.find((el) => nameOf(bytes, el) === name);
}

/**
 * A plain Uint8Array copy of an element's value: an event must not pin, or be
 * changed through, the driver's reply buffer.
 */
function copy(bytes: Uint8Array, el: BsonElement): Uint8Array {
  return new Uint8Array(bytes.subarray(el.valueStart, el.valueEnd));
}

/**
 * The raw `cursor` document of a command reply returned under `raw: true`.
 * Shared with the snapshot read of ./image-read.ts.
 */
export function cursorBytes(reply: unknown): Uint8Array {
  if (reply instanceof Uint8Array) {
    // A whole raw reply: find its top-level `cursor` document.
    const el = find(reply, elementsOf(reply), "cursor");
    if (el === undefined || el.type !== BSON_TYPE.object) throw malformed();
    return reply.subarray(el.valueStart, el.valueEnd);
  }
  // The driver's raw form: the top level parsed, `cursor` left as bytes.
  const cursor = (reply as { cursor?: unknown } | null)?.cursor;
  if (!(cursor instanceof Uint8Array)) throw malformed();
  return cursor;
}

/** The batch, postBatchResumeToken and cursor id of an aggregate or getMore reply. */
function parseCursorReply(reply: unknown, batchField: "firstBatch" | "nextBatch"): CursorPage {
  const bytes = cursorBytes(reply);
  const elements = elementsOf(bytes);
  const batchEl = find(bytes, elements, batchField);
  const idEl = find(bytes, elements, "id");
  const tokenEl = find(bytes, elements, "postBatchResumeToken");
  if (batchEl === undefined || batchEl.type !== BSON_TYPE.array) throw malformed();
  if (idEl === undefined || idEl.type !== BSON_TYPE.long) throw malformed();
  if (tokenEl !== undefined && tokenEl.type !== BSON_TYPE.object) throw malformed();

  const events: Uint8Array[] = [];
  for (const el of elementsOf(bytes, batchEl.valueStart, 1)) {
    if (el.type !== BSON_TYPE.object) throw malformed();
    events.push(copy(bytes, el));
  }
  const postBatchResumeToken = tokenEl === undefined ? null : copy(bytes, tokenEl);
  return { batch: { events, postBatchResumeToken }, cursorId: int64At(bytes, idEl.valueStart) };
}

/**
 * Opens a database-level change stream on `db` and yields its batches as raw
 * bytes. Every command (aggregate, getMore, killCursors) runs under one
 * explicit session with `raw: true`. Ending the iteration early (break,
 * return, a thrown error, or `signal`) kills the server cursor and ends the
 * session.
 */
export function openChangeStream(db: Db, start: StreamStart, options: StreamOptions = {}): AsyncIterable<StreamBatch> {
  return readBatches(db, start, options);
}

async function* readBatches(db: Db, start: StreamStart, options: StreamOptions): AsyncGenerator<StreamBatch> {
  const { signal } = options;
  if (signal?.aborted) return;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const maxTimeMS = options.maxAwaitTimeMS ?? DEFAULT_MAX_AWAIT_TIME_MS;
  const session = db.client.startSession();
  const send = (command: Document): Promise<unknown> => db.command(command, { raw: true, session });
  let cursorId = 0n;
  try {
    let page = parseCursorReply(
      await send({ aggregate: 1, pipeline: changeStreamPipeline(start), cursor: { batchSize } }),
      "firstBatch",
    );
    cursorId = page.cursorId;
    yield page.batch;
    while (cursorId !== 0n && !signal?.aborted) {
      page = parseCursorReply(
        await send({ getMore: Long.fromBigInt(cursorId), collection: CURSOR_NS, batchSize, maxTimeMS }),
        "nextBatch",
      );
      cursorId = page.cursorId;
      yield page.batch;
    }
  } finally {
    try {
      if (cursorId !== 0n) {
        // Best effort: an idle change-stream cursor also times out on the
        // server, and a failure here must not replace the error that ended
        // the stream.
        await send({ killCursors: CURSOR_NS, cursors: [Long.fromBigInt(cursorId)] }).catch(() => undefined);
      }
    } finally {
      await session.endSession();
    }
  }
}
