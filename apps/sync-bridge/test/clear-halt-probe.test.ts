// The clear-halt probe (src/connect.ts probeHalt) on PGlite with a fake
// stream: it applies the first closed group through the real applier inside a
// transaction that is always rolled back, so it reports whether the group
// applies and leaves the store exactly as it was. Every value is synthetic.

import assert from "node:assert/strict";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";
import { BSON, MongoServerError } from "mongodb";

import type { StreamBatch, StreamStart } from "../src/capture/stream.ts";
import { probeHalt, type ProbeParts } from "../src/connect.ts";
import { createCheckpointStore, tsToInt64 } from "../src/state/store.ts";
import { checkpointOf, historyOf, prepareDatabase, rawDocsOf, T0, testRegistry } from "./support/applier-suite.ts";
import { batch, docBytes, event, keyBytes, SENTINEL_ID, SENTINEL_VALUE, txnEvent } from "./support/events.ts";
import { pgliteSqlClient } from "./support/pglite.ts";

const START: StreamStart = { kind: "resume", token: new Uint8Array([5, 0, 0, 0, 0]) };
/** A clusterTime `seconds` after T0, as [t, i]. */
const after = (seconds: number): [number, number] => [T0.t + seconds, 1];

interface Recorder {
  readonly starts: StreamStart[];
  signal: AbortSignal | null;
  reads: number;
  finished: boolean;
}

/** A stream whose batch `n` is `source(n)`: a batch, an error to throw, or null to end. */
function fakeStream(source: (n: number) => StreamBatch | Error | null): { stream: ProbeParts["stream"]; recorder: Recorder } {
  const recorder: Recorder = { starts: [], signal: null, reads: 0, finished: false };
  const stream: ProbeParts["stream"] = (start, { signal }) => {
    recorder.starts.push(start);
    recorder.signal = signal;
    return (async function* () {
      try {
        for (let n = 0; !signal.aborted; n += 1) {
          const next = source(n);
          if (next === null) return;
          if (next instanceof Error) throw next;
          recorder.reads += 1;
          yield next;
        }
      } finally {
        recorder.finished = true;
      }
    })();
  };
  return { stream, recorder };
}

async function haltedStore(halt = true) {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  await prepareDatabase(sql);
  if (halt) await createCheckpointStore(sql).markHalted("transform-failed", "apply");
  return { db, sql };
}

async function assertUnchanged(sql: ReturnType<typeof pgliteSqlClient>, state: string, rawRows = 0) {
  const checkpoint = await checkpointOf(sql);
  assert.equal(checkpoint.state, state);
  assert.equal(checkpoint.resume_token, null);
  assert.equal(checkpoint.last_seq, null);
  assert.equal((await historyOf(sql)).length, 0, "no history row survives the probe");
  assert.equal((await rawDocsOf(sql)).length, rawRows, "no raw.docs row survives the probe");
  const { rows } = await sql.query<{ reason: string | null; halt_kind: string | null }>(
    "SELECT reason, halt_kind FROM sync.checkpoint WHERE id = 1",
  );
  if (state === "HALTED") assert.deepEqual({ ...rows[0] }, { reason: "transform-failed", halt_kind: "apply" });
}

function assertAborted(recorder: Recorder) {
  assert.ok(recorder.signal?.aborted, "the probe always aborts the stream");
  assert.ok(recorder.finished, "the stream's iteration was closed");
}

test("the first closed group applies in a transaction that is rolled back: applied, and the store still HALTED", async () => {
  const { db, sql } = await haltedStore();
  const { stream, recorder } = fakeStream((n) => (n === 0 ? batch([event({ ct: after(10), id: "a" })], "past") : null));
  const result = await probeHalt({ sql, registry: testRegistry(), stream }, START, T0);
  assert.deepEqual(result, { ok: true, applied: true });
  assert.deepEqual(recorder.starts, [START]);
  assert.equal(recorder.reads, 1);
  assertAborted(recorder);
  await assertUnchanged(sql, "HALTED");
  await db.close();
});

test("only the first closed group is applied: a later group that would halt is never reached", async () => {
  const { db, sql } = await haltedStore();
  // b's raw.docs row is newer than its event, which would be src-ts-regressed.
  await seedRaw(sql, "b", after(1000));
  const { stream, recorder } = fakeStream((n) =>
    n === 0 ? batch([event({ ct: after(10), id: "a" }), event({ ct: after(11), id: "b" })], "past") : null,
  );
  assert.deepEqual(await probeHalt({ sql, registry: testRegistry(), stream }, START, T0), { ok: true, applied: true });
  assertAborted(recorder);
  await assertUnchanged(sql, "HALTED", 1);
  await db.close();
});

test("a group that still fails reports its halt code, and writes nothing", async () => {
  const { db, sql } = await haltedStore();
  await seedRaw(sql, "a", after(1000));
  const { stream, recorder } = fakeStream((n) => (n === 0 ? batch([event({ ct: after(10), id: "a" })], "past") : null));
  const result = await probeHalt({ sql, registry: testRegistry(), stream }, START, T0);
  assert.deepEqual(result, { ok: false, code: "src-ts-regressed", reseed: false });
  assertAborted(recorder);
  await assertUnchanged(sql, "HALTED", 1);
  await db.close();
});

test("no closed group within 30 batches: applied false after exactly 30 reads, and the stream aborted", async () => {
  const { db, sql } = await haltedStore();
  const { stream, recorder } = fakeStream(() => batch([], null));
  assert.deepEqual(await probeHalt({ sql, registry: testRegistry(), stream }, START, T0), { ok: true, applied: false });
  assert.equal(recorder.reads, 30);
  assertAborted(recorder);
  await assertUnchanged(sql, "HALTED");
  await db.close();
});

