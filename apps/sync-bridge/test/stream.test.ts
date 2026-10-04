import assert from "node:assert/strict";
import { test } from "node:test";

import { BSON, Binary, Long, Timestamp, type Db, type Document } from "mongodb";

import {
  STREAM_OPTIONS,
  changeStreamPipeline,
  openChangeStream,
  type StreamBatch,
  type StreamStart,
} from "../src/capture/stream.ts";
import { assertBytes, assertRejectsCapture, event, idOf, pastToken, raw, token } from "./support/events.ts";

interface Call {
  readonly command: Document;
  readonly options: Document;
}

interface FakeSession {
  ended: number;
}

/**
 * A recording stand-in for `Db`: every command and its options are kept, and
 * each reply is a serialized server reply decoded the way the driver decodes
 * one under `raw: true` (top level parsed, embedded documents left as bytes).
 */
function fakeDb(replies: Array<Document | Error>): { db: Db; calls: Call[]; sessions: FakeSession[] } {
  const calls: Call[] = [];
  const sessions: FakeSession[] = [];
  const db = {
    client: {
      startSession: () => {
        const session = {
          ended: 0,
          endSession: async () => {
            session.ended += 1;
          },
        };
        sessions.push(session);
        return session;
      },
    },
    command: async (command: Document, options: Document) => {
      calls.push({ command, options });
      if (command.killCursors !== undefined) return BSON.deserialize(BSON.serialize({ ok: 1 }), { raw: true });
      const reply = replies.shift();
      assert.ok(reply, "the fake ran out of replies");
      if (reply instanceof Error) throw reply;
      return BSON.deserialize(BSON.serialize(reply), { raw: true });
    },
  } as unknown as Db;
  return { db, calls, sessions };
}

/** Decoding options under which re-serializing gives the same bytes back. */
const EXACT = { promoteValues: false, promoteLongs: false, promoteBuffers: false, bsonRegExp: true } as const;

function cursorReply(field: "firstBatch" | "nextBatch", events: Uint8Array[], id: number, pbrt?: Uint8Array): Document {
  const cursor: Document = {
    [field]: events.map((bytes) => BSON.deserialize(bytes, EXACT)),
    id: Long.fromNumber(id),
    ns: "d.$cmd.aggregate",
  };
  if (pbrt) cursor.postBatchResumeToken = BSON.deserialize(pbrt, EXACT);
  return { cursor, ok: 1 };
}

