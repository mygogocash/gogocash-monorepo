// The reverse mirror's service (#3016): `reverse-init` and `reverse-run`
// through runReverse() on PGlite, with the in-memory Mongo double of the
// consumer suite and V1's synthetic accounts tables, a fake clock, a fake
// heartbeat and a fake pager. The same flow against a real mongod is
// test/rs0/reverse-service.rs0.test.ts. Every value is synthetic, and every
// output is checked for the sentinels below.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";

import { PGlite } from "@electric-sql/pglite";
import type { MongoClient } from "mongodb";

import { EXIT } from "../src/main.ts";
import { OpsConfigError } from "../src/ops/credential-url.ts";
import { opsFromEnv } from "../src/ops/from-env.ts";
import type { Alert } from "../src/ops/types.ts";
import { loadReverseState, markReverseHalted } from "../src/reverse/state.ts";
import {
  abortableSleep,
  connectReversePorts,
  EchoKeyError,
  OUTBOX_AGE_CODE,
  readEchoKeyFile,
  REVERSE_LAG_CODE,
  runReverse,
  stopOnSignals,
  type ReverseDeps,
  type ReverseTuning,
} from "../src/reverse/service.ts";
import type { SqlClient } from "../src/sql/client.ts";
import { pgliteSqlClient } from "./support/pglite.ts";
import {
  accountsNamespace,
  ID_A,
  ID_B,
  ID_C,
  insertAccount,
  ledgerRows,
  memoryTarget,
  oid,
  opDoc,
  outboxSeqs,
  pgliteLedger,
  prepareAccounts,
  setOwners,
  type IntentLedger,
  type MemoryTarget,
} from "./support/reverse-consumer-suite.ts";
import { ACCOUNTS_NS, ACCOUNTS_SPEC } from "./support/reverse-enqueue-suite.ts";

const PASSWORD = "Sentinel-Pa55word";
const HOST = "sentinel-host.internal";
const KEY_PATH = "/sentinel-key-dir/echo.key";
const ENV = {
  SYNC_BRIDGE_REVERSE_MONGO_URI: `mongodb://bridge_reverse:${PASSWORD}@${HOST}:27017/gogocash?replicaSet=rs0`,
  SYNC_BRIDGE_REVERSE_PG_URL: `postgresql://bridge_reverse:${PASSWORD}@${HOST}:5432/gogocash?sslmode=verify-full`,
  SYNC_BRIDGE_ECHO_KEY_FILE: KEY_PATH,
};
/** A synthetic echo key: 32 bytes, never a real one (its custody is founder item 3016-FD-KEYS). */
const KEY = new Uint8Array(32).fill(0x3c);
/** Every synthetic value below contains one of these, so a leak is easy to find. */
const VALUE_RE = /Synthetic value|example\.invalid/;
const SECRETS = [PASSWORD, HOST, "sentinel-key-dir", "bridge_reverse:"];

// Run as a child (SYNC_BRIDGE_REVERSE_SIGTERM_CHILD=1 node <this file>), this
// file is a reverse-run process wired as bin/sync-bridge.ts wires it
// (stopOnSignals(process), abortableSleep), over PGlite and the Mongo double;
// it prints test-beat on each ping, and the parent sends it SIGTERM.
const SELF = fileURLToPath(import.meta.url);
const SIGTERM_CHILD = "SYNC_BRIDGE_REVERSE_SIGTERM_CHILD";

async function sigtermChild(): Promise<number> {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  const ledger = await pgliteLedger();
  try {
    await prepareAccounts(sql);
    await setOwners(sql, { core: "pg", profile: "pg", links: "pg" });
    await insertAccount(sql, ID_A, { tier: "gold" });
    const stop = stopOnSignals(process);
    try {
      return await runReverse(["reverse-run"], {
        env: ENV,
        stdout: process.stdout,
        stderr: process.stderr,
        clock: () => performance.now(),
        sleep: abortableSleep,
        readEchoKey: () => KEY,
        namespaces: () => [accountsNamespace()],
        connect: async () => ({ sql, intents: ledger.sql, target: memoryTarget(), close: async () => undefined }),
        heartbeat: { beat: () => void process.stdout.write("test-beat\n"), stop: () => undefined },
        signal: stop.signal,
        tuning: { checkMs: 0, idleMs: 50 },
      });
    } finally {
      stop.dispose();
    }
  } finally {
    await ledger.end();
    await db.close();
  }
}

if (process.env[SIGTERM_CHILD] === "1") process.exit(await sigtermChild());

function assertValueFree(text: string, label: string): void {
  for (const secret of SECRETS) assert.ok(!text.includes(secret), `${label} must not carry ${secret}`);
  assert.doesNotMatch(text, VALUE_RE, `${label} must not carry a document value`);
}