test("the 30-batch limit waits for an open group: a transaction spread over more batches still applies", async () => {
  // The run loop applies any group the grouper accepts (up to its own event
  // and byte limits), so the probe must too, or such a halt could never clear.
  const { db, sql } = await haltedStore();
  const spread = 45;
  const { stream, recorder } = fakeStream((n) => {
    if (n < spread) return batch([txnEvent(1, 1, { ct: after(10), id: `t${n}` })], "last");
    if (n === spread) return batch([], "past");
    return null;
  });
  assert.deepEqual(await probeHalt({ sql, registry: testRegistry(), stream }, START, T0), { ok: true, applied: true });
  assert.equal(recorder.reads, spread + 1);
  assertAborted(recorder);
  await assertUnchanged(sql, "HALTED");
  await db.close();
});

test("a rebuilt post-image is checked against the source in the probe too", async () => {
  const { db, sql } = await haltedStore();
  await seedRaw(sql, "a", after(1), docBytes("a", 0));
  const update = () => batch([event({ op: "update", ct: after(10), id: "a", full: null })], "past");
  const checked = fakeStream((n) => (n === 0 ? update() : null));
  const reads: Array<{ ns: string; at: { t: number; i: number } }> = [];
  const images: NonNullable<ProbeParts["images"]> = {
    read: async (ns, _key, at) => {
      reads.push({ ns, at });
      // The source's image: the delta sets v to the sentinel value.
      return docBytesWith("a", SENTINEL_VALUE);
    },
  };
  assert.deepEqual(await probeHalt({ sql, registry: testRegistry(), images, stream: checked.stream }, START, T0), {
    ok: true,
    applied: true,
  });
  assert.deepEqual(reads, [{ ns: "d.c", at: { t: after(10)[0], i: after(10)[1] } }]);

  // Without the source check, the same group cannot be proven and the cause persists.
  const unchecked = fakeStream((n) => (n === 0 ? update() : null));
  assert.deepEqual(await probeHalt({ sql, registry: testRegistry(), stream: unchecked.stream }, START, T0), {
    ok: false,
    code: "image-rebuild-unverified",
    reseed: false,
  });
  await assertUnchanged(sql, "HALTED", 1);
  await db.close();
});

test("a stream that ends, or only closes groups at or below T0, gives applied false", async () => {
  const { db, sql } = await haltedStore();
  const ended = fakeStream(() => null);
  assert.deepEqual(await probeHalt({ sql, registry: testRegistry(), stream: ended.stream }, START, T0), { ok: true, applied: false });
  assertAborted(ended.recorder);

  const skipped = fakeStream((n) => (n === 0 ? batch([event({ ct: [T0.t, T0.i], id: "a" })], "past") : null));
  assert.deepEqual(await probeHalt({ sql, registry: testRegistry(), stream: skipped.stream }, START, T0), {
    ok: true,
    applied: false,
  });
  await assertUnchanged(sql, "HALTED");
  await db.close();
});

test("a lost resume point is a re-seed verdict; a capture or unknown failure is not", async () => {
  const { db, sql } = await haltedStore();
  const lost = new MongoServerError({ ok: 0, code: 286, codeName: "ChangeStreamHistoryLost", errmsg: `resume of ${SENTINEL_ID}` });
  for (const [source, expected] of [
    [() => lost, { ok: false, code: "ChangeStreamHistoryLost", reseed: true }],
    [() => batch([event({ ct: null })], "past"), { ok: false, code: "malformed-event", reseed: false }],
    [() => new TypeError(SENTINEL_VALUE), { ok: false, code: "unexpected-error", reseed: false }],
  ] as const) {
    const { stream, recorder } = fakeStream(source);
    const result = await probeHalt({ sql, registry: testRegistry(), stream }, START, T0);
    assert.deepEqual(result, expected);
    assertAborted(recorder);
    assert.ok(!JSON.stringify(result).includes(SENTINEL_ID) && !JSON.stringify(result).includes(SENTINEL_VALUE));
  }
  await assertUnchanged(sql, "HALTED");
  await db.close();
});

test("a store that left HALTED before the probe's transaction is halt-changed, and nothing is written", async () => {
  const { db, sql } = await haltedStore(false);
  const { stream, recorder } = fakeStream((n) => (n === 0 ? batch([event({ ct: after(10), id: "a" })], "past") : null));
  assert.deepEqual(await probeHalt({ sql, registry: testRegistry(), stream }, START, T0), {
    ok: false,
    code: "halt-changed",
    reseed: false,
  });
  assertAborted(recorder);
  await assertUnchanged(sql, "STREAMING");
  await db.close();
});

/** A raw.docs row for d.c document `id` at clusterTime `at`, as an earlier group would leave it. */
async function seedRaw(
  sql: ReturnType<typeof pgliteSqlClient>,
  id: string,
  at: [number, number],
  doc: Uint8Array = new Uint8Array([5, 0, 0, 0, 0]),
) {
  await sql.query(
    `INSERT INTO raw.docs (ns, id, doc, cluster_time, token, sha256)
     VALUES ('d.c', $1::bytea, $2::bytea, $3::bigint, $4::bytea, $5::bytea)`,
    [keyBytes(id), doc, tsToInt64({ t: at[0], i: at[1] }), new Uint8Array([5, 0, 0, 0, 0]), new Uint8Array(32)],
  );
}

/** The post-image doc(id) with its value field set to `value`, as the source would hold it. */
function docBytesWith(id: string, value: string): Uint8Array {
  return BSON.serialize(new Map<string, unknown>([["_id", `${SENTINEL_ID}-${id}`], ["v", value]]));
}
