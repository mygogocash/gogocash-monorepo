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
import { setTimeout as delay } from "node:timers/promises";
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
const ID_D = "65d0000000000000000000d4";
const ID_E = "65d0000000000000000000e5";
const WALLETS_NS = "gogocash.wallets";
const OPERATOR = "synthetic.operator";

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

/** A SqlClient whose transactions run `before` ahead of each statement `when` matches, then the statement. */
function interceptor(
  inner: SqlClient,
  when: (text: string) => boolean,
  before: (text: string) => Promise<void>,
): SqlClient {
  return {
    query: (text, params) => inner.query(text, params),
    transaction: (fn) =>
      inner.transaction((tx) =>
        fn({
          async query<Row extends Record<string, unknown>>(text: string, params?: Parameters<SqlQueryable["query"]>[1]) {
            if (when(text)) await before(text);
            return tx.query<Row>(text, params);
          },
        }),
      ),
  };
}

/** A namespace whose codec read throws `error` on its first `times` calls, then reads as accountsNamespace() does. */
function flakyRead(error: unknown, times = 1): ReverseNamespace {
  const base = accountsNamespace();
  let failures = 0;
  return {
    ...base,
    codec: {
      key: base.codec.key,
      read: async (tx, docId) => {
        if (failures < times) {
          failures += 1;
          throw error;
        }
        return base.codec.read(tx, docId);
      },
    },
  };
}

/** `promise`'s outcome, its rejection as a value, or 'waited' after `ms`. The timer never outlives the race. */
async function within<T>(promise: Promise<T>, ms: number): Promise<T | unknown> {
  const timer = new AbortController();
  try {
    return await Promise.race([
      promise.then(
        (value) => value,
        (error: unknown) => error,
      ),
      delay(ms, "waited", { signal: timer.signal }),
    ]);
  } finally {
    timer.abort();
  }
}

/**
 * Holds LOCK TABLE sync.mirror_consumer IN EXCLUSIVE MODE on `client`, as a
 * consumer's batch does, until release(). Resolves once the lock is held.
 */