interface Rig {
  readonly sql: SqlClient;
  readonly target: MemoryTarget;
  readonly ledger: IntentLedger;
  readonly pages: Alert[];
  /** The heartbeat's calls and the pages, closes and connects, in order. */
  readonly log: string[];
  /** For each beat(), how many Mongo writes the double had taken by then. */
  readonly beatsAtWrites: number[];
  readonly sleeps: number[];
  readonly controller: AbortController;
  stdout: string;
  stderr: string;
  clock: number;
  /** Called after every sleep the runner takes; a test aborts the controller here. */
  onSleep: () => Promise<void> | void;
  deps(overrides?: Partial<ReverseDeps> & { tuning?: ReverseTuning }): ReverseDeps;
  output(): string;
}

/** A PGlite with V1's capture and the synthetic tables (and, unless `schema` is false, the reverse schema), the intents ledger and the double. */
async function withRig(fn: (rig: Rig) => Promise<void>, options: { readonly schema?: boolean } = {}): Promise<void> {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  const ledger = await pgliteLedger();
  try {
    if (options.schema !== false) await prepareAccounts(sql);
    const target = memoryTarget();
    const controller = new AbortController();
    const rig: Rig = {
      sql,
      target,
      ledger,
      pages: [],
      log: [],
      beatsAtWrites: [],
      sleeps: [],
      controller,
      stdout: "",
      stderr: "",
      clock: 1_000_000,
      onSleep: () => undefined,
      deps(overrides = {}) {
        return {
          env: ENV,
          stdout: { write: (chunk: string) => (rig.stdout += chunk) },
          stderr: { write: (chunk: string) => (rig.stderr += chunk) },
          clock: () => rig.clock,
          sleep: async (ms: number) => {
            rig.clock += ms;
            rig.sleeps.push(ms);
            // A runaway loop fails the test instead of hanging it.
            if (rig.sleeps.length > 2_000) controller.abort();
            await rig.onSleep();
            await new Promise((resolve) => setImmediate(resolve));
          },
          random: () => 1,
          readEchoKey: (path: string) => {
            assert.equal(path, KEY_PATH);
            return KEY;
          },
          namespaces: () => [accountsNamespace()],
          connect: async (config) => {
            rig.log.push(`connect ${config.command}`);
            return { sql, intents: ledger.sql, target, close: async () => void rig.log.push("close") };
          },
          alerts: {
            async send(alert: Alert) {
              rig.pages.push(alert);
              rig.log.push(`page ${alert.kind} ${alert.code}`);
            },
          },
          heartbeat: {
            beat: () => {
              rig.log.push("beat");
              rig.beatsAtWrites.push(target.log.length);
            },
            stop: () => void rig.log.push("stop"),
          },
          signal: controller.signal,
          ...overrides,
          tuning: { checkMs: 0, ...overrides.tuning },
        };
      },
      output: () => rig.stdout + rig.stderr,
    };
    await fn(rig);
  } finally {
    await ledger.end();
    await db.close();
  }
}

/** Aborts the run (SIGTERM) at the first sleep once the outbox is empty. */
function abortWhenDrained(rig: Rig): void {
  rig.onSleep = async () => {
    if ((await outboxSeqs(rig.sql)).length === 0) rig.controller.abort();
  };
}

const ageOutbox = (sql: SqlClient, interval: string) => sql.query(`UPDATE sync.mirror_outbox SET enqueued_at = now() - interval '${interval}'`);

test("reverse-run drains the outbox into Mongo with write intents, pings the dead-man once it is empty, and exits 0 on SIGTERM", async () => {
  await withRig(async (rig) => {
    await setOwners(rig.sql, { core: "pg", profile: "pg", links: "pg" });
    await insertAccount(rig.sql, ID_A, { tier: "gold", displayName: "Synthetic value A" });
    await insertAccount(rig.sql, ID_B, { tier: "silver" });
    const rows = (await outboxSeqs(rig.sql)).length;
    assert.ok(rows >= 2);
    abortWhenDrained(rig);

    assert.equal(await runReverse(["reverse-run"], rig.deps()), EXIT.OK, rig.stderr);
    assert.deepEqual(await outboxSeqs(rig.sql), []);
    // Whole-document ownership: one replace per document, of the snapshot's image.
    assert.equal(rig.target.get(ACCOUNTS_NS, oid(ID_A))?.tier, "gold");
    assert.equal(rig.target.get(ACCOUNTS_NS, oid(ID_B))?.tier, "silver");
    assert.deepEqual(rig.target.log.map((op) => [op.kind, opDoc(op)]), [
      ["replace", ID_A],
      ["replace", ID_B],
    ]);
    // Every write's intent was committed on the intents session (V4b).
    assert.equal((await ledgerRows(rig.ledger.peer)).length, 6, "three groups per replaced document");
    assert.ok(rig.beatsAtWrites.length > 0 && rig.beatsAtWrites.every((writes) => writes === 2));
    assert.deepEqual(rig.pages, []);
    assert.deepEqual(rig.log.slice(0, 1), ["connect reverse-run"]);
    assert.deepEqual(rig.log.slice(-2), ["stop", "close"]);
    assert.match(rig.stdout, /reverse mirror running: 1 namespace configured/);
    assert.match(rig.stdout, new RegExp(`stopped on request after \\d+ batches; ${rows} outbox rows mirrored`));
    assertValueFree(rig.output(), "output");
  });
});

