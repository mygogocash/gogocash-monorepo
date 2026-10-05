// reverse-clear-halt (#3016 W2; founder decision 2026-10-04: a production
// reverse clear needs the founder's plan digest and a ledger draft) through
// runReverse() on PGlite, with V1's synthetic accounts tables, a fake of the
// read-only Mongo checks, and the Mongo double, which must never be written.
// The real checks against mongod are in test/rs0/reverse-service.rs0.test.ts.
// Every value is synthetic, and every output is checked for the sentinels.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { applyFlipGrants, MANIFEST_ROLES } from "../src/flip/grants.ts";
import { EXIT } from "../src/main.ts";
import type { Alert } from "../src/ops/types.ts";
import type { MongoOp } from "../src/reverse/project.ts";
import {
  runReverse,
  type CheckOutcome,
  type ReverseDeps,
  type ReverseMongoChecks,
} from "../src/reverse/service.ts";
import { applyMirrorWritesSchema } from "../src/reverse/echo/ledger.ts";
import { clearReverseHalt, loadReverseState, markReverseHalted, type ReverseHalt } from "../src/reverse/state.ts";
import { applyStrayWritesSchema } from "../src/reverse/stray/schema.ts";
import type { SqlClient } from "../src/sql/client.ts";
import { pgliteSqlClient } from "./support/pglite.ts";
import {
  accountsNamespace,
  asRole,
  ID_A,
  ID_B,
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

const ledgerCheck = (await import(new URL("../../../scripts/check-migration-ledger.mjs", import.meta.url).href)) as {
  validateEntry(text: string): string[];
};

const PASSWORD = "Sentinel-Pa55word";
const HOST = "sentinel-host.internal";
const KEY_PATH = "/sentinel-key-dir/echo.key";
const ENV = {
  SYNC_BRIDGE_REVERSE_MONGO_URI: `mongodb://bridge_reverse:${PASSWORD}@${HOST}:27017/gogocash?replicaSet=rs0`,
  SYNC_BRIDGE_REVERSE_PG_URL: `postgresql://bridge_reverse:${PASSWORD}@${HOST}:5432/gogocash?sslmode=verify-full`,
  SYNC_BRIDGE_ECHO_KEY_FILE: KEY_PATH,
};
const KEY = new Uint8Array(32).fill(0x3c);
const VALUE_RE = /Synthetic value|example\.invalid/;
const SECRETS = [PASSWORD, HOST, "sentinel-key-dir", "bridge_reverse:", "mongodb://", "postgresql://"];
const DUPLICATE: ReverseHalt = { code: "mongo-write-failed", kind: "rejection", ns: ACCOUNTS_NS, detail: 11000 };
const REASON = "mongo-write-failed.11000";

function assertValueFree(text: string, label: string): void {
  for (const secret of SECRETS) assert.ok(!text.includes(secret), `${label} must not carry ${secret}`);
  assert.doesNotMatch(text, VALUE_RE, `${label} must not carry a document value`);
  assert.doesNotMatch(text, /\b[0-9a-f]{24}\b/, `${label} must not carry a document id`);
}

/** What the fake Mongo checks were asked, and what they answer. */
interface FakeChecks extends ReverseMongoChecks {
  readonly calls: string[];
  /** The ops each uniqueHolders or imageSizes call was given, by document. */
  readonly checked: string[];
  missing: readonly string[] | null;
  unreachable: boolean;
  unique: CheckOutcome;
  sizes: CheckOutcome;
  /** Runs inside missingWrites, after the re-plan and before the clear: a test changes the row here. */
  during: () => Promise<void> | void;
}

function fakeChecks(): FakeChecks {
  const checks: FakeChecks = {
    calls: [],
    checked: [],
    missing: null,
    unreachable: false,
    unique: "clear",
    sizes: "clear",
    during: () => undefined,
    async missingWrites(needs) {
      checks.calls.push(`missingWrites ${[...needs].map(([ns, actions]) => `${ns}:${[...actions].sort().join("+")}`).join(",")}`);
      await checks.during();
      if (checks.unreachable) throw Object.assign(new Error(`no server at ${HOST}`), { name: "MongoServerSelectionError" });
      return checks.missing;
    },
    async uniqueHolders(ops: readonly MongoOp[], window: ReadonlySet<string>) {
      checks.calls.push(`uniqueHolders ${ops.length} in a window of ${window.size}`);
      checks.checked.push(...ops.map(opDoc));
      return checks.unique;
    },
    async imageSizes(ops: readonly MongoOp[]) {
      checks.calls.push(`imageSizes ${ops.length}`);
      checks.checked.push(...ops.map(opDoc));
      return checks.sizes;
    },
  };
  return checks;
}

interface Rig {
  readonly sql: SqlClient;
  readonly ledger: IntentLedger;
  readonly target: MemoryTarget;
  readonly checks: FakeChecks;
  readonly pages: Alert[];
  readonly connects: string[];
  stdout: string;
  stderr: string;
  now: Date;
  deps(overrides?: Partial<ReverseDeps>): ReverseDeps;
  /** Runs reverse-clear-halt with these flags; clears stdout and stderr first. */
  clear(flags: Record<string, string>, overrides?: Partial<ReverseDeps>): Promise<number>;
  output(): string;
}

async function withRig(
  fn: (rig: Rig, db: PGlite) => Promise<void>,
  options: { readonly schema?: boolean } = {},
): Promise<void> {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  const ledger = await pgliteLedger();
  try {
    if (options.schema !== false) await prepareAccounts(sql);
    const target = memoryTarget();
    const checks = fakeChecks();
    const rig: Rig = {
      sql,
      ledger,
      target,
      checks,
      pages: [],
      connects: [],
      stdout: "",
      stderr: "",
      now: new Date("2026-10-05T12:00:00.250Z"),
      deps(overrides = {}) {
        return {
          env: ENV,
          stdout: { write: (chunk: string) => (rig.stdout += chunk) },
          stderr: { write: (chunk: string) => (rig.stderr += chunk) },
          clock: () => 0,
          now: () => rig.now,
          sleep: async () => undefined,
          readEchoKey: () => KEY,
          namespaces: () => [accountsNamespace()],
          connect: async (config) => {
            rig.connects.push(config.command);
            return { sql, intents: ledger.sql, target, checks, close: async () => undefined };
          },
          alerts: {
            async send(alert: Alert) {
              rig.pages.push(alert);
            },
          },
          heartbeat: { beat: () => assert.fail("reverse-clear-halt never pings the dead-man"), stop: () => undefined },
          ...overrides,
        };
      },
      async clear(flags, overrides) {
        rig.stdout = "";
        rig.stderr = "";
        const argv = ["reverse-clear-halt", ...Object.entries({ operator: "kunanon", environment: "preview", ...flags }).flatMap(([k, v]) => [`--${k}`, v])];
        return runReverse(argv, rig.deps(overrides));
      },
      output: () => rig.stdout + rig.stderr,
    };
    await fn(rig, db);
  } finally {
    await ledger.end();
    await db.close();
  }
}

/** A HALTED reverse mirror with kept rows: A's profile is PG-owned and queued, and `halt` is marked. */
async function halted(rig: Rig, halt: ReverseHalt = DUPLICATE): Promise<readonly string[]> {
  await setOwners(rig.sql, { profile: "pg" });
  await insertAccount(rig.sql, ID_A, { displayName: "Synthetic value A" });
  assert.equal(await markReverseHalted(rig.sql, halt), true);
  return outboxSeqs(rig.sql);
}

const digestOf = (rig: Rig) => /^sync-bridge: plan_digest: ([0-9a-f]{16})$/m.exec(rig.stdout)?.[1];

function draftOf(rig: Rig): string {
  const at = rig.stdout.indexOf("---\nstep_id:");
  assert.ok(at >= 0, "the ledger draft is printed");
  return rig.stdout.slice(at);
}

/** Nothing moved: the halt as marked, no clear recorded, the rows kept, no intent and no Mongo write. */
async function assertUntouched(rig: Rig, seqs: readonly string[], halt: ReverseHalt = DUPLICATE): Promise<void> {
  const row = await loadReverseState(rig.sql);
  assert.equal(row.state, "HALTED");
  assert.equal(row.haltCode, halt.code);
  assert.equal(row.haltKind, halt.kind);
  assert.equal(row.clearedAt, null);
  assert.deepEqual(await outboxSeqs(rig.sql), seqs, "every kept row is still there");
  assert.deepEqual(await ledgerRows(rig.ledger.peer), [], "the re-plan recorded no intent");
  assert.deepEqual(rig.target.log, [], "nothing was written to Mongo");
}

test("preview clears without a digest once the rolled-back re-plan and the read-only checks pass: halt-cleared, a draft the ledger accepts, and the kept rows drain next", async () => {
  await withRig(async (rig) => {
    const seqs = await halted(rig);
    assert.equal(await rig.clear({ reason: REASON }), EXIT.OK, rig.stderr);

    const row = await loadReverseState(rig.sql);
    assert.deepEqual([row.state, row.clearedReason, row.clearedNs, row.clearedKind, row.clearedBy], [
      "RUNNING",
      REASON,
      ACCOUNTS_NS,
      "rejection",
      "kunanon",
    ]);
    assert.deepEqual(rig.pages, [{ kind: "halt-cleared", code: "reverse.mongo-write-failed.11000", ns: ACCOUNTS_NS }]);
    assert.deepEqual(await outboxSeqs(rig.sql), seqs, "the clear keeps every row; the next batch mirrors them");
    assert.deepEqual(await ledgerRows(rig.ledger.peer), []);
    assert.deepEqual(rig.target.log, []);
    assert.deepEqual(rig.checks.calls, [`missingWrites ${ACCOUNTS_NS}:insert+update`, "uniqueHolders 1 in a window of 1"]);
    assert.deepEqual(rig.checks.checked, [ID_A]);
    assert.match(
      rig.stdout,
      /reverse-clear-halt plan on preview: reason mongo-write-failed\.11000 in gogocash\.accounts, halt kind rejection, halted at \d{4}-\d\d-\d\dT[\d:.]+Z; re-plan planned \(\d+ kept rows?, 1 document\); Mongo checks: reachable, write-privileges \(no authenticated user\), unique-holders/,
    );
    assert.match(rig.stdout, /cleared the reverse halt \(mongo-write-failed\.11000\); the reverse mirror is RUNNING, and the next reverse-run mirrors the kept outbox rows in order/);
    const draft = draftOf(rig);
    assert.deepEqual(ledgerCheck.validateEntry(draft), []);
    assert.match(draft, /^---\nstep_id: reverse-clear-halt\nenvironment: preview\nplan_digest: none\noperator: kunanon\n/);
    assert.match(draft, /applied_at: 2026-10-05T12:00:01Z/);
    assert.match(draft, /in gogocash\.accounts \(halt kind rejection\)/);
    assertValueFree(rig.output(), "output");

    // The kept rows drain on the next reverse-run, in order.
    const controller = new AbortController();
    const run = await runReverse(
      ["reverse-run"],
      rig.deps({
        heartbeat: { beat: () => undefined, stop: () => undefined },
        signal: controller.signal,
        sleep: async () => {
          if ((await outboxSeqs(rig.sql)).length === 0) controller.abort();
        },
        tuning: { checkMs: 0 },
      }),
    );
    assert.equal(run, EXIT.OK, rig.stderr);
    assert.equal(rig.target.get(ACCOUNTS_NS, oid(ID_A))?.displayName, "Synthetic value A");
  });
});

test("production without --confirm-plan-digest prints the plan and its digest and clears nothing; a wrong digest is refused; the printed one clears", async () => {
  await withRig(async (rig) => {
    const seqs = await halted(rig);
    assert.equal(await rig.clear({ reason: REASON, environment: "production" }), EXIT.USAGE);
    assert.match(rig.stderr, /refusing reverse-clear-halt \(confirmation-required\): resuming production writes to Mongo needs the founder's approval/);
    const digest = digestOf(rig);
    assert.ok(digest !== undefined, rig.stdout);
    assert.deepEqual(rig.pages, []);
    assert.doesNotMatch(rig.stdout, /step_id/);
    await assertUntouched(rig, seqs);

    assert.equal(await rig.clear({ reason: REASON, environment: "production", "confirm-plan-digest": "0123456789abcdef" }), EXIT.USAGE);
    assert.match(rig.stderr, /refusing reverse-clear-halt \(plan-digest-mismatch\): the live plan is not the one confirmed/);
    await assertUntouched(rig, seqs);

    assert.equal(await rig.clear({ reason: REASON, environment: "production", "confirm-plan-digest": digest! }), EXIT.OK, rig.stderr);
    assert.equal(digestOf(rig), digest, "the same live plan");
    assert.equal((await loadReverseState(rig.sql)).state, "RUNNING");
    const draft = draftOf(rig);
    assert.match(draft, new RegExp(`\\nenvironment: production\\nplan_digest: ${digest}\\n`));
    assert.deepEqual(ledgerCheck.validateEntry(draft), []);
    assert.deepEqual(rig.pages, [{ kind: "halt-cleared", code: "reverse.mongo-write-failed.11000", ns: ACCOUNTS_NS }]);
    assertValueFree(rig.output(), "output");
  });
});

test("the digest covers the environment, the halt's kind and time and the checks: a re-halt with the same cause is a new plan", async () => {
  await withRig(async (rig) => {
    await halted(rig);
    const digests = new Map<string, string>();
    const plan = async (label: string, flags: Record<string, string>) => {
      assert.equal(await rig.clear({ reason: REASON, environment: "production", ...flags }), EXIT.USAGE);
      digests.set(label, digestOf(rig)!);
    };
    await plan("production", {});
    await plan("production again", {});
    assert.equal(digests.get("production again"), digests.get("production"), "a plan is stable while nothing changes");
    rig.checks.unique = "unchecked";
    await plan("unchecked", {});
    assert.match(rig.stdout, /re-plan planned-unchecked .*unique-holders unchecked/);
    rig.checks.unique = "clear";
    // Another time for the same cause, as a clear and a new halt would leave it.
    await rig.sql.query("UPDATE sync.mirror_consumer SET halted_at = halted_at - interval '1 second'");
    await plan("re-halted", {});
    const values = [...digests].filter(([label]) => label !== "production again").map(([, digest]) => digest);
    assert.equal(new Set(values).size, values.length, JSON.stringify([...digests]));
    // Preview prints its own digest and checks a confirmed one too.
    assert.equal(await rig.clear({ reason: REASON, "confirm-plan-digest": digests.get("re-halted")! }), EXIT.USAGE);
    assert.match(rig.stderr, /plan-digest-mismatch/, "the production digest is not the preview plan's");
  });
});

test("a wrong --reason or a RUNNING row reports halt-changed (exit 2) and probes or clears nothing", async () => {
  await withRig(async (rig) => {
    const seqs = await halted(rig);
    for (const reason of ["mongo-write-failed", "mongo-write-failed.121", "consumer-failed"]) {
      assert.equal(await rig.clear({ reason }), EXIT.USAGE, reason);
      assert.match(rig.stderr, new RegExp(`refusing reverse-clear-halt \\(halt-changed\\): the reverse mirror is HALTED with mongo-write-failed\\.11000, not ${reason.replace(".", "\\.")}; nothing was cleared`));
    }
    assert.deepEqual(rig.checks.calls, []);
    await assertUntouched(rig, seqs);

    await clearReverseHalt(rig.sql, { reason: REASON, ns: ACCOUNTS_NS, operator: "someone-else" });
    assert.equal(await rig.clear({ reason: REASON }), EXIT.USAGE);
    assert.match(rig.stderr, /refusing reverse-clear-halt \(halt-changed\): the reverse mirror is RUNNING, not HALTED with mongo-write-failed\.11000; nothing was cleared/);
    assert.equal((await loadReverseState(rig.sql)).clearedBy, "someone-else", "the other clear stands");
    assert.deepEqual(rig.pages, []);
    assertValueFree(rig.output(), "output");
  });
});

test("a halt that changes between the plan and the clear is halt-changed: re-halted at another time, or cleared and halted again elsewhere", async () => {
  await withRig(async (rig) => {
    const seqs = await halted(rig);
    // The same cause marked again at another time while the checks run.
    rig.checks.during = async () => {
      await rig.sql.query("UPDATE sync.mirror_consumer SET halted_at = halted_at - interval '1 second'");
    };
    assert.equal(await rig.clear({ reason: REASON }), EXIT.USAGE);
    assert.match(rig.stderr, /refusing reverse-clear-halt \(halt-changed\): the halt changed during the check; nothing was cleared/);
    await assertUntouched(rig, seqs);
    assert.deepEqual(rig.pages, []);

    // Cleared by someone else during the checks: the compare-and-set finds no HALTED row.
    rig.checks.during = async () => {
      await clearReverseHalt(rig.sql, { reason: REASON, ns: ACCOUNTS_NS, operator: "someone-else" });
    };
    assert.equal(await rig.clear({ reason: REASON }), EXIT.USAGE);
    assert.match(rig.stderr, /\(halt-changed\): the halt changed during the check/);
    assert.equal((await loadReverseState(rig.sql)).clearedBy, "someone-else");
    assert.deepEqual(rig.pages, []);
  });
});

test("a refusal that persists in the rolled-back re-plan exits 4 cause-persists with its code; once fixed, the same command clears", async () => {
  await withRig(async (rig) => {
    const halt: ReverseHalt = { code: "group-not-pg-owned", kind: "refusal", ns: ACCOUNTS_NS, detail: "profile" };
    const seqs = await halted(rig, halt);
    // The fix is the ownership row; before it, the re-plan refuses the same way.
    await setOwners(rig.sql, { profile: "mongo" });
    assert.equal(await rig.clear({ reason: "group-not-pg-owned.profile" }), EXIT.HALTED);
    assert.match(
      rig.stderr,
      /refusing reverse-clear-halt: cause-persists \(reverse\.group-not-pg-owned\.profile\) in the rolled-back re-plan; the reverse mirror stays HALTED and nothing was cleared/,
    );
    assert.deepEqual(rig.checks.calls, [], "no Mongo check after a failed re-plan");
    await assertUntouched(rig, seqs, halt);

    await setOwners(rig.sql, { profile: "pg" });
    assert.equal(await rig.clear({ reason: "group-not-pg-owned.profile" }), EXIT.OK, rig.stderr);
    assert.match(rig.stdout, /halt kind refusal.*re-plan planned .*Mongo checks: reachable, write-privileges \(no authenticated user\)$/m);
    assert.deepEqual(rig.pages, [{ kind: "halt-cleared", code: "reverse.group-not-pg-owned.profile", ns: ACCOUNTS_NS }]);
  });
});

test("a namespace the deployed specs do not configure stays ns-unconfigured in the re-plan until a spec arrives", async () => {
  await withRig(async (rig) => {
    const halt: ReverseHalt = { code: "ns-unconfigured", kind: "refusal", ns: ACCOUNTS_NS, detail: null };
    const seqs = await halted(rig, halt);
    assert.equal(await rig.clear({ reason: "ns-unconfigured" }, { namespaces: () => [] }), EXIT.HALTED);
    assert.match(rig.stderr, /cause-persists \(reverse\.ns-unconfigured\) in the rolled-back re-plan/);
    await assertUntouched(rig, seqs, halt);
    assert.equal(await rig.clear({ reason: "ns-unconfigured" }), EXIT.OK, rig.stderr);
  });
});

test("a rejection's read-only Mongo check: a holder, an oversize image or missing write privileges refuse; an unchecked rule clears as planned-unchecked", async () => {
  for (const [detail, setup, exit, expected] of [
    [11000, (c: FakeChecks) => (c.unique = "persists"), EXIT.HALTED, /cause-persists \(unique-value-held\) in the read-only Mongo check: a document outside the kept rows holds a value a unique index needs/],
    [17420, (c: FakeChecks) => (c.sizes = "persists"), EXIT.HALTED, /cause-persists \(image-too-large\) in the read-only Mongo check/],
    [10334, (c: FakeChecks) => (c.sizes = "persists"), EXIT.HALTED, /cause-persists \(image-too-large\)/],
    [13, (c: FakeChecks) => (c.missing = [ACCOUNTS_NS]), EXIT.HALTED, /cause-persists \(write-privileges-missing\) in the read-only Mongo check: 1 namespace lacks/],
    [11000, (c: FakeChecks) => (c.unique = "unchecked"), EXIT.OK, /re-plan planned-unchecked .*unique-holders unchecked/],
    [17420, (c: FakeChecks) => (c.sizes = "unchecked"), EXIT.OK, /re-plan planned-unchecked .*image-size unchecked/],
    [121, () => undefined, EXIT.OK, /re-plan planned-unchecked .*validator unchecked/],
    ["unacknowledged", () => undefined, EXIT.OK, /re-plan planned-unchecked .*rule unchecked/],
    [13, (c: FakeChecks) => (c.missing = []), EXIT.OK, /re-plan planned \(.*write-privileges$/m],
    // An Unauthorized halt and no authenticated user to check: reads cannot tell.
    [13, (c: FakeChecks) => (c.missing = null), EXIT.OK, /re-plan planned-unchecked \(.*write-privileges \(no authenticated user\)$/m],
  ] as const) {
    await withRig(async (rig) => {
      const halt: ReverseHalt = { ...DUPLICATE, detail };
      const seqs = await halted(rig, halt);
      setup(rig.checks);
      const code = await rig.clear({ reason: `mongo-write-failed.${detail}` });
      assert.equal(code, exit, `${detail}: ${rig.stderr}`);
      assert.match(rig.output(), expected, String(detail));
      if (exit === EXIT.HALTED) await assertUntouched(rig, seqs, halt);
      else assert.match(draftOf(rig), /could not evaluate|passed/);
      assertValueFree(rig.output(), String(detail));
    });
  }
});

test("Mongo that cannot be reached in the check is cause-persists for every kind; the re-plan alone is not enough", async () => {
  for (const halt of [
    DUPLICATE,
    { code: "mongo-write-failed", kind: "transient", ns: ACCOUNTS_NS, detail: "MongoNetworkError" },
    { code: "sql-failed", kind: "transient", ns: null, detail: "ECONNRESET" },
  ] satisfies ReverseHalt[]) {
    await withRig(async (rig) => {
      const seqs = await halted(rig, halt);
      rig.checks.unreachable = true;
      const reason = `${halt.code}.${halt.detail}`;
      assert.equal(await rig.clear({ reason }), EXIT.HALTED, reason);
      assert.match(rig.stderr, /refusing reverse-clear-halt: cause-persists \(MongoServerSelectionError\) in the read-only Mongo check/);
      await assertUntouched(rig, seqs, halt);
      assertValueFree(rig.output(), reason);
    });
  }
});

test("an empty outbox: a rejection or refusal lost the rows it kept, so probe-no-rows refuses; a transient or unexpected halt clears with re-plan no-rows", async () => {
  for (const [halt, exit] of [
    [DUPLICATE, EXIT.HALTED],
    [{ code: "outbox-changed", kind: "refusal", ns: null, detail: 3 }, EXIT.HALTED],
    [{ code: "sql-failed", kind: "transient", ns: null, detail: "ECONNRESET" }, EXIT.OK],
    [{ code: "consumer-failed", kind: "unexpected", ns: null, detail: "TypeError" }, EXIT.OK],
  ] as const) {
    await withRig(async (rig) => {
      assert.equal(await markReverseHalted(rig.sql, halt), true);
      const reason = `${halt.code}.${halt.detail}`;
      assert.equal(await rig.clear({ reason }), exit, `${reason}: ${rig.stderr}`);
      if (exit === EXIT.HALTED) {
        assert.match(rig.stderr, new RegExp(`refusing reverse-clear-halt: probe-no-rows; a ${halt.kind} halt keeps the rows of its batch, and the outbox has none`));
        assert.equal((await loadReverseState(rig.sql)).state, "HALTED");
      } else {
        assert.match(rig.stdout, /re-plan no-rows \(0 kept rows, 0 documents\); Mongo checks: reachable, write-privileges \(no authenticated user\)/);
        assert.match(draftOf(rig), /found no kept row, which this halt kind allows/);
        assert.equal((await loadReverseState(rig.sql)).state, "RUNNING");
      }
    });
  }
});

test("before connecting: a draft the ledger would refuse, a refused echo key or a bad flag exits 2; after: no schema exits 5 and a failed connect 4", async () => {
  await withRig(async (rig) => {
    // An operator name that spells an internal hostname passes the flag's shape but not the ledger.
    assert.equal(await rig.clear({ reason: REASON, operator: "bridge.railway.internal" }), EXIT.USAGE);
    assert.match(rig.stderr, /refusing reverse-clear-halt \(ledger-draft\): scripts\/check-migration-ledger\.mjs: internal hostname; nothing was written/);
    assert.equal(await rig.clear({ reason: "Not-A-Code" }), EXIT.USAGE);
    assert.match(rig.stderr, /USAGE: --reason must be the stored halt's reason/);
    assert.equal(
      await rig.clear({ reason: REASON }, {
        readEchoKey: () => {
          throw new Error("unreadable");
        },
      }),
      EXIT.USAGE,
    );
    assert.deepEqual(rig.connects, [], "none of these connected");
    assert.equal(
      await rig.clear({ reason: REASON }, {
        connect: async () => {
          throw Object.assign(new Error(`at ${HOST}`), { name: "MongoServerSelectionError" });
        },
      }),
      EXIT.HALTED,
    );
    assert.match(rig.stderr, /could not connect or prepare the targets \(MongoServerSelectionError\)/);
    assertValueFree(rig.output(), "output");
  });
  await withRig(
    async (rig) => {
      assert.equal(await rig.clear({ reason: REASON }), EXIT.NOT_INITIALISED);
      assert.match(rig.stderr, /the reverse schema is not installed/);
    },
    { schema: false },
  );
});

test("the re-plan covers every kept document of the halted namespace and plans them as the consumer would, writing nothing", async () => {
  await withRig(async (rig) => {
    await setOwners(rig.sql, { profile: "pg" });
    await insertAccount(rig.sql, ID_A, { displayName: "Synthetic value A" });
    await insertAccount(rig.sql, ID_B, { displayName: "Synthetic value B" });
    await rig.sql.query("DELETE FROM app.accounts WHERE id = $1::text", [ID_B]);
    await markReverseHalted(rig.sql, DUPLICATE);
    const seqs = await outboxSeqs(rig.sql);
    rig.checks.unique = "persists";
    assert.equal(await rig.clear({ reason: REASON }), EXIT.HALTED);
    // A's update and B's delete were planned; only the update has an image to check.
    assert.deepEqual(rig.checks.calls, [`missingWrites ${ACCOUNTS_NS}:insert+remove+update`, "uniqueHolders 1 in a window of 2"]);
    assert.deepEqual(rig.checks.checked, [ID_A]);
    await assertUntouched(rig, seqs);
  });
});

const ROLE_MANIFEST = readFileSync(new URL("../../../packages/db/roles/roles.sql", import.meta.url), "utf8");

test("as bridge_reverse with only its generated grants (src/flip/grants.ts), reverse-clear-halt re-plans, clears, and reverse-run drains; without UPDATE on sync.mirror_consumer it clears nothing", async () => {
  await withRig(async (rig, db) => {
    // The roles of packages/db/roles/roles.sql, and the grants a flip applies for this ownership.
    await db.exec(ROLE_MANIFEST);
    await applyMirrorWritesSchema(rig.sql);
    await applyStrayWritesSchema(rig.sql);
    const seqs = await halted(rig);
    await rig.sql.transaction((tx) => applyFlipGrants(tx, [ACCOUNTS_SPEC]));
    // A domain schema's USAGE comes through domain_usage, as the manifest grants it on the D1 schemas.
    await rig.sql.query("GRANT USAGE ON SCHEMA app TO domain_usage");
    const reverse = MANIFEST_ROLES.reverse;

    assert.equal(await asRole(rig.sql, reverse, () => rig.clear({ reason: REASON, environment: "production" })), EXIT.USAGE, rig.stderr);
    const digest = digestOf(rig)!;
    await assertUntouched(rig, seqs);

    // The re-plan sets the row back inside its transaction, so it needs the consumer's UPDATE too.
    await rig.sql.query(`REVOKE UPDATE ON sync.mirror_consumer FROM ${reverse}`);
    assert.equal(await asRole(rig.sql, reverse, () => rig.clear({ reason: REASON, environment: "production", "confirm-plan-digest": digest })), EXIT.HALTED);
    assert.match(rig.stderr, /reverse-clear-halt stopped \(SqlError 42501\); nothing was cleared/);
    await assertUntouched(rig, seqs);
    await rig.sql.query(`GRANT UPDATE ON sync.mirror_consumer TO ${reverse}`);

    assert.equal(
      await asRole(rig.sql, reverse, () => rig.clear({ reason: REASON, environment: "production", "confirm-plan-digest": digest })),
      EXIT.OK,
      rig.stderr,
    );
    assert.equal((await loadReverseState(rig.sql)).clearedBy, "kunanon");

    const controller = new AbortController();
    const drained = await asRole(rig.sql, reverse, () =>
      runReverse(
        ["reverse-run"],
        rig.deps({
          heartbeat: { beat: () => undefined, stop: () => undefined },
          signal: controller.signal,
          sleep: async () => {
            controller.abort();
          },
          tuning: { checkMs: 0 },
        }),
      ),
    );
    assert.equal(drained, EXIT.OK, rig.stderr);
    assert.deepEqual(await outboxSeqs(rig.sql), []);
    assert.equal(rig.target.get(ACCOUNTS_NS, oid(ID_A))?.displayName, "Synthetic value A");
  });
});