async function holdBatchLock(client: SqlClient): Promise<{ release(): Promise<void> }> {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held!: () => void;
  const locked = new Promise<void>((resolve) => {
    held = resolve;
  });
  const holder = client.transaction(async (tx) => {
    await tx.query("LOCK TABLE sync.mirror_consumer IN EXCLUSIVE MODE");
    held();
    await released;
  });
  await Promise.race([locked, holder]);
  return {
    async release() {
      release();
      await holder;
    },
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
  "cleared_ns",
  "cleared_kind",
  "cleared_by",
  "updated_at",
];

async function consumerConstraints(sql: SqlQueryable): Promise<string[]> {
  const { rows } = await sql.query<{ conname: string }>(
    "SELECT conname::text AS conname FROM pg_constraint WHERE conrelid = 'sync.mirror_consumer'::regclass ORDER BY conname",
  );
  return rows.map((row) => row.conname);
}

async function consumerColumns(sql: SqlQueryable): Promise<string[]> {
  const { rows } = await sql.query<{ column_name: string }>(
    "SELECT column_name::text AS column_name FROM information_schema.columns WHERE table_schema = 'sync' AND table_name = 'mirror_consumer' ORDER BY ordinal_position",
  );
  return rows.map((row) => row.column_name);
}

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
      // A dropped connection may leave its write in flight: the first delay is the 1 s floor, not 500 ms.
      assert.deepEqual(r.sleeps, [1_000, 1_000]);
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

  test(`${label}: a codec read or a statement that loses its connection retries, then the batch lands`, async () => {
    // A connection lost under the codec's read (no SQLSTATE, with or without a transport code) is transient, not a refusal.
    for (const thrown of [new SqlError(null), new SqlError(null, "ECONNRESET")]) {
      await withDb(makeSql, async ({ sql }) => {
        await twoUpdates(sql);
        const target = memoryTarget();
        const r = rig(sql, target, { namespaces: [flakyRead(thrown)] });

        const kinds = [(await r.runner.step()).kind, (await r.runner.step()).kind];

        assert.deepEqual(kinds, ["retry", "batch"], String(thrown.transport));
        const expected = thrown.transport === null ? /reverse\.sql-failed\)/ : /reverse\.sql-failed\.ECONNRESET\)/;
        assert.match(r.reports[0]!, expected);
        assert.deepEqual(await outboxKeys(sql), []);
        assert.equal((await loadReverseState(sql)).state, "RUNNING");
        assert.deepEqual(r.pages, []);
      });
    }

    // A connection refused on the outbox read: retried with its transport code.
    await withDb(makeSql, async ({ sql }) => {
      await twoUpdates(sql);
      let refused = 0;
      const flaky = interceptor(
        sql,
        (text) => refused === 0 && /FROM sync\.mirror_outbox ORDER BY/.test(text),
        async () => {
          refused += 1;
          throw new SqlError(null, "ECONNREFUSED");
        },
      );
      const r = rig(flaky, memoryTarget(), { markSql: sql });

      assert.deepEqual([(await r.runner.step()).kind, (await r.runner.step()).kind], ["retry", "batch"]);
      assert.match(r.reports[0]!, /reverse\.sql-failed\.ECONNREFUSED\)/);
      assert.deepEqual(await outboxKeys(sql), []);
    });
  });

  test(`${label}: a host name that stops resolving (ENOTFOUND) retries and lands once it resolves; past the 60 s budget it halts as transient and pages once`, async () => {
    // Once: retried, then the batch lands with no page.
    await withDb(makeSql, async ({ sql }) => {
      await twoUpdates(sql);
      let unresolved = 0;
      const flaky = interceptor(
        sql,
        (text) => unresolved === 0 && /FROM sync\.mirror_outbox ORDER BY/.test(text),
        async () => {
          unresolved += 1;
          throw new SqlError(null, "ENOTFOUND");
        },
      );
      const r = rig(flaky, memoryTarget(), { markSql: sql });

      assert.deepEqual([(await r.runner.step()).kind, (await r.runner.step()).kind], ["retry", "batch"]);
      assert.match(r.reports[0]!, /reverse\.sql-failed\.ENOTFOUND\), transient; retry 1/);
      assert.deepEqual(await outboxKeys(sql), []);
      assert.equal((await loadReverseState(sql)).state, "RUNNING");
      assert.deepEqual(r.pages, []);
    });

    // For good: retried within the budget, then one transient halt and one page, every row kept.
    await withDb(makeSql, async ({ sql }) => {
      await twoUpdates(sql);
      const before = await outboxSeqs(sql);
      const target = memoryTarget();
      const r = rig(
        interceptor(
          sql,
          (text) => /FROM sync\.mirror_outbox ORDER BY/.test(text),
          async () => {
            throw new SqlError(null, "ENOTFOUND");
          },
        ),
        target,
        { markSql: sql },
      );

      let step = await r.runner.step();
      let retries = 0;
      for (; retries < 50 && step.kind === "retry"; retries += 1) step = await r.runner.step();

      assert.ok(step.kind === "halted");
      assert.equal(step.code, "sql-failed");
      assert.equal(step.haltKind, "transient");
      assert.equal(step.marked, true);
      assert.ok(retries > 1, `retried first (${retries})`);
      assert.ok(
        r.sleeps.reduce((sum, ms) => sum + ms, 0) >= 60_000,
        `the 60 s budget ran out first (${r.sleeps.join(", ")})`,
      );
      const row = await loadReverseState(sql);
      assert.equal(row.state, "HALTED");
      assert.equal(row.haltCode, "sql-failed");
      assert.equal(row.haltKind, "transient");
      assert.equal(row.haltDetail, "ENOTFOUND");
      assert.equal(row.haltNs, null);
      assert.deepEqual(r.pages, [{ kind: "halt", code: "reverse.sql-failed.ENOTFOUND", ns: null }]);
      assert.deepEqual(target.log, []);
      assert.deepEqual(await outboxSeqs(sql), before);
      assertValueFree(row, r);
    });
  });

  test(`${label}: a certificate that fails verification halts at once as unexpected, value-free`, async () => {
    for (const [transport, where] of [
      ["CERT_HAS_EXPIRED", "codec"],
      ["DEPTH_ZERO_SELF_SIGNED_CERT", "statement"],
      ["ERR_TLS_CERT_ALTNAME_INVALID", "statement"],
    ] as const) {
      await withDb(makeSql, async ({ sql }) => {
        await twoUpdates(sql);
        const before = await outboxSeqs(sql);
        const thrown = new SqlError(null, transport);
        const target = memoryTarget();
        const r =
          where === "codec"
            ? rig(sql, target, { namespaces: [flakyRead(thrown, Number.MAX_SAFE_INTEGER)] })
            : rig(
                interceptor(
                  sql,
                  (text) => /FROM sync\.mirror_outbox ORDER BY/.test(text),
                  async () => {
                    throw thrown;
                  },
                ),
                target,
                { markSql: sql },
              );

        const step = await r.runner.step();

        assert.ok(step.kind === "halted", transport);
        assert.equal(step.code, "sql-failed");
        assert.equal(step.haltKind, "unexpected");
        const ns = where === "codec" ? ACCOUNTS_NS : null;
        assert.deepEqual(r.pages, [{ kind: "halt", code: `reverse.sql-failed.${transport}`, ns }]);
        const row = await loadReverseState(sql);
        assert.equal(row.state, "HALTED");
        assert.equal(row.haltDetail, transport);
        assert.equal(row.haltNs, ns);
        assert.deepEqual(target.log, []);
        assert.deepEqual(await outboxSeqs(sql), before);
        assertValueFree(row, r);
      });
    }
  });

  test(`${label}: clear-halt is a compare-and-set on the whole cause (code, detail and namespace) and records it; a stale clear is refused`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      const { target } = await haltOnDuplicate(sql);
      const clear = (reason: string, ns: string | null = ACCOUNTS_NS, operator = OPERATOR) =>
        clearReverseHalt(sql, { reason, ns, operator });

      // The halt is mongo-write-failed 11000 on the accounts namespace: the family alone, another detail or another namespace is not it.
      for (const [reason, ns] of [
        ["sql-failed", ACCOUNTS_NS],
        ["mongo-write-failed", ACCOUNTS_NS],
        ["mongo-write-failed.13", ACCOUNTS_NS],
        ["mongo-write-failed.11000", WALLETS_NS],
        ["mongo-write-failed.11000", null],
      ] as const) {
        await rejectsState(clear(reason, ns), "halt-changed");
      }
      await rejectsState(clear("mongo-write-failed.11000", ACCOUNTS_NS, "Synthetic Operator"), "bad-operator");
      await rejectsState(clear("mongo-write-failed.11000", ACCOUNTS_NS, ""), "bad-operator");
      for (const reason of ["Mongo Write Failed", "mongo-write-failed 11000", `mongo-write-failed.${PLANTED}`, "mongo-write-failed.", ".11000"]) {
        await rejectsState(clear(reason), "bad-reason");
      }
      await rejectsState(clear("mongo-write-failed.11000", "not a namespace"), "bad-reason");
      await rejectsState(clear("mongo-write-failed.11000", `db.${PLANTED}`), "bad-reason");
      const halted = await loadReverseState(sql);
      assert.equal(halted.state, "HALTED", "every refused clear wrote nothing");
      assert.equal(halted.clearedAt, null);

      await clear("mongo-write-failed.11000");
      const cleared = await loadReverseState(sql);
      assert.equal(cleared.state, "RUNNING");
      assert.equal(cleared.clearedReason, "mongo-write-failed.11000");
      assert.equal(cleared.clearedNs, ACCOUNTS_NS);
      assert.equal(cleared.clearedKind, "rejection");
      assert.equal(cleared.clearedBy, OPERATOR);
      assert.ok(cleared.clearedAt instanceof Date);
      assert.equal(cleared.haltCode, null);
      assert.equal(cleared.haltKind, null);
      assert.equal(cleared.haltNs, null);
      assert.equal(cleared.haltDetail, null);
      assert.equal(cleared.haltedAt, null);

      // A RUNNING row has nothing to clear.
      await rejectsState(clear("mongo-write-failed.11000"), "halt-changed");

      // A later halt with another cause on another namespace: the clear prepared for the first is stale.
      assert.equal(await markReverseHalted(sql, { code: "mongo-write-failed", kind: "rejection", ns: WALLETS_NS, detail: 13 }), true);
      await rejectsState(clear("mongo-write-failed.11000"), "halt-changed");
      await rejectsState(clear("mongo-write-failed.13"), "halt-changed");
      const second = await loadReverseState(sql);
      assert.equal(second.haltDetail, "13");
      assert.equal(second.clearedReason, "mongo-write-failed.11000", "the last clear's record stays until the next clear");
      await clear("mongo-write-failed.13", WALLETS_NS);
      const recleared = await loadReverseState(sql);
      assert.equal(recleared.clearedReason, "mongo-write-failed.13");
      assert.equal(recleared.clearedNs, WALLETS_NS);

      // A halt with no detail and no namespace clears with the code alone and a null namespace.
      assert.equal(await markReverseHalted(sql, { code: "consumer-failed", kind: "unexpected", ns: null, detail: null }), true);
      await rejectsState(clear("consumer-failed", ACCOUNTS_NS), "halt-changed");
      await rejectsState(clear("consumer-failed.TypeError", null), "halt-changed");
      await clear("consumer-failed", null);
      const bare = await loadReverseState(sql);
      assert.equal(bare.state, "RUNNING");
      assert.equal(bare.clearedReason, "consumer-failed");
      assert.equal(bare.clearedNs, null);
      assert.equal(bare.clearedKind, "unexpected");
      assertValueFree(bare, { pages: [], reports: [] });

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
        "cleared_reason = 'mongo-write-failed 11000'",
        "cleared_ns = 'not a namespace'",
        "cleared_kind = 'other'",
        // HALTED needs its code, kind and time.
        "halt_code = NULL",
        "halt_kind = NULL",
        "halted_at = NULL",
        "state = 'RUNNING'",
        // A clear record is all there or not at all.
        `cleared_at = now()`,
        `cleared_reason = 'mongo-write-failed.11000'`,
      ]) {
        await rejectsSql(sql.query(`UPDATE sync.mirror_consumer SET ${assignment} WHERE id = 1`), "23514");
      }
      assert.deepEqual(await loadReverseState(sql), first);

      // RUNNING holds no halt column, and a clear's record stays complete.
      await clearReverseHalt(sql, { reason: "mongo-write-failed.11000", ns: ACCOUNTS_NS, operator: OPERATOR });
      const cleared = await loadReverseState(sql);
      for (const assignment of [
        "state = 'HALTED'",
        "halt_code = 'sql-failed'",
        "halt_kind = 'rejection'",
        `halt_ns = '${ACCOUNTS_NS}'`,
        "halt_detail = '11000'",
        "halted_at = now()",
        "cleared_by = NULL",
        "cleared_reason = NULL",
        "cleared_kind = NULL",
        "cleared_at = NULL",
      ]) {
        await rejectsSql(sql.query(`UPDATE sync.mirror_consumer SET ${assignment} WHERE id = 1`), "23514");
      }
      assert.deepEqual(await loadReverseState(sql), cleared);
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

    // A cap that is not a power of two times batchSize: limit 3, then min(6, 4) = 4 rows, never 6.
    await withDb(makeSql, async ({ sql }) => {
      await arrange(sql, [ID_B, ID_C, ID_D, ID_A, ID_E]);
      const target = memoryTarget();
      target.failWhen(uniqueChain(new Map([[ID_B, ID_A]])), serverError(11000));
      const r = rig(sql, target, { batchSize: 3, maxBatchSize: 4 });

      const step = await r.runner.step();

      assert.ok(step.kind === "batch", step.kind);
      assert.equal(step.rows, 4);
      // Limit 3: B refused, C and D written, B refused again: grow. Limit 4: B refused, C, D and A written, then B.
      assert.deepEqual(target.log.map(opDoc), [ID_B, ID_C, ID_D, ID_B, ID_B, ID_C, ID_D, ID_A, ID_B]);
      assert.deepEqual(await outboxKeys(sql), [`${ID_E}/profile`], "the fifth row waits for the next batch");
      assert.deepEqual(r.pages, []);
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
      const constraints = () => consumerConstraints(sql);
      const columns = () => consumerColumns(sql);

      await applyReverseSchema(sql);
      const once = { constraints: await constraints(), columns: await columns() };
      await applyReverseSchema(sql);
      await applyReverseSchema(sql);

      assert.deepEqual({ constraints: await constraints(), columns: await columns() }, once);
      assert.deepEqual(once.columns, MIRROR_CONSUMER_COLUMNS);
      for (const name of ["mirror_consumer_halt_matches_state", "mirror_consumer_clear_complete"]) {
        assert.ok(once.constraints.includes(name), `${name} in ${JSON.stringify(once.constraints)}`);
      }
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

  test(`${label}: a start on an installed schema bounds its lock waits and runs no ALTER TABLE or INSERT; a missing column comes back with its constraint`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await applyReverseSchema(sql);
      const constraints = await consumerConstraints(sql);
      const recorder = recording(sql);

      await applyReverseSchema(recorder);

      assert.ok(recorder.texts.length > 0);
      assert.match(recorder.texts[0]!, /^SET LOCAL lock_timeout = '5s'$/);
      assert.deepEqual(
        recorder.texts.filter((text) => /^\s*(ALTER|INSERT|UPDATE|DELETE)\b/i.test(text)),
        [],
        "nothing that waits for the batch lock",
      );

      // An install from before a column (V2's table, or this slice's before cleared_kind): the column and the
      // table constraint that names it come back.
      await sql.query("ALTER TABLE sync.mirror_consumer DROP COLUMN cleared_kind");
      assert.ok(!(await consumerConstraints(sql)).includes("mirror_consumer_clear_complete"));
      const again = recording(sql);
      await applyReverseSchema(again);
      assert.equal(again.texts.filter((text) => /^\s*ALTER TABLE sync\.mirror_consumer\b/.test(text)).length, 2);
      assert.deepEqual([...(await consumerColumns(sql))].sort(), [...MIRROR_CONSUMER_COLUMNS].sort());
      assert.deepEqual(await consumerConstraints(sql), constraints);
      assert.equal((await loadReverseState(sql)).state, "RUNNING");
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
      await clearReverseHalt(sql, { reason: "mongo-write-failed.11000", ns: ACCOUNTS_NS, operator: OPERATOR });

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

  onServer("a halt mark waits at most 5 s behind another consumer's batch lock, then fails 55P03 and marks nothing", async ({ sql }, second) => {
    await prepareAccounts(sql);
    const lock = await holdBatchLock(second);
    let outcome: unknown;
    let elapsed: number;
    try {
      const started = Date.now();
      outcome = await within(markReverseHalted(sql, { code: "mongo-write-failed", kind: "rejection", ns: ACCOUNTS_NS, detail: 11000 }), 20_000);
      elapsed = Date.now() - started;
    } finally {
      await lock.release();
    }
    assert.ok(outcome instanceof SqlError && outcome.sqlState === "55P03", `expected 55P03, got ${String(outcome)}`);
    assert.ok(elapsed >= 4_000 && elapsed < 20_000, `${elapsed} ms`);
    assert.equal((await loadReverseState(sql)).state, "RUNNING");
  });

  onServer("a start re-applies an installed schema while another consumer holds the batch lock, without waiting", async ({ sql }, second) => {
    await prepareAccounts(sql);
    const lock = await holdBatchLock(second);
    let outcome: unknown;
    let elapsed: number;
    try {
      const started = Date.now();
      outcome = await within(
        applyReverseSchema(sql).then(() => "applied"),
        20_000,
      );
      elapsed = Date.now() - started;
    } finally {
      await lock.release();
    }
    assert.equal(outcome, "applied", String(outcome));
    assert.ok(elapsed < 4_000, `${elapsed} ms: it waited for the lock`);
  });

  onServer("the state check comes after the lock: a halt committed after the batch began and before its lock stops the batch", async ({ sql }, second) => {
    await twoUpdates(sql);
    const before = await outboxSeqs(sql);
    let marked: boolean | null = null;
    // Another runner's mark commits on the second connection right before the batch's LOCK TABLE.
    const hooked = interceptor(
      sql,
      (text) => marked === null && /^LOCK TABLE sync\.mirror_consumer\b/.test(text),
      async () => {
        marked = await markReverseHalted(second, { code: "mongo-write-failed", kind: "rejection", ns: ACCOUNTS_NS, detail: 121 });
      },
    );
    const target = memoryTarget();
    const consumer = createReverseConsumer({ sql: hooked, target, namespaces: [accountsNamespace()] });

    await rejectsReverse(consumer.consumeBatch(), "consumer-halted", "mongo-write-failed");

    assert.equal(marked, true);
    assert.deepEqual(target.log, [], "no write from a snapshot older than the halt");
    assert.deepEqual(await outboxSeqs(sql), before);
    assert.equal((await loadReverseState(sql)).haltDetail, "121");
  });
}