test("an E11000 marks the row HALTED, keeps every row and pages exactly once, after the heartbeat stopped; exit 4", async () => {
  await withRig(async (rig) => {
    await setOwners(rig.sql, { profile: "pg" });
    await insertAccount(rig.sql, ID_A, { displayName: "Synthetic value A" });
    const seqs = await outboxSeqs(rig.sql);
    rig.target.failWhen(
      (op) => opDoc(op) === ID_A,
      Object.assign(new Error('E11000 duplicate key error dup key: { email: "Synthetic value@example.invalid" }'), { code: 11000 }),
    );

    assert.equal(await runReverse(["reverse-run"], rig.deps()), EXIT.HALTED);
    const row = await loadReverseState(rig.sql);
    assert.deepEqual([row.state, row.haltCode, row.haltKind, row.haltNs, row.haltDetail], [
      "HALTED",
      "mongo-write-failed",
      "rejection",
      ACCOUNTS_NS,
      "11000",
    ]);
    assert.deepEqual(rig.pages, [{ kind: "halt", code: "reverse.mongo-write-failed.11000", ns: ACCOUNTS_NS }]);
    assert.deepEqual(await outboxSeqs(rig.sql), seqs, "every row kept");
    // The first batch failed, so nothing was ever pinged, and the stop came before the page.
    assert.equal(rig.log.includes("beat"), false);
    assert.ok(rig.log.indexOf("stop") < rig.log.indexOf("page halt reverse.mongo-write-failed.11000"));
    assert.equal(rig.log.at(-1), "close");
    assert.match(rig.stderr, /reverse halted \(reverse\.mongo-write-failed\.11000\) in gogocash\.accounts, rejection; marked HALTED/);
    assert.match(rig.stderr, /stopped after 0 batches; 0 outbox rows mirrored: the reverse mirror is HALTED/);
    assertValueFree(rig.output(), "output");
  });
});

test("a HALTED row at start stops reverse-run with exit 4: no batch, no page, no ping", async () => {
  await withRig(async (rig) => {
    await setOwners(rig.sql, { profile: "pg" });
    await insertAccount(rig.sql, ID_A, { displayName: "Synthetic value A" });
    assert.equal(await markReverseHalted(rig.sql, { code: "mongo-write-failed", kind: "rejection", ns: ACCOUNTS_NS, detail: 11000 }), true);
    const seqs = await outboxSeqs(rig.sql);

    assert.equal(await runReverse(["reverse-run"], rig.deps()), EXIT.HALTED);
    assert.deepEqual(rig.target.log, []);
    assert.deepEqual(rig.pages, []);
    assert.equal(rig.log.includes("beat"), false);
    assert.deepEqual(rig.log, ["connect reverse-run", "stop", "close"]);
    assert.deepEqual(await outboxSeqs(rig.sql), seqs);
    assert.match(
      rig.stderr,
      /the reverse mirror is HALTED \(mongo-write-failed\.11000 in gogocash\.accounts, kind rejection\); fix the cause, then run reverse-clear-halt/,
    );
    assertValueFree(rig.output(), "output");
  });
});

test("a row marked HALTED by another consumer during the run stops it at the next batch, with no mark or page of its own", async () => {
  await withRig(async (rig) => {
    let marked = false;
    rig.onSleep = async () => {
      if (marked) return;
      marked = true;
      await markReverseHalted(rig.sql, { code: "sql-failed", kind: "transient", ns: null, detail: "ECONNRESET" });
    };
    assert.equal(await runReverse(["reverse-run"], rig.deps()), EXIT.HALTED);
    assert.deepEqual(rig.pages, []);
    assert.match(rig.stderr, /reverse consumer is HALTED \(sql-failed\); stopping without a mark or a page/);
    const row = await loadReverseState(rig.sql);
    assert.equal(row.haltCode, "sql-failed", "the other consumer's cause is kept");
  });
});

test("an outbox whose oldest row is 60 s old or more stops the dead-man; it pings again once the outbox drains", async () => {
  await withRig(async (rig) => {
    await setOwners(rig.sql, { core: "pg", profile: "pg", links: "pg" });
    for (const id of [ID_A, ID_B, ID_C]) await insertAccount(rig.sql, id, { tier: "gold" });
    await ageOutbox(rig.sql, "61 seconds");
    abortWhenDrained(rig);

    // One row per batch, so the aged rows wait behind each write.
    assert.equal(await runReverse(["reverse-run"], rig.deps({ tuning: { batchSize: 1 } })), EXIT.OK, rig.stderr);
    assert.equal(rig.target.log.length, 3);
    assert.ok(rig.beatsAtWrites.length > 0, "the drained outbox pings");
    assert.ok(
      rig.beatsAtWrites.every((writes) => writes === 3),
      `no ping while an aged row waited: pings after ${rig.beatsAtWrites.join(", ")} writes`,
    );
    assert.deepEqual(rig.pages, [], "61 s is under the 5-minute page");
  });
});

