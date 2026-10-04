// The reverse mirror's rejections and HALTED state (#3016 V3; plan section
// 8.1, ADR-0002 "Rejections and the HALTED state"), written once and run on
// two engines against memoryTarget(): PGlite in `npm test`
// (test/reverse-halt.test.ts) and a real postgres:17 in the pg tier
// (test/pg/reverse-halt.pg.test.ts), which also passes a second-connection
// factory for the two-consumer case. The rs0 tier
// (test/rs0/reverse-halt.rs0.test.ts) proves the real server codes.
//
// The runner here has a fake clock, sleep and alert sink; its halt port is
// the real markReverseHalted on the harness's database. Every value is
// synthetic, and every halt case plants one in the driver error to prove it
// never reaches the row, the page or a report line.

import assert from "node:assert/strict";
import { test } from "node:test";

import { BSON, MongoServerError } from "mongodb";

import { quoteIdent } from "../../../../packages/db/src/index.ts";
import type { Alert } from "../../src/ops/types.ts";
import { objectIdKey } from "../../src/reverse/codec.ts";
import {
  createReverseConsumer,
  ReverseError,
  type ReverseConsumer,
  type ReverseConsumerOptions,
  type ReverseNamespace,
} from "../../src/reverse/consumer.ts";
import type { ReverseTarget } from "../../src/reverse/mongo-writer.ts";
import { createReverseRunner, type ReverseRunner } from "../../src/reverse/runner.ts";
import { applyReverseSchema } from "../../src/reverse/schema.ts";
import {
  clearReverseHalt,
  loadReverseState,
  markReverseHalted,
  ReverseStateError,
  type ReverseStateRow,
} from "../../src/reverse/state.ts";
import { SqlError, type SqlClient, type SqlQueryable } from "../../src/sql/client.ts";
import {
  accountsNamespace,
  asRole,
  ID_A,
  ID_B,
  ID_C,
  insertAccount,
  insertOutbox,
  memoryTarget,
  oid,
  opDoc,
  outboxKeys,
  outboxSeqs,
  prepareAccounts,
  setOwners,
  uniqueChain,
  updateAccount,
  withDb,
  type ConsumerHarness,
  type MakeConsumerSql,
  type MemoryTarget,
  type SecondClient,
} from "./reverse-consumer-suite.ts";
import { ACCOUNTS_NS } from "./reverse-enqueue-suite.ts";

const PLANTED = "synthetic-planted-value@example.invalid";
const PLANTED_RE = /example\.invalid|planted/;

/** A Mongo server error as the driver throws it: its message, keyValue and errInfo all quote the value. */
function serverError(code: number): MongoServerError {
  return new MongoServerError({
    message: `synthetic server error ${code} near { email: "${PLANTED}" }`,
    code,
    keyValue: { email: PLANTED },
    errInfo: { details: { schemaRulesNotSatisfied: [{ consideredValue: PLANTED }] } },
  });
}

/** What the driver throws when the network drops: a class name and a message naming the peer. */
const networkError = () => Object.assign(new Error(`connection to ${PLANTED} closed`), { name: "MongoNetworkError" });

interface Rig {
  readonly consumer: ReverseConsumer;
  readonly runner: ReverseRunner;
  readonly pages: Alert[];
  readonly reports: string[];
  readonly sleeps: number[];
}

/** A consumer and its runner: random() = 1, a clock only sleeps move, the real halt mark on `sql`. */
function rig(
  sql: SqlClient,
  target: ReverseTarget,
  options: Partial<Omit<ReverseConsumerOptions, "sql" | "target">> & { readonly markSql?: SqlClient } = {},
): Rig {
  const { markSql = sql, ...consumerOptions } = options;
  const consumer = createReverseConsumer({ sql, target, namespaces: [accountsNamespace()], ...consumerOptions });
  const pages: Alert[] = [];
  const reports: string[] = [];
  const sleeps: number[] = [];
  let clock = 0;
  const runner = createReverseRunner({
    consumer,
    sql: markSql,
    alerts: {
      async send(alert) {
        pages.push(alert);
      },
    },
    report: (line) => reports.push(line),
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    now: () => clock,
    random: () => 1,
  });
  return { consumer, runner, pages, reports, sleeps };
}