async function drain(iterable: AsyncIterable<StreamBatch>, limit = Infinity): Promise<StreamBatch[]> {
  const out: StreamBatch[] = [];
  for await (const item of iterable) {
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

const RESUME_TOKEN = raw([["_data", "8266AABBCC"]]);
const RESUME: StreamStart = { kind: "resume", token: RESUME_TOKEN };
const ARCHIVE: StreamStart = { kind: "archive", startAt: { t: 1_700_000_000, i: 7 } };

test("STREAM_OPTIONS are exactly the §7 options, frozen", () => {
  assert.deepEqual({ ...STREAM_OPTIONS }, {
    fullDocument: "whenAvailable",
    fullDocumentBeforeChange: "off",
    showExpandedEvents: true,
  });
  assert.ok(Object.isFrozen(STREAM_OPTIONS));
});

test("the resume pipeline starts after the stored token, with the split stage last", () => {
  const pipeline = changeStreamPipeline(RESUME);
  assert.equal(pipeline.length, 2);
  const stage = pipeline[0]!.$changeStream as Document;
  assert.deepEqual(Object.keys(stage), ["fullDocument", "fullDocumentBeforeChange", "showExpandedEvents", "startAfter"]);
  assert.deepEqual(stage.startAfter, { _data: "8266AABBCC" });
  assertBytes(BSON.serialize(stage.startAfter as Document), RESUME_TOKEN, "startAfter re-serializes to the token bytes");
  assert.deepEqual(pipeline.at(-1), { $changeStreamSplitLargeEvent: {} });
});

test("the archive pipeline starts at the archive's operation time, with the split stage last", () => {
  const pipeline = changeStreamPipeline(ARCHIVE);
  const stage = pipeline[0]!.$changeStream as Document;
  assert.deepEqual(Object.keys(stage), [
    "fullDocument",
    "fullDocumentBeforeChange",
    "showExpandedEvents",
    "startAtOperationTime",
  ]);
  const at = stage.startAtOperationTime as Timestamp;
  assert.ok(at instanceof Timestamp);
  assert.equal(at.t, 1_700_000_000);
  assert.equal(at.i, 7);
  assert.deepEqual(pipeline.at(-1), { $changeStreamSplitLargeEvent: {} });
});

for (const [label, start] of [
  ["resume", RESUME],
  ["archive", ARCHIVE],
] as const) {
  test(`${label}: aggregate, getMore and killCursors all go raw under one session`, async () => {
    const first = event({ ct: [1, 1], id: "1" });
    const second = event({ ct: [1, 2], id: "2" });
    const pbrt = pastToken();
    const { db, calls, sessions } = fakeDb([
      cursorReply("firstBatch", [first], 77, idOf(first)),
      cursorReply("nextBatch", [second], 77, pbrt),
    ]);
    const batches = await drain(openChangeStream(db, start, { batchSize: 3, maxAwaitTimeMS: 250 }), 2);

    assert.deepEqual(
      calls.map((call) => Object.keys(call.command)[0]),
      ["aggregate", "getMore", "killCursors"],
    );
    assert.deepEqual(calls[0]!.command, { aggregate: 1, pipeline: changeStreamPipeline(start), cursor: { batchSize: 3 } });
    assert.deepEqual(calls[1]!.command, {
      getMore: Long.fromNumber(77),
      collection: "$cmd.aggregate",
      batchSize: 3,
      maxTimeMS: 250,
    });
    assert.deepEqual(calls[2]!.command, { killCursors: "$cmd.aggregate", cursors: [Long.fromNumber(77)] });
    assert.equal(sessions.length, 1, "one explicit session");
    for (const call of calls) {
      assert.deepEqual(Object.keys(call.options).sort(), ["raw", "session"]);
      assert.equal(call.options.raw, true);
      assert.equal(call.options.session, sessions[0]);
    }
    assert.equal(sessions[0]!.ended, 1, "the session ends with the stream");

    assert.equal(batches.length, 2);
    assert.equal(batches[0]!.events.length, 1);
    assertBytes(batches[0]!.events[0], first, "first event");
    assertBytes(batches[0]!.postBatchResumeToken, idOf(first), "first PBRT");
    assertBytes(batches[1]!.events[0], second, "second event");
    assertBytes(batches[1]!.postBatchResumeToken, pbrt, "second PBRT");
  });
}

test("batches are parsed from the serialized reply: events in order, copied out, PBRT or null", async () => {
  const events = [event({ id: "a" }), event({ id: "b" }), event({ id: "c" })];
  const { db } = fakeDb([cursorReply("firstBatch", events, 0)]);
  const [only, ...rest] = await drain(openChangeStream(db, RESUME));
  assert.deepEqual(rest, []);
  assert.equal(only!.events.length, 3);
  events.forEach((bytes, k) => assertBytes(only!.events[k], bytes, `event ${k}`));
  assert.equal(only!.postBatchResumeToken, null);
  for (const bytes of only!.events) {
    assert.equal(Object.getPrototypeOf(bytes), Uint8Array.prototype, "each event is a plain Uint8Array copy");
    assert.equal(bytes.byteOffset, 0);
    assert.equal(bytes.buffer.byteLength, bytes.length);
  }
});

test("an exhausted cursor (id 0) ends the stream with no getMore and no killCursors", async () => {
  const { db, calls, sessions } = fakeDb([cursorReply("firstBatch", [], 0, pastToken())]);
  const batches = await drain(openChangeStream(db, RESUME));
  assert.equal(batches.length, 1);
  assert.deepEqual(
    calls.map((call) => Object.keys(call.command)[0]),
    ["aggregate"],
  );
  assert.equal(sessions[0]!.ended, 1);
});

test("the stream follows getMore until the server closes the cursor", async () => {
  const { db, calls } = fakeDb([
    cursorReply("firstBatch", [], 5, pastToken()),
    cursorReply("nextBatch", [], 5, pastToken()),
    cursorReply("nextBatch", [event()], 0, pastToken()),
  ]);
  const batches = await drain(openChangeStream(db, ARCHIVE));
  assert.equal(batches.length, 3);
  assert.deepEqual(
    calls.map((call) => Object.keys(call.command)[0]),
    ["aggregate", "getMore", "getMore"],
  );
  assert.equal((calls[1]!.command.maxTimeMS as number) > 0, true, "a default await time is sent");
  assert.equal((calls[0]!.command.cursor as Document).batchSize > 0, true, "a default batch size is sent");
});

test("an aborted signal stops before the next getMore and kills the cursor", async () => {
  const controller = new AbortController();
  const { db, calls, sessions } = fakeDb([cursorReply("firstBatch", [], 9, pastToken())]);
  const seen: StreamBatch[] = [];
  for await (const item of openChangeStream(db, RESUME, { signal: controller.signal })) {
    seen.push(item);
    controller.abort();
  }
  assert.equal(seen.length, 1);
  assert.deepEqual(
    calls.map((call) => Object.keys(call.command)[0]),
    ["aggregate", "killCursors"],
  );
  assert.equal(sessions[0]!.ended, 1);

  const before = fakeDb([]);
  assert.deepEqual(await drain(openChangeStream(before.db, RESUME, { signal: AbortSignal.abort() })), []);
  assert.deepEqual(before.calls, [], "an already-aborted signal sends nothing");
});

test("a getMore error propagates, and the cursor is still killed and the session ended", async () => {
  const failure = new Error("ChangeStreamHistoryLost");
  const { db, calls, sessions } = fakeDb([cursorReply("firstBatch", [], 11, pastToken()), failure]);
  await assert.rejects(drain(openChangeStream(db, RESUME)), (error) => error === failure);
  assert.deepEqual(
    calls.map((call) => Object.keys(call.command)[0]),
    ["aggregate", "getMore", "killCursors"],
  );
  assert.equal(sessions[0]!.ended, 1);
});

test("a whole raw reply (bytes, not a parsed top level) is parsed the same way", async () => {
  const first = event({ id: "w" });
  const pbrt = pastToken();
  const db = {
    client: { startSession: () => ({ endSession: async () => {} }) },
    command: async () => BSON.serialize(cursorReply("firstBatch", [first], 0, pbrt)),
  } as unknown as Db;
  const [only] = await drain(openChangeStream(db, RESUME));
  assertBytes(only!.events[0], first, "event");
  assertBytes(only!.postBatchResumeToken, pbrt, "PBRT");
});

// ------------------------------------------------------------------ #3020: the lag fields (plan §7.5)

/** A server-shaped token: `_data` opens with 0x82 and the clusterTime, big-endian, as hex. */
const TOKEN_AT = raw([["_data", "8265530F0A0000000B2B022C0100296E5A1004"]]);
const TOKEN_AT_TS = { t: 0x65530f0a, i: 11 };
const OPERATION_TIME = new Timestamp({ t: 1_700_000_500, i: 9 });

test("each batch carries its reply's operationTime and the clusterTime its postBatchResumeToken encodes", async () => {
  const { db } = fakeDb([
    { ...cursorReply("firstBatch", [], 5, TOKEN_AT), operationTime: OPERATION_TIME },
    { ...cursorReply("nextBatch", [event()], 0, raw([["_data", "8265530f0b00000001"]])), operationTime: new Timestamp({ t: 1_700_000_501, i: 1 }) },
  ]);
  const [first, second] = await drain(openChangeStream(db, RESUME));
  assert.deepEqual(first!.operationTime, { t: 1_700_000_500, i: 9 });
  assert.deepEqual(first!.resumeClusterTime, TOKEN_AT_TS);
  // Lower-case hex and a token that ends right after the clusterTime read the same way.
  assert.deepEqual(second!.operationTime, { t: 1_700_000_501, i: 1 });
  assert.deepEqual(second!.resumeClusterTime, { t: 0x65530f0b, i: 1 });
  assertBytes(first!.postBatchResumeToken, TOKEN_AT, "the token bytes are unchanged");

  // A whole raw reply carries them too.
  const whole = {
    client: { startSession: () => ({ endSession: async () => {} }) },
    command: async () => BSON.serialize({ ...cursorReply("firstBatch", [], 0, TOKEN_AT), operationTime: OPERATION_TIME }),
  } as unknown as Db;
  const [only] = await drain(openChangeStream(whole, RESUME));
  assert.deepEqual(only!.operationTime, { t: 1_700_000_500, i: 9 });
  assert.deepEqual(only!.resumeClusterTime, TOKEN_AT_TS);
});

test("an operationTime or a token clusterTime the reply does not carry reads as null (unknown), never as a halt", async () => {
  const unknown: Array<[string, Document]> = [
    ["no operationTime and no token", cursorReply("firstBatch", [], 0)],
    ["an operationTime that is not a Timestamp", { ...cursorReply("firstBatch", [], 0, raw([["_data", "8266AABBCC"]])), operationTime: 1_700_000_500 }],
    ["a token whose _data is not a string", { ...cursorReply("firstBatch", [], 0, raw([["_data", 82]])), operationTime: "sentinel-77ab01" }],
    ["a token without _data", cursorReply("firstBatch", [], 0, raw([["other", "8265530F0A0000000B"]]))],
    ["a _data that does not open with a Timestamp", cursorReply("firstBatch", [], 0, raw([["_data", "0165530F0A0000000B"]]))],
    ["a _data cut inside the clusterTime", cursorReply("firstBatch", [], 0, raw([["_data", "8266AABBCC"]]))],
    ["a _data with a character that is not hex", cursorReply("firstBatch", [], 0, raw([["_data", "8265530F0A000000xB"]]))],
  ];
  for (const [label, reply] of unknown) {
    const [only] = await drain(openChangeStream(fakeDb([reply]).db, RESUME));
    assert.equal(only!.operationTime, null, label);
    assert.equal(only!.resumeClusterTime, null, label);
    const whole = {
      client: { startSession: () => ({ endSession: async () => {} }) },
      command: async () => BSON.serialize(reply),
    } as unknown as Db;
    const [same] = await drain(openChangeStream(whole, RESUME));
    assert.equal(same!.operationTime, null, `${label}, whole raw reply`);
    assert.equal(same!.resumeClusterTime, null, `${label}, whole raw reply`);
  }
});

const MALFORMED_REPLIES: Array<[string, Document]> = [
  ["no cursor", { ok: 1 }],
  ["a cursor that is not a document", { cursor: "x", ok: 1 }],
  ["no batch", { cursor: { id: Long.fromNumber(0) }, ok: 1 }],
  ["the wrong batch field", { cursor: { nextBatch: [], id: Long.fromNumber(0) }, ok: 1 }],
  ["a batch that is not an array", { cursor: { firstBatch: {}, id: Long.fromNumber(0) }, ok: 1 }],
  ["a batch element that is not a document", { cursor: { firstBatch: ["sentinel-value-3f9c2a"], id: Long.fromNumber(0) }, ok: 1 }],
  ["no cursor id", { cursor: { firstBatch: [] }, ok: 1 }],
  ["a cursor id that is not an int64", { cursor: { firstBatch: [], id: 0 }, ok: 1 }],
  [
    "a PBRT that is not a document",
    { cursor: { firstBatch: [], id: Long.fromNumber(0), postBatchResumeToken: "sentinel-id-77ab01" }, ok: 1 },
  ],
];

for (const [label, reply] of MALFORMED_REPLIES) {
  test(`malformed-event: a reply with ${label}`, async () => {
    const { db } = fakeDb([reply]);
    await assertRejectsCapture(() => drain(openChangeStream(db, RESUME)), "malformed-event");
  });
}

test("a resume token is re-encoded for startAfter without losing typed fields", () => {
  const typed = raw([...token(), ["_typeBits", new Binary(new Uint8Array([0x81]), 0)]]);
  const stage = changeStreamPipeline({ kind: "resume", token: typed })[0]!.$changeStream as Document;
  assertBytes(BSON.serialize(stage.startAfter as Document), typed, "startAfter bytes");
});