test("control: with fresh rows the same drain pings after its first batch", async () => {
  await withRig(async (rig) => {
    await setOwners(rig.sql, { core: "pg", profile: "pg", links: "pg" });
    for (const id of [ID_A, ID_B, ID_C]) await insertAccount(rig.sql, id, { tier: "gold" });
    abortWhenDrained(rig);
    assert.equal(await runReverse(["reverse-run"], rig.deps({ tuning: { batchSize: 1 } })), EXIT.OK, rig.stderr);
    assert.ok(rig.beatsAtWrites.some((writes) => writes < 3), `pings after ${rig.beatsAtWrites.join(", ")} writes`);
  });
});

test("an oldest outbox row of 5 minutes pages reverse-lag-high, and of 1 hour reverse-outbox-age-high instead, each at most once per 5 minutes", async () => {
  for (const [interval, code] of [
    ["6 minutes", REVERSE_LAG_CODE],
    ["2 hours", OUTBOX_AGE_CODE],
  ] as const) {
    await withRig(async (rig) => {
      await setOwners(rig.sql, { core: "pg", profile: "pg", links: "pg" });
      for (const id of [ID_A, ID_B, ID_C]) await insertAccount(rig.sql, id, { tier: "gold" });
      await ageOutbox(rig.sql, interval);
      abortWhenDrained(rig);
      assert.equal(await runReverse(["reverse-run"], rig.deps({ tuning: { batchSize: 1 } })), EXIT.OK, rig.stderr);
      // Each of the first batches saw aged rows; the clock never moved 5 minutes, so one page.
      assert.deepEqual(rig.pages, [{ kind: "lag-high", code, ns: null }], interval);
      assert.match(rig.stderr, new RegExp(`alert lag-high \\(${code}\\); \\d+ outbox rows?, the oldest \\d+ s old`));
      assert.match(rig.stdout, /reverse outbox: \d+ outbox rows?, the oldest/);
      assert.ok(rig.beatsAtWrites.every((writes) => writes === 3), interval);
    });
  }
});

test("the outbox is checked at most once per checkMs on the monotonic clock", async () => {
  await withRig(async (rig) => {
    let idle = 0;
    rig.onSleep = () => {
      idle += 1;
      if (idle === 25) rig.controller.abort();
    };
    // 25 idle batches 1 s apart, checks at most every 10 s: three checks, so three pings.
    assert.equal(await runReverse(["reverse-run"], rig.deps({ tuning: { checkMs: 10_000 } })), EXIT.OK, rig.stderr);
    assert.equal(rig.log.filter((entry) => entry === "beat").length, 3);
  });
});

test("reverse-run on a database without the reverse schema exits 5 and mirrors nothing", async () => {
  await withRig(
    async (rig) => {
      assert.equal(await runReverse(["reverse-run"], rig.deps()), EXIT.NOT_INITIALISED);
      assert.match(rig.stderr, /the reverse schema is not installed \(SqlError 42P01\); run reverse-init as the schema owner/);
      assert.deepEqual(rig.target.log, []);
      assert.deepEqual(rig.log, ["connect reverse-run", "stop", "close"]);
    },
    { schema: false },
  );
});

test("reverse-init applies the reverse schema, the write ledger and the stray table, twice without change, and installs no trigger", async () => {
  await withRig(
    async (rig) => {
      const init = parseInitEnv();
      for (let run = 1; run <= 2; run += 1) {
        rig.stdout = "";
        assert.equal(await runReverse(["reverse-init"], rig.deps({ env: init })), EXIT.OK, rig.stderr);
        assert.match(
          rig.stdout,
          /reverse schema ready: sync\.ownership, sync\.mirror_outbox, sync\.mirror_consumer, sync\.mirror_writes and sync\.stray_writes; the reverse mirror is RUNNING; no capture trigger was installed/,
        );
      }
      const { rows } = await rig.sql.query<{ name: string }>(
        `SELECT c.relname::text AS name FROM pg_catalog.pg_class AS c JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
         WHERE n.nspname = 'sync' AND c.relkind = 'r' ORDER BY 1`,
      );
      assert.deepEqual(
        rows.map((row) => row.name),
        ["mirror_consumer", "mirror_outbox", "mirror_writes", "ownership", "stray_writes"],
      );
      assert.equal((await loadReverseState(rig.sql)).state, "RUNNING");
      // The synthetic table exists, but reverse-init leaves its capture to the Gate 2 install.
      await rig.sql.query("CREATE SCHEMA app");
      await rig.sql.query("CREATE TABLE app.accounts (id text PRIMARY KEY)");
      assert.equal(await runReverse(["reverse-init"], rig.deps({ env: init })), EXIT.OK);
      const triggers = await rig.sql.query<{ n: bigint }>(
        "SELECT count(*)::int8 AS n FROM pg_catalog.pg_trigger WHERE NOT tgisinternal AND tgrelid = 'app.accounts'::regclass",
      );
      assert.equal(triggers.rows[0]!.n, 0n);
      assert.deepEqual(rig.log.filter((entry) => entry.startsWith("connect")), ["connect reverse-init", "connect reverse-init", "connect reverse-init"]);
      assert.equal(rig.log.includes("beat"), false);
      assertValueFree(rig.output(), "output");
    },
    { schema: false },
  );
});