/** A SqlClient that records every statement its transactions run. */
function recording(inner: SqlClient): SqlClient & { readonly texts: string[] } {
  const texts: string[] = [];
  return {
    texts,
    query: (text, params) => inner.query(text, params),
    transaction: (fn) =>
      inner.transaction((tx) =>
        fn({
          query<Row extends Record<string, unknown>>(text: string, params?: Parameters<SqlQueryable["query"]>[1]) {
            texts.push(text);
            return tx.query<Row>(text, params);
          },
        }),
      ),
  };
}

async function rejectsReverse(promise: Promise<unknown>, code: string, detail?: number | string | null): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ReverseError, `expected a ReverseError ${code}, got ${String(error)}`);
    assert.equal(error.code, code);
    if (detail !== undefined) assert.equal(error.detail, detail);
    return true;
  });
}

async function rejectsState(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => error instanceof ReverseStateError && error.code === code, code);
}

async function rejectsSql(promise: Promise<unknown>, sqlState: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => error instanceof SqlError && error.sqlState === sqlState, sqlState);
}

/** The row, the pages and the report lines hold no planted value. */
function assertValueFree(row: ReverseStateRow, r: Pick<Rig, "pages" | "reports">): void {
  assert.doesNotMatch(JSON.stringify({ row, pages: r.pages, reports: r.reports }), PLANTED_RE);
}

/** The two-document fixture: profile PG-owned, A and B updated, so two outbox rows. */
async function twoUpdates(sql: SqlClient): Promise<void> {
  await prepareAccounts(sql);
  await insertAccount(sql, ID_A, { displayName: "Synthetic A" });
  await insertAccount(sql, ID_B, { displayName: "Synthetic B" });
  await setOwners(sql, { profile: "pg" });
  await updateAccount(sql, ID_A, `"displayName" = 'Synthetic A2'`);
  await updateAccount(sql, ID_B, `"displayName" = 'Synthetic B2'`);
}

/** Halts the runner on a permanent E11000 for B; returns the rig and the target. */
async function haltOnDuplicate(sql: SqlClient): Promise<{ readonly r: Rig; readonly target: MemoryTarget; readonly seqs: string[] }> {
  await twoUpdates(sql);
  const seqs = await outboxSeqs(sql);
  const target = memoryTarget();
  target.failWhen((op) => opDoc(op) === ID_B, serverError(11000));
  const r = rig(sql, target);
  const step = await r.runner.step();
  assert.equal(step.kind, "halted");
  return { r, target, seqs };
}

const MIRROR_CONSUMER_COLUMNS = [
  "id",
  "state",
  "halt_code",
  "halt_kind",
  "halt_ns",
  "halt_detail",
  "halted_at",
  "cleared_at",
  "cleared_reason",
  "cleared_by",
  "updated_at",
];

// ------------------------------------------------------------------ suite