/** reverse-init needs the Postgres URL only: no Mongo URI and no echo key. */
function parseInitEnv(): Record<string, string> {
  return { SYNC_BRIDGE_REVERSE_PG_URL: ENV.SYNC_BRIDGE_REVERSE_PG_URL };
}

test("a failed reverse-init statement exits 4 with its SQLSTATE only", async () => {
  await withRig(async (rig) => {
    const refusing: SqlClient = {
      query: () => Promise.reject(Object.assign(new Error(`permission denied for ${PASSWORD}`), { name: "SqlError", sqlState: "42501" })),
      transaction: () => Promise.reject(Object.assign(new Error(`permission denied for ${PASSWORD}`), { name: "SqlError", sqlState: "42501" })),
    };
    const deps = rig.deps({
      env: parseInitEnv(),
      connect: async () => ({ sql: refusing, intents: refusing, target: null, close: async () => undefined }),
    });
    assert.equal(await runReverse(["reverse-init"], deps), EXIT.HALTED);
    assert.match(rig.stderr, /reverse-init failed \(SqlError 42501\); run it again as the schema owner/);
    assertValueFree(rig.output(), "output");
  });
});

test("configuration refusals exit 2 before connecting, name the reverse variables and echo nothing", async () => {
  await withRig(async (rig) => {
    for (const [argv, env, code] of [
      [["reverse-run"], {}, /MONGO_URI_MISSING: SYNC_BRIDGE_REVERSE_MONGO_URI is not set/],
      // The forward bridge's variables start nothing here.
      [
        ["reverse-run"],
        {
          SYNC_BRIDGE_MONGO_URI: ENV.SYNC_BRIDGE_REVERSE_MONGO_URI,
          SYNC_BRIDGE_PG_URL: ENV.SYNC_BRIDGE_REVERSE_PG_URL,
          SYNC_BRIDGE_ECHO_KEY_FILE: KEY_PATH,
        },
        /MONGO_URI_MISSING: SYNC_BRIDGE_REVERSE_MONGO_URI/,
      ],
      [["reverse-run"], { ...ENV, SYNC_BRIDGE_REVERSE_PG_URL: `postgresql://bridge_reverse:${PASSWORD}@${HOST}:6432/gogocash?sslmode=verify-full` }, /PG_URL_POOLER: SYNC_BRIDGE_REVERSE_PG_URL names a connection pooler/],
      [["reverse-init"], { SYNC_BRIDGE_REVERSE_PG_URL: `postgresql://bridge_reverse:${PASSWORD}@${HOST}-pooler.example.com/gogocash?sslmode=verify-full` }, /PG_URL_POOLER/],
      [["reverse-run"], { ...ENV, SYNC_BRIDGE_REVERSE_PG_URL: `postgresql://bridge_reverse:${PASSWORD}@${HOST}:5432/gogocash` }, /PG_URL_SSLMODE/],
      [["reverse-run", ENV.SYNC_BRIDGE_REVERSE_MONGO_URI], ENV, /USAGE: a connection string was passed as an argument \(not echoed\)/],
      [["reverse-run", "--start", "now"], ENV, /START_NOW_REFUSED/],
      [["reverse-run"], { ...ENV, SYNC_BRIDGE_ECHO_KEY_FILE: undefined }, /ECHO_KEY_FILE_MISSING/],
      [["reverse-run"], { ...ENV, SYNC_BRIDGE_ECHO_KEY_FILE: "sentinel-key-dir/echo.key" }, /ECHO_KEY_FILE_INVALID/],
    ] as const) {
      rig.stderr = "";
      rig.log.length = 0;
      assert.equal(await runReverse(argv, rig.deps({ env })), EXIT.USAGE, String(code));
      assert.match(rig.stderr, code);
      assert.equal(rig.log.length, 0, "never connected");
      assertValueFree(rig.output(), String(code));
    }
  });
});

test("an echo key file the service refuses exits 2 with its code, before connecting", async () => {
  await withRig(async (rig) => {
    for (const code of ["echo-key-unreadable", "echo-key-mode", "echo-key-invalid"] as const) {
      rig.stderr = "";
      const deps = rig.deps({
        readEchoKey: () => {
          throw new EchoKeyError(code);
        },
      });
      assert.equal(await runReverse(["reverse-run"], deps), EXIT.USAGE);
      assert.match(rig.stderr, new RegExp(`refusing reverse-run \\(${code}\\): SYNC_BRIDGE_ECHO_KEY_FILE must name a regular file of mode 0600`));
    }
    // A key the paths hasher refuses (under 32 bytes) is refused the same way.
    rig.stderr = "";
    assert.equal(await runReverse(["reverse-run"], rig.deps({ readEchoKey: () => new Uint8Array(8) })), EXIT.USAGE);
    assert.match(rig.stderr, /\(echo-key-invalid\)/);
    assert.equal(rig.log.length, 0);
    assertValueFree(rig.output(), "output");
  });
});

test("a configured namespace outside the URI's database is refused before connecting", async () => {
  await withRig(async (rig) => {
    const other = accountsNamespace({ ...ACCOUNTS_SPEC, ns: "otherdb.accounts" });
    assert.equal(await runReverse(["reverse-run"], rig.deps({ namespaces: () => [accountsNamespace(), other] })), EXIT.USAGE);
    assert.match(rig.stderr, /refusing reverse-run \(ns-outside-database\): 1 configured namespace is not in the database/);
    assert.equal(rig.log.length, 0);
  });
});

test("a spec the consumer refuses exits 2 by its code, naming no namespace or group", async () => {
  await withRig(async (rig) => {
    const bad = { ...accountsNamespace(), paths: { core: ["tier"], profile: ["tier"], links: ["links"] } };
    assert.equal(await runReverse(["reverse-run"], rig.deps({ namespaces: () => [bad] })), EXIT.USAGE);
    assert.match(rig.stderr, /refusing reverse-run \(path-in-two-groups\)/);
    assert.doesNotMatch(rig.stderr, /accounts|profile/);
    assert.deepEqual(rig.log, ["connect reverse-run", "stop", "close"]);
  });
});

test("a failed connect exits 4 with the error's name only", async () => {
  await withRig(async (rig) => {
    const deps = rig.deps({
      connect: async () => {
        throw Object.assign(new Error(`connect to ${HOST} as bridge_reverse:${PASSWORD} failed`), { name: "MongoServerSelectionError" });
      },
    });
    assert.equal(await runReverse(["reverse-run"], deps), EXIT.HALTED);
    assert.match(rig.stderr, /could not connect or prepare the targets \(MongoServerSelectionError\); nothing was read or written/);
    assertValueFree(rig.output(), "output");
  });
});

test("connectReversePorts connects Mongo at start-up and closes both clients when that fails", async () => {
  const calls: string[] = [];
  const sql = {
    query: () => Promise.reject(new Error("unused")),
    transaction: () => Promise.reject(new Error("unused")),
    end: async () => void calls.push("sql.end"),
  };
  const client = (fails: boolean) =>
    ({
      connect: async () => {
        calls.push("mongo.connect");
        if (fails) throw Object.assign(new Error("unreachable"), { name: "MongoServerSelectionError" });
      },
      close: async () => void calls.push("mongo.close"),
      db: () => {
        throw new Error("unused");
      },
    }) as unknown as MongoClient;
  const config = { command: "reverse-run" as const, clearHalt: null, mongo: null, pg: { fingerprint: "0".repeat(16), url: "" }, echoKeyFile: KEY_PATH };

  const ports = await connectReversePorts(config, { targets: () => ({ mongo: client(false), sql }), writeTimeoutMS: 30_000 });
  assert.deepEqual(calls, ["mongo.connect"]);
  assert.ok(ports.target !== null);
  assert.equal(ports.intents, ports.sql, "the intents share the pool");
  await ports.close();
  assert.deepEqual(calls.sort(), ["mongo.close", "mongo.connect", "sql.end"]);

  calls.length = 0;
  await assert.rejects(
    connectReversePorts(config, { targets: () => ({ mongo: client(true), sql }), writeTimeoutMS: 30_000 }),
    (error: unknown) => (error as Error).name === "MongoServerSelectionError",
  );
  assert.deepEqual(calls.sort(), ["mongo.close", "mongo.connect", "sql.end"]);

  // reverse-init never creates a Mongo client.
  calls.length = 0;
  const init = await connectReversePorts({ ...config, command: "reverse-init" }, { targets: () => ({ mongo: null, sql }), writeTimeoutMS: 30_000 });
  assert.equal(init.target, null);
  await init.close();
  assert.deepEqual(calls, ["sql.end"]);
});

test("SIGTERM to a running reverse-run process stops it between batches: exit 0 after the drained outbox", { timeout: 120_000 }, async () => {
  const child = spawn(process.execPath, [SELF], { env: { [SIGTERM_CHILD]: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  let sent = false;
  const guard = setTimeout(() => child.kill("SIGKILL"), 90_000);
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
    if (!sent && stdout.includes("test-beat")) {
      sent = true;
      child.kill("SIGTERM");
    }
  });
  const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.on("exit", (code, signal) => resolve({ code, signal })),
  );
  clearTimeout(guard);
  assert.ok(sent, `the child never pinged: ${stderr}`);
  assert.deepEqual(exit, { code: 0, signal: null }, stderr);
  assert.match(stdout, /sync-bridge: stopped on request after \d+ batch(es)?; 1 outbox row mirrored; the next reverse-run continues from the outbox\n$/);
  assertValueFree(stdout + stderr, "child output");
});