export function reverseHaltSuite(makeSql: MakeConsumerSql, label: string, secondClient?: SecondClient): void {
  test(`${label}: Mongo rejections 11000, 121, 10334 and 13 halt as rejection, keep every row, page once, store no value`, async () => {
    for (const code of [11000, 121, 10334, 13]) {
      await withDb(makeSql, async ({ sql }) => {
        await twoUpdates(sql);
        const before = await outboxSeqs(sql);
        const target = memoryTarget();
        // B's E11000 is permanent: nothing in the batch releases the value.
        target.failWhen((op) => opDoc(op) === ID_B, serverError(code));
        const r = rig(sql, target);

        const step = await r.runner.step();

        assert.ok(step.kind === "halted", String(code));
        assert.equal(step.haltKind, "rejection");
        assert.equal(step.marked, true);
        const row = await loadReverseState(sql);
        assert.equal(row.state, "HALTED");
        assert.equal(row.haltCode, "mongo-write-failed");
        assert.equal(row.haltKind, "rejection");
        assert.equal(row.haltNs, ACCOUNTS_NS);
        assert.equal(row.haltDetail, String(code));
        assert.ok(row.haltedAt instanceof Date);
        assert.deepEqual(await outboxSeqs(sql), before, `every row kept (${code})`);
        assert.deepEqual(r.pages, [{ kind: "halt", code: `reverse.mongo-write-failed.${code}`, ns: ACCOUNTS_NS }]);
        assertValueFree(row, r);
      });
    }
  });

  test(`${label}: refusals halt as refusal with zero writes and every row kept`, async () => {
    const notProjectable: ReverseNamespace = {
      ...accountsNamespace(),
      codec: {
        key: objectIdKey,
        // Two top-level fields named "a": a JS object cannot carry the document.
        read: async (_tx, docId) => {
          const id = BSON.serialize({ _id: oid(docId) });
          const a1 = BSON.serialize({ a: 1 });
          const a2 = BSON.serialize({ a: 2 });
          const body = [id.subarray(4, id.length - 1), a1.subarray(4, a1.length - 1), a2.subarray(4, a2.length - 1)];
          const size = 4 + body.reduce((sum, part) => sum + part.length, 0) + 1;
          const out = new Uint8Array(size);
          new DataView(out.buffer).setInt32(0, size, true);
          let at = 4;
          for (const part of body) {
            out.set(part, at);
            at += part.length;
          }
          return out;
        },
      },
    };
    const cases: [string, string | null, (sql: SqlClient) => Promise<void>, ReverseNamespace?][] = [
      [
        "group-not-pg-owned",
        "core",
        async (sql) => {
          await setOwners(sql, { profile: "pg" });
          await insertOutbox(sql, ID_A, "core");
        },
      ],
      [
        "extras-group-partial",
        "core",
        async (sql) => {
          await setOwners(sql, { core: "pg", profile: "mongo", links: "mongo" });
          await updateAccount(sql, ID_A, "tier = 'platinum'");
        },
      ],
      [
        "document-not-projectable",
        null,
        async (sql) => {
          await setOwners(sql, { profile: "pg" });
          await updateAccount(sql, ID_A, `"displayName" = 'Synthetic A2'`);
        },
        notProjectable,
      ],
      [
        "key-invalid",
        null,
        async (sql) => {
          await setOwners(sql, { profile: "pg" });
          await insertOutbox(sql, "not-an-object-id", "profile");
        },
      ],
    ];
    for (const [code, detail, arrange, namespace] of cases) {
      await withDb(makeSql, async ({ sql }) => {
        await prepareAccounts(sql);
        await insertAccount(sql, ID_A, { tier: "gold", displayName: "Synthetic A" });
        await arrange(sql);
        const before = await outboxSeqs(sql);
        const target = memoryTarget();
        const r = rig(sql, target, namespace === undefined ? {} : { namespaces: [namespace] });

        const step = await r.runner.step();

        assert.ok(step.kind === "halted", code);
        assert.equal(step.haltKind, "refusal", code);
        const row = await loadReverseState(sql);
        assert.equal(row.state, "HALTED", code);
        assert.equal(row.haltCode, code);
        assert.equal(row.haltKind, "refusal");
        assert.equal(row.haltDetail, detail);
        assert.deepEqual(target.log, [], `${code}: zero writes`);
        assert.deepEqual(await outboxSeqs(sql), before, code);
        assert.deepEqual(r.pages, [{ kind: "halt", code: detail === null ? `reverse.${code}` : `reverse.${code}.${detail}`, ns: ACCOUNTS_NS }]);
        assertValueFree(row, r);
      });
    }
  });

  test(`${label}: a missing state row rejects consumer-state-missing before the outbox; the mark fails not-installed and the runner still pages`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await twoUpdates(sql);
      await sql.query("DELETE FROM sync.mirror_consumer");
      const before = await outboxSeqs(sql);
      const recorder = recording(sql);
      const target = memoryTarget();
      const r = rig(recorder, target, { markSql: sql });

      await rejectsReverse(r.consumer.consumeBatch(), "consumer-state-missing", null);
      const step = await r.runner.step();

      assert.ok(step.kind === "halted");
      assert.equal(step.haltKind, "refusal");
      assert.equal(step.marked, null);
      assert.deepEqual(r.pages, [{ kind: "halt", code: "reverse.consumer-state-missing", ns: null }]);
      assert.ok(r.reports.some((line) => /marking HALTED failed \(ReverseStateError\)/.test(line)), JSON.stringify(r.reports));
      assert.ok(recorder.texts.every((text) => !/mirror_outbox/.test(text)), JSON.stringify(recorder.texts));
      assert.deepEqual(target.log, []);
      assert.deepEqual(await outboxSeqs(sql), before);
      await rejectsState(loadReverseState(sql), "not-installed");
      await rejectsState(markReverseHalted(sql, { code: "consumer-state-missing", kind: "refusal", ns: null, detail: null }), "not-installed");
    });
  });

  test(`${label}: while HALTED the next batch rejects consumer-halted before reading the outbox, writes nothing, and pages no more`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      const { r } = await haltOnDuplicate(sql);
      assert.equal(r.pages.length, 1);

      // A row enqueued after the halt stays.
      await insertAccount(sql, ID_C, { displayName: "Synthetic C" });
      await updateAccount(sql, ID_C, `"displayName" = 'Synthetic C2'`);
      const before = await outboxSeqs(sql);
      const recorder = recording(sql);
      const target = memoryTarget();
      const next = rig(recorder, target, { markSql: sql });

      await rejectsReverse(next.consumer.consumeBatch(), "consumer-halted", "mongo-write-failed");
      assert.equal((await next.runner.step()).kind, "halted-elsewhere");
      assert.equal((await next.runner.step()).kind, "halted-elsewhere");

      assert.deepEqual(target.log, []);
      assert.deepEqual(await outboxSeqs(sql), before);
      assert.ok(recorder.texts.length > 0);
      assert.ok(
        recorder.texts.every((text) => !/mirror_outbox|ownership/.test(text)),
        `no outbox or ownership read: ${JSON.stringify(recorder.texts)}`,
      );
      assert.deepEqual(next.pages, [], "no second page");
      assert.equal(r.pages.length, 1);
      assert.equal((await loadReverseState(sql)).haltDetail, "11000", "the first cause stays");
    });
  });

  test(`${label}: a transient failure twice, then success, drains with no halt; a transient failure forever halts as transient`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await twoUpdates(sql);
      const target = memoryTarget();
      let failures = 0;
      target.failWhen(() => {
        if (failures >= 2) return false;
        failures += 1;
        return true;
      }, networkError());
      const r = rig(sql, target);

      const kinds = [];
      for (let i = 0; i < 3; i += 1) kinds.push((await r.runner.step()).kind);

      assert.deepEqual(kinds, ["retry", "retry", "batch"]);
      assert.deepEqual(r.sleeps, [500, 1_000]);
      assert.deepEqual(await outboxKeys(sql), []);
      assert.equal((await loadReverseState(sql)).state, "RUNNING");
      assert.deepEqual(r.pages, []);
      assert.doesNotMatch(r.reports.join("\n"), PLANTED_RE);
    });

    await withDb(makeSql, async ({ sql }) => {
      await twoUpdates(sql);
      const before = await outboxSeqs(sql);
      const target = memoryTarget();
      target.failWhen(() => true, networkError());
      const r = rig(sql, target);

      let step = await r.runner.step();
      for (let i = 0; i < 50 && step.kind === "retry"; i += 1) step = await r.runner.step();

      assert.ok(step.kind === "halted");
      assert.equal(step.haltKind, "transient");
      const row = await loadReverseState(sql);
      assert.equal(row.state, "HALTED");
      assert.equal(row.haltCode, "mongo-write-failed");
      assert.equal(row.haltKind, "transient");
      assert.equal(row.haltDetail, "MongoNetworkError");
      assert.deepEqual(r.pages, [{ kind: "halt", code: "reverse.mongo-write-failed.MongoNetworkError", ns: ACCOUNTS_NS }]);
      assert.deepEqual(await outboxSeqs(sql), before);
      assertValueFree(row, r);
    });
  });

  test(`${label}: clear-halt is a compare-and-set on the code; after the fix and the clear the kept rows drain`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      const { target } = await haltOnDuplicate(sql);
      const operator = "synthetic.operator";

      await rejectsState(clearReverseHalt(sql, { reason: "sql-failed", operator }), "halt-changed");
      await rejectsState(clearReverseHalt(sql, { reason: "mongo-write-failed", operator: "Synthetic Operator" }), "bad-operator");
      await rejectsState(clearReverseHalt(sql, { reason: "mongo-write-failed", operator: "" }), "bad-operator");
      await rejectsState(clearReverseHalt(sql, { reason: "Mongo Write Failed", operator }), "bad-reason");
      await rejectsState(clearReverseHalt(sql, { reason: `mongo-write-failed ${PLANTED}`, operator }), "bad-reason");
      assert.equal((await loadReverseState(sql)).state, "HALTED", "every refused clear wrote nothing");

      await clearReverseHalt(sql, { reason: "mongo-write-failed", operator });
      const cleared = await loadReverseState(sql);
      assert.equal(cleared.state, "RUNNING");
      assert.equal(cleared.clearedReason, "mongo-write-failed");
      assert.equal(cleared.clearedBy, operator);
      assert.ok(cleared.clearedAt instanceof Date);
      assert.equal(cleared.haltCode, null);
      assert.equal(cleared.haltKind, null);
      assert.equal(cleared.haltNs, null);
      assert.equal(cleared.haltDetail, null);

      // A RUNNING row has nothing to clear.
      await rejectsState(clearReverseHalt(sql, { reason: "mongo-write-failed", operator }), "halt-changed");

      // The cause is fixed: the kept rows drain and Mongo converges.
      target.failWhen(null);
      const r = rig(sql, target);
      const step = await r.runner.step();
      assert.ok(step.kind === "batch");
      assert.equal(step.rows, 2);
      assert.deepEqual(await outboxKeys(sql), []);
      assert.equal(target.get(ACCOUNTS_NS, oid(ID_A))!.displayName, "Synthetic A2");
      assert.equal(target.get(ACCOUNTS_NS, oid(ID_B))!.displayName, "Synthetic B2");
      assert.deepEqual(r.pages, []);
    });
  });

  test(`${label}: a second mark while HALTED keeps the first cause; a value-like halt column fails its CHECK (23514)`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await haltOnDuplicate(sql);
      const first = await loadReverseState(sql);

      assert.equal(await markReverseHalted(sql, { code: "sql-failed", kind: "unexpected", ns: null, detail: "42501" }), false);
      assert.deepEqual(await loadReverseState(sql), first);

      for (const assignment of [
        `halt_detail = '${PLANTED}'`,
        "halt_detail = 'two words'",
        "halt_code = 'E11000 duplicate key'",
        "halt_ns = 'not a namespace'",
        "halt_kind = 'other'",
        "state = 'PAUSED'",
        "cleared_by = 'Synthetic Operator'",
      ]) {
        await rejectsSql(sql.query(`UPDATE sync.mirror_consumer SET ${assignment} WHERE id = 1`), "23514");
      }
      assert.deepEqual(await loadReverseState(sql), first);
    });

    await withDb(makeSql, async ({ sql }) => {
      await prepareAccounts(sql);
      // A namespace or detail outside its shape is stored as NULL; a bad code or kind is refused.
      await rejectsState(markReverseHalted(sql, { code: "Not A Code", kind: "rejection", ns: null, detail: null }), "bad-reason");
      await rejectsState(
        markReverseHalted(sql, { code: "mongo-write-failed", kind: "other" as never, ns: null, detail: null }),
        "bad-reason",
      );
      assert.equal(
        await markReverseHalted(sql, { code: "mongo-write-failed", kind: "rejection", ns: `db.${PLANTED} x`, detail: `${PLANTED} x` }),
        true,
      );
      const row = await loadReverseState(sql);
      assert.equal(row.state, "HALTED");
      assert.equal(row.haltNs, null);
      assert.equal(row.haltDetail, null);
      assert.doesNotMatch(JSON.stringify(row), PLANTED_RE);
    });
  });

  test(`${label}: a unique value whose holder is outside a full batch grows the batch up to maxBatchSize`, async () => {
    // B takes the value A releases, and B's first row comes first.
    const arrange = async (sql: SqlClient, ids: readonly string[]) => {
      await prepareAccounts(sql);
      for (const id of ids) await insertAccount(sql, id, { displayName: "Synthetic" });
      await setOwners(sql, { profile: "pg" });
      for (const id of ids) await updateAccount(sql, id, `"displayName" = 'Synthetic 2'`);
    };

    await withDb(makeSql, async ({ sql }) => {
      await arrange(sql, [ID_B, ID_A]);
      const target = memoryTarget();
      target.failWhen(uniqueChain(new Map([[ID_B, ID_A]])), serverError(11000));
      const r = rig(sql, target, { batchSize: 1, maxBatchSize: 4 });

      const step = await r.runner.step();

      assert.ok(step.kind === "batch", step.kind);
      assert.equal(step.rows, 2);
      // Limit 1: B refused, grow. Limit 2: B refused, A written, B written.
      assert.deepEqual(target.log.map(opDoc), [ID_B, ID_B, ID_A, ID_B]);
      assert.deepEqual(await outboxKeys(sql), []);
      assert.equal((await loadReverseState(sql)).state, "RUNNING");
      assert.deepEqual(r.pages, []);
    });

    // maxBatchSize 1: no growth, so the E11000 halts.
    await withDb(makeSql, async ({ sql }) => {
      await arrange(sql, [ID_B, ID_A]);
      const before = await outboxSeqs(sql);
      const target = memoryTarget();
      target.failWhen(uniqueChain(new Map([[ID_B, ID_A]])), serverError(11000));
      const r = rig(sql, target, { batchSize: 1, maxBatchSize: 1 });

      const step = await r.runner.step();

      assert.ok(step.kind === "halted");
      assert.equal(step.page, "reverse.mongo-write-failed.11000");
      assert.deepEqual(target.log.map(opDoc), [ID_B]);
      assert.deepEqual(await outboxSeqs(sql), before);
    });

    // The holder's first row is beyond the cap: limit 1, then 2 (B, C), then halt.
    await withDb(makeSql, async ({ sql }) => {
      await arrange(sql, [ID_B, ID_C, ID_A]);
      const before = await outboxSeqs(sql);
      const target = memoryTarget();
      target.failWhen(uniqueChain(new Map([[ID_B, ID_A]])), serverError(11000));
      const r = rig(sql, target, { batchSize: 1, maxBatchSize: 2 });

      const step = await r.runner.step();

      assert.ok(step.kind === "halted");
      assert.equal(step.haltKind, "rejection");
      assert.deepEqual(target.log.map(opDoc), [ID_B, ID_B, ID_C, ID_B]);
      assert.deepEqual(await outboxSeqs(sql), before);
      assert.equal(r.pages.length, 1);
    });

    // A batch that is not full holds every row there is: it never grows.
    await withDb(makeSql, async ({ sql }) => {
      await arrange(sql, [ID_B]);
      const target = memoryTarget();
      target.failWhen((op) => opDoc(op) === ID_B, serverError(11000));
      const consumer = rig(sql, target, { batchSize: 2, maxBatchSize: 4 }).consumer;

      await rejectsReverse(consumer.consumeBatch(), "mongo-write-failed", 11000);
      assert.deepEqual(target.log.map(opDoc), [ID_B]);
    });
  });

  test(`${label}: the schema applies twice without change, and a fresh row is RUNNING`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      const constraints = async () =>
        (
          await sql.query<{ conname: string }>(
            "SELECT conname FROM pg_constraint WHERE conrelid = 'sync.mirror_consumer'::regclass ORDER BY conname",
          )
        ).rows.map((row) => row.conname);
      const columns = async () =>
        (
          await sql.query<{ column_name: string }>(
            "SELECT column_name FROM information_schema.columns WHERE table_schema = 'sync' AND table_name = 'mirror_consumer' ORDER BY ordinal_position",
          )
        ).rows.map((row) => row.column_name);

      await applyReverseSchema(sql);
      const once = { constraints: await constraints(), columns: await columns() };
      await applyReverseSchema(sql);
      await applyReverseSchema(sql);

      assert.deepEqual({ constraints: await constraints(), columns: await columns() }, once);
      assert.deepEqual(once.columns, MIRROR_CONSUMER_COLUMNS);
      assert.equal((await sql.query("SELECT 1 FROM sync.mirror_consumer")).rows.length, 1);
      const row = await loadReverseState(sql);
      assert.equal(row.state, "RUNNING");
      assert.equal(row.haltCode, null);
      assert.equal(row.clearedAt, null);
      assert.ok(row.updatedAt instanceof Date);

      // A HALTED row survives a re-apply.
      assert.equal(await markReverseHalted(sql, { code: "outbox-changed", kind: "refusal", ns: null, detail: 3 }), true);
      await applyReverseSchema(sql);
      const halted = await loadReverseState(sql);
      assert.equal(halted.state, "HALTED");
      assert.equal(halted.haltDetail, "3");
    });
  });

  test(`${label}: the documented grants plus SELECT on sync.mirror_consumer consume, check and mark; without SELECT the runner pages anyway`, async () => {
    await withDb(makeSql, async ({ sql, roles }) => {
      await prepareAccounts(sql);
      const role = quoteIdent(roles.reverse);
      await sql.query(`CREATE ROLE ${role} NOLOGIN`);
      await sql.query(`GRANT USAGE ON SCHEMA sync, app TO ${role}`);
      await sql.query(`GRANT SELECT ON app.accounts, app.accounts__links TO ${role}`);
      await sql.query(`GRANT SELECT ON sync.ownership TO ${role}`);
      await sql.query(`GRANT SELECT, DELETE ON sync.mirror_outbox TO ${role}`);
      await sql.query(`GRANT SELECT, UPDATE ON sync.mirror_consumer TO ${role}`);
      await insertAccount(sql, ID_A, { displayName: "Synthetic A" });
      await setOwners(sql, { profile: "pg" });
      await updateAccount(sql, ID_A, `"displayName" = 'Synthetic A2'`);
      const target = memoryTarget();

      // Consume, then mark, then the check refuses the next batch.
      const consumed = await asRole(sql, roles.reverse, () => rig(sql, target).runner.step());
      assert.ok(consumed.kind === "batch");
      assert.equal(consumed.rows, 1);
      assert.equal(
        await asRole(sql, roles.reverse, () =>
          markReverseHalted(sql, { code: "mongo-write-failed", kind: "rejection", ns: ACCOUNTS_NS, detail: 11000 }),
        ),
        true,
      );
      await updateAccount(sql, ID_A, `"displayName" = 'Synthetic A3'`);
      await asRole(sql, roles.reverse, () => rejectsReverse(rig(sql, target).consumer.consumeBatch(), "consumer-halted"));
      // Clearing is the operator's step, not the consumer's.
      await clearReverseHalt(sql, { reason: "mongo-write-failed", operator: "synthetic.operator" });

      // Without SELECT the state check fails (42501); so does the mark, and the runner still pages.
      await sql.query(`REVOKE SELECT ON sync.mirror_consumer FROM ${role}`);
      const r = rig(sql, target);
      const step = await asRole(sql, roles.reverse, () => r.runner.step());
      assert.ok(step.kind === "halted");
      assert.equal(step.code, "sql-failed");
      assert.equal(step.haltKind, "unexpected");
      assert.equal(step.marked, null);
      assert.deepEqual(r.pages, [{ kind: "halt", code: "reverse.sql-failed.42501", ns: null }]);
      assert.ok(r.reports.some((line) => /marking HALTED failed/.test(line)), JSON.stringify(r.reports));
      assert.equal((await loadReverseState(sql)).state, "RUNNING");
      assert.deepEqual(await outboxKeys(sql), [`${ID_A}/profile`]);
    });
  });

  // ------------------------------------------------- a real server (pg)

  const onServer = (name: string, body: (h: ConsumerHarness, second: SqlClient & { end(): Promise<void> }) => Promise<void>) => {
    if (secondClient === undefined) {
      test(`${label}: ${name}`, { skip: "needs a second connection; the pg tier runs it" }, () => {});
      return;
    }
    test(`${label}: ${name}`, async () => {
      await withDb(makeSql, async (h) => {
        const second = secondClient(h);
        try {
          await body(h, second);
        } finally {
          await second.end();
        }
      });
    });
  };

  onServer("consumer B is busy while A halts; after A marks, B's batch rejects consumer-halted without reading the outbox", async ({ sql }, second) => {
    await twoUpdates(sql);
    const before = await outboxSeqs(sql);
    const recorder = recording(second);
    const b = rig(recorder, memoryTarget(), { markSql: second });
    const inner = memoryTarget();
    inner.failWhen((op) => opDoc(op) === ID_B, serverError(11000));
    let during: string | null = null;
    // A's target runs B's step while A holds the lock, mid-batch.
    const target: ReverseTarget = {
      async write(op) {
        if (during === null) during = (await b.runner.step()).kind;
        return inner.write(op);
      },
    };
    const a = rig(sql, target);

    const halted = await a.runner.step();

    assert.equal(during, "busy");
    assert.ok(halted.kind === "halted");
    assert.equal(halted.marked, true);
    assert.equal(a.pages.length, 1);
    recorder.texts.length = 0;
    assert.equal((await b.runner.step()).kind, "halted-elsewhere");
    assert.ok(recorder.texts.every((text) => !/mirror_outbox/.test(text)), JSON.stringify(recorder.texts));
    assert.deepEqual(b.pages, []);
    assert.deepEqual(await outboxSeqs(sql), before);
  });
}