test("abortableSleep waits, and resolves at once when its signal aborts or has aborted; stopOnSignals aborts on SIGTERM or SIGINT and cleans up", async () => {
  const started = performance.now();
  await abortableSleep(20);
  assert.ok(performance.now() - started >= 15);
  const controller = new AbortController();
  const pending = abortableSleep(60_000, controller.signal);
  controller.abort();
  await pending;
  await abortableSleep(60_000, controller.signal);

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    const source = new EventEmitter();
    const stop = stopOnSignals(source);
    assert.equal(stop.signal.aborted, false);
    assert.equal(source.listenerCount("SIGTERM") + source.listenerCount("SIGINT"), 2);
    source.emit(signal);
    assert.equal(stop.signal.aborted, true, signal);
    stop.dispose();
    assert.equal(source.listenerCount("SIGTERM") + source.listenerCount("SIGINT"), 0);
  }
});

// ------------------------------------------------------------- the echo key

const keyDir = mkdtempSync(join(tmpdir(), "sync-bridge-echo-key-"));
after(() => rmSync(keyDir, { recursive: true, force: true }));

function keyFile(name: string, text: string, mode = 0o600): string {
  const path = join(keyDir, name);
  writeFileSync(path, text, { mode });
  chmodSync(path, mode);
  return path;
}

test("readEchoKeyFile takes a regular 0600 file of at least 64 hex characters, opened without following a link", () => {
  const hex = "3c".repeat(32);
  assert.deepEqual(readEchoKeyFile(keyFile("good.key", `  ${hex}\n`)), KEY);
  assert.equal(readEchoKeyFile(keyFile("long.key", "ab".repeat(48))).length, 48);
  const link = join(keyDir, "link.key");
  symlinkSync(keyFile("target.key", hex), link);
  for (const [path, code] of [
    [keyFile("open.key", hex, 0o644), "echo-key-mode"],
    [keyFile("group.key", hex, 0o640), "echo-key-mode"],
    [keyFile("short.key", "3c".repeat(31)), "echo-key-invalid"],
    [keyFile("odd.key", `${hex}3`), "echo-key-invalid"],
    [keyFile("text.key", `${hex.slice(2)}zz`), "echo-key-invalid"],
    [link, "echo-key-unreadable"],
    [keyDir, "echo-key-unreadable"],
    [join(keyDir, "absent.key"), "echo-key-unreadable"],
  ] as const) {
    assert.throws(
      () => readEchoKeyFile(path),
      (error: unknown) => {
        assert.ok(error instanceof EchoKeyError);
        assert.equal(error.code, code, path.slice(keyDir.length));
        assert.equal(error.message, code, "the message is the code, never the path or the key");
        return true;
      },
    );
  }
});

// ------------------------------------------------------- the ops variables

const REVERSE_DEADMAN = "https://ping-user:Sentinel-Pa55word@sentinel-host.example.invalid/ping/SENTINEL-REVERSE";
const FORWARD_DEADMAN = "https://ping-user:Sentinel-Pa55word@sentinel-host.example.invalid/ping/SENTINEL-FORWARD";

function reverseOps(env: Record<string, string | undefined>) {
  const calls: string[] = [];
  const fetch = (async (input: string | URL | Request) => {
    calls.push(String(input));
    return new Response(null, { status: 204 });
  }) as typeof globalThis.fetch;
  return { calls, ops: opsFromEnv(env, { fetch, now: () => new Date(0), report: () => undefined }, { service: "reverse" }) };
}

test("the reverse service's dead-man is SYNC_BRIDGE_REVERSE_DEADMAN_URL; the forward one is never read for it", async () => {
  const { calls, ops } = reverseOps({ SYNC_BRIDGE_REVERSE_DEADMAN_URL: REVERSE_DEADMAN });
  ops.heartbeat!.beat();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ["https://sentinel-host.example.invalid/ping/SENTINEL-REVERSE"]);
  ops.heartbeat!.stop();
  // The forward URL alone gives the reverse service no heartbeat at all.
  assert.deepEqual(Object.keys(reverseOps({ SYNC_BRIDGE_DEADMAN_URL: FORWARD_DEADMAN }).ops), []);
  // Both set to different checks: the reverse one.
  const both = reverseOps({ SYNC_BRIDGE_REVERSE_DEADMAN_URL: REVERSE_DEADMAN, SYNC_BRIDGE_DEADMAN_URL: FORWARD_DEADMAN });
  both.ops.heartbeat!.beat();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(both.calls, ["https://sentinel-host.example.invalid/ping/SENTINEL-REVERSE"]);
  both.ops.heartbeat!.stop();
  // The forward service is unchanged: it never reads the reverse variable.
  const forward = opsFromEnv({ SYNC_BRIDGE_REVERSE_DEADMAN_URL: REVERSE_DEADMAN }, { fetch: globalThis.fetch, now: () => new Date(0), report: () => undefined });
  assert.deepEqual(Object.keys(forward), []);
});

test("a reverse dead-man URL that is not https, not a URL, or the forward check itself is refused, naming the reverse variable only", () => {
  for (const [env, code, message] of [
    [{ SYNC_BRIDGE_REVERSE_DEADMAN_URL: "http://sentinel-host.example.invalid/ping/SENTINEL-REVERSE" }, "DEADMAN_URL_NOT_HTTPS", /^SYNC_BRIDGE_REVERSE_DEADMAN_URL must use https$/],
    [{ SYNC_BRIDGE_REVERSE_DEADMAN_URL: "::Sentinel-Pa55word" }, "DEADMAN_URL_INVALID", /^SYNC_BRIDGE_REVERSE_DEADMAN_URL is not a valid URL$/],
    [{ SYNC_BRIDGE_REVERSE_DEADMAN_URL: REVERSE_DEADMAN, SYNC_BRIDGE_DEADMAN_URL: REVERSE_DEADMAN }, "DEADMAN_URL_INVALID", /names the same dead-man check as SYNC_BRIDGE_DEADMAN_URL/],
  ] as const) {
    let thrown: unknown;
    try {
      reverseOps(env);
    } catch (error) {
      thrown = error;
    }
    assert.ok(thrown instanceof OpsConfigError, code);
    assert.equal(thrown.code, code);
    assert.match(thrown.message, message);
    for (const part of ["Sentinel-Pa55word", "sentinel-host", "SENTINEL-REVERSE", "ping-user"]) {
      assert.ok(!`${thrown.message}\n${thrown.stack ?? ""}\n${inspect(thrown, { showHidden: true })}`.includes(part), `${code} leaks ${part}`);
    }
  }
  // A forward URL the reverse service does not use is not its concern, even when malformed.
  assert.ok(reverseOps({ SYNC_BRIDGE_REVERSE_DEADMAN_URL: REVERSE_DEADMAN, SYNC_BRIDGE_DEADMAN_URL: "http://x" }).ops.heartbeat);
});

// ------------------------------------------------------------------- bin

const BIN = fileURLToPath(new URL("../bin/sync-bridge.ts", import.meta.url));

function runBin(args: readonly string[], env: Record<string, string>) {
  return spawnSync(process.execPath, [BIN, ...args], { env: { PATH: process.env.PATH ?? "", ...env }, encoding: "utf8", timeout: 60_000 });
}

test("bin: reverse-run without its variables exits 2, naming SYNC_BRIDGE_REVERSE_MONGO_URI; the forward variables do not count", () => {
  const child = runBin(["reverse-run"], {
    SYNC_BRIDGE_MONGO_URI: "mongodb://127.0.0.1:9/gogocash",
    SYNC_BRIDGE_PG_URL: `postgresql://bridge_rw:${PASSWORD}@127.0.0.1:9/gogocash?sslmode=verify-full`,
  });
  assert.equal(child.status, 2, child.stderr);
  assert.equal(child.stdout, "");
  assert.match(child.stderr, /^sync-bridge: MONGO_URI_MISSING: SYNC_BRIDGE_REVERSE_MONGO_URI is not set\n$/);
  assertValueFree(child.stderr, "bin stderr");
});

test("bin: a bad reverse dead-man URL exits 2 before anything connects", () => {
  const child = runBin(["reverse-init"], {
    SYNC_BRIDGE_REVERSE_DEADMAN_URL: "http://ping-user:Sentinel-Pa55word@127.0.0.1:9/ping/SENTINEL-REVERSE",
    SYNC_BRIDGE_REVERSE_PG_URL: "postgresql://reverse_owner@127.0.0.1:9/gogocash?sslmode=verify-full",
  });
  assert.equal(child.status, 2, child.stderr);
  assert.match(child.stderr, /^sync-bridge: DEADMAN_URL_NOT_HTTPS: SYNC_BRIDGE_REVERSE_DEADMAN_URL must use https\n$/);
  assertValueFree(child.stderr, "bin stderr");
});

test("bin: reverse-init against a closed loopback port exits 4 with a transport code and nothing echoed", () => {
  const child = runBin(["reverse-init"], {
    SYNC_BRIDGE_REVERSE_PG_URL: `postgresql://reverse_owner:${PASSWORD}@127.0.0.1:1/gogocash?sslmode=verify-full`,
  });
  assert.equal(child.status, 4, child.stderr);
  assert.match(child.stderr, /reverse-init failed \(SqlError ECONNREFUSED\)/);
  assert.ok(!child.stderr.includes(PASSWORD) && !child.stderr.includes("127.0.0.1"));
});
