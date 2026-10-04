// kill -9 at every stage, on the real engines (#3018 C2; plan §14.2-B). A
// stage child runs the bridge's real composition on rs0 and Postgres 17 (or a
// file-backed PGlite), SIGKILLs itself at one cut, and is restarted; after
// every restart the oracle compares the backend with the source as of the
// last committed group, and at the end with the whole workload.
//
// - The walk kills inside every group's transaction after each of its
//   statements, then before and after its COMMIT, one group at a time. It
//   learns each transaction's length by reaching past it (the child exits 13
//   before COMMIT when the statement it should die after never comes), so a
//   statement the applier adds later is killed after too.
// - Its completeness check is a traced dry run on a second store over the
//   same database: the walk must have killed after every statement of every
//   group the dry run committed, and the dry run (with one halt and one
//   clear-halt) must reach every port stage, each of which has a test below.
//
// Run with --test-concurrency=1 (npm run test:e2e). Synthetic data only.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { compareTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { KILL_MISSED, PORT_STAGES, type PortStage } from "../support/stages.ts";
import {
  assertExit,
  assertKilled,
  assertOracle,
  openScenario,
  readReference,
  recover,
  twinOf,
  writeWorkload,
  type OracleReport,
  type RefEvent,
  type Scenario,
  type Workload,
} from "./harness.ts";
import { e2eTest } from "./e2e-test.ts";

/** Small batches, so groups and the widest transaction span several of them. */
const BATCH = 4;

interface TracedTx {
  readonly pid: string;
  readonly n: string;
  readonly kinds: string[];
  committed: boolean;
}

/** The port stages reached and the apply transactions, in order, from a trace file. */
function parseTrace(text: string): { ports: Set<string>; transactions: TracedTx[] } {
  const ports = new Set<string>();
  const transactions: TracedTx[] = [];
  const byKey = new Map<string, TracedTx>();
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const parts = line.split(" ");
    const [pid, stage, n] = [parts[1]!, parts[2]!, parts[3]!];
    const detail = parts.slice(4).join(" ");
    if ((PORT_STAGES as readonly string[]).includes(stage)) {
      ports.add(stage);
      continue;
    }
    const key = `${pid} ${n}`;
    let tx = byKey.get(key);
    if (tx === undefined && stage.startsWith("tx-stmt-")) {
      tx = { pid, n, kinds: [], committed: false };
      byKey.set(key, tx);
      transactions.push(tx);
    }
    if (tx === undefined) continue;
    if (stage.startsWith("tx-stmt-")) tx.kinds.push(detail);
    if (stage === "commit-ack-lost") tx.committed = true;
  }
  return { ports, transactions };
}

const withoutCatalogReads = (kinds: readonly string[]) => kinds.filter((kind) => !kind.startsWith("SELECT information_schema."));

function sameAt(a: OracleReport, b: OracleReport): boolean {
  return a.groups === b.groups && JSON.stringify(a.resumeAt) === JSON.stringify(b.resumeAt);
}

e2eTest("the walk: kill -9 after every statement of every group's transaction, before and after its COMMIT; complete against a traced dry run", async (rs) => {
  const scenario = await openScenario(rs, "walk");
  const dir = mkdtempSync(join(tmpdir(), "sync-bridge-trace-"));
  try {
    const workload = await writeWorkload(scenario.db);
    const reference = await readReference(scenario.db, scenario.startAt, workload.tail);

    // The dry run, traced, on a second store: one halt (a statement fails in
    // the 3rd transaction), one clear-halt, then the run to the end.
    const dryTrace = join(dir, "dry.trace");
    const twin = await twinOf(scenario);
    try {
      const halted = await twin.run(["run"], { until: workload.end, batchSize: BATCH, trace: dryTrace, fault: "error@tx-stmt-1:3" });
      assertExit(halted, 4, "the dry run halts on the injected statement failure");
      const clear = await twin.run(["clear-halt", "--reason", "sql-error", "--operator", "e2e", "--environment", "preview"], { trace: dryTrace });
      assertExit(clear, 0, "the dry run's clear-halt");
      assertExit(await twin.run(["run"], { until: workload.end, batchSize: BATCH, trace: dryTrace }), 0, "the dry run to the end");
      await assertOracle(twin, reference, "the dry run", { final: workload.end });
    } finally {
      await twin.close();
    }
    const dry = parseTrace(readFileSync(dryTrace, "utf8"));
    assert.deepEqual([...dry.ports].sort(), [...PORT_STAGES].sort(), "the dry run reaches every port stage");
    assert.deepEqual(Object.keys(PORT_KILLS).sort(), [...PORT_STAGES].sort(), "every port stage has a kill test");
    const dryGroups = dry.transactions.filter((tx) => tx.committed).map((tx) => tx.kinds);
    assert.ok(dryGroups.length >= 15, `the workload commits at least 15 groups (${dryGroups.length})`);
    const widest = Math.max(...dryGroups.map((kinds) => kinds.length));

    // The walk.
    const walkTrace = join(dir, "walk.trace");
    let at = await assertOracle(scenario, reference, "before the walk");
    const walked: string[][] = [];
    let kills = 0;
    const beforeEnd = (report: OracleReport) => report.resumeAt === null || compareTs(report.resumeAt, workload.end) < 0;
    for (let group = 1; beforeEnd(at); group += 1) {
      let statements = 0;
      for (; ; statements += 1) {
        const spec = `tx-stmt-${statements}:1`;
        const run = await scenario.run(["run"], { killAt: spec, until: workload.end, batchSize: BATCH, trace: walkTrace });
        if (run.code === KILL_MISSED) break;
        assertKilled(run, `${spec} of group ${group}`);
        kills += 1;
        const after = await assertOracle(scenario, reference, `after ${spec} of group ${group}`);
        assert.ok(sameAt(after, at), `a kill after ${spec} of group ${group} commits nothing`);
      }
      assert.ok(statements > 0, `group ${group}: a run before the end marker always opens an apply transaction`);
      const missed = parseTrace(readFileSync(walkTrace, "utf8")).transactions.at(-1)!;
      walked.push(missed.kinds);
      assert.equal(missed.kinds.length, statements);

      assertKilled(await scenario.run(["run"], { killAt: "before-commit:1", until: workload.end, batchSize: BATCH }), `before-commit of group ${group}`);
      const before = await assertOracle(scenario, reference, `after before-commit of group ${group}`);
      assert.ok(sameAt(before, at), `a kill before the COMMIT of group ${group} commits nothing`);

      assertKilled(await scenario.run(["run"], { killAt: "commit-ack-lost:1", until: workload.end, batchSize: BATCH }), `commit-ack-lost of group ${group}`);
      const landed = await assertOracle(scenario, reference, `after commit-ack-lost of group ${group}`);
      assert.equal(landed.groups, at.groups + 1, `a kill after the COMMIT of group ${group} keeps it, once`);
      kills += 2;
      at = landed;
    }

    // Complete: the walk killed after every statement the dry run's groups
    // ran. The dry run may also have committed the tail write's group (a
    // postBatchResumeToken past it closes it in the end marker's batch); a
    // walk bounded by the end marker stops before it, and that group is one
    // marker insert, a shape the walk has already crossed.
    // The binder reads the catalog once per typed table per process, so a
    // walk step (a fresh process every time) runs those reads where the
    // warm dry run did not; the walk killed after them too.
    assert.ok(walked.length >= dryGroups.length - 1, `the walk crossed ${walked.length} of the dry run's ${dryGroups.length} groups`);
    assert.deepEqual(
      walked.map(withoutCatalogReads),
      dryGroups.slice(0, walked.length).map(withoutCatalogReads),
      "the walk covered every statement of every group the dry run committed",
    );
    assert.ok(widest >= 20, `the widest transaction runs every kind of write (${widest} statements)`);
    assert.ok(kills > 100, `the walk killed ${kills} times`);

    assertExit(await scenario.run(["run"], { until: workload.end, batchSize: BATCH }), 0, "the run after the walk");
    const final = await assertOracle(scenario, reference, "after the walk", { final: workload.end });
    assert.ok(final.compared > 0 && final.rebuilt > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await scenario.close();
  }
}, 1_200_000);

// ------------------------------------------------------------ port stages

type PortKill = (scenario: Scenario, workload: Workload, reference: readonly RefEvent[]) => Promise<void>;

/** A run that kills itself at `spec`; the oracle must hold on what it committed. */
const killRun =
  (spec: string): PortKill =>
  async (scenario, workload, reference) => {
    assertKilled(await scenario.run(["run"], { killAt: spec, until: workload.end, batchSize: BATCH }), spec);
    await assertOracle(scenario, reference, `after ${spec}`);
  };

/** A run that halts on a failed statement in the 5th group's transaction. */
async function halt(scenario: Scenario, workload: Workload, options: { killAt?: string } = {}) {
  return scenario.run(["run"], { fault: "error@tx-stmt-1:5", until: workload.end, batchSize: BATCH, ...options });
}

const CLEAR = ["clear-halt", "--reason", "sql-error", "--operator", "e2e", "--environment", "preview"];

const PORT_KILLS: Record<PortStage, PortKill> = {
  "after-preopen": killRun("after-preopen:1"),
  "after-batch": killRun("after-batch:3"),
  "after-group-closed": killRun("after-group-closed:7"),
  "after-apply": killRun("after-apply:7"),
  "after-beat": killRun("after-beat:7"),
  "after-halt-mark": async (scenario, workload, reference) => {
    assertKilled(await halt(scenario, workload, { killAt: "after-halt-mark:1" }), "after-halt-mark");
    const report = await assertOracle(scenario, reference, "after after-halt-mark", { state: "HALTED" });
    assert.equal(report.groups, 4, "the halted group committed nothing");
  },
  "after-probe": async (scenario, workload, reference) => {
    assertExit(await halt(scenario, workload), 4, "the halt");
    assertKilled(await scenario.run(CLEAR, { killAt: "after-probe:1" }), "after-probe");
    // The probe rolled back and the clear never ran.
    await assertOracle(scenario, reference, "after after-probe", { state: "HALTED" });
  },
  "after-clear": async (scenario, workload, reference) => {
    assertExit(await halt(scenario, workload), 4, "the halt");
    assertKilled(await scenario.run(CLEAR, { killAt: "after-clear:1" }), "after-clear");
    // The clear landed; its page and ledger draft did not.
    await assertOracle(scenario, reference, "after after-clear");
  },
};

for (const stage of PORT_STAGES) {
  e2eTest(`kill -9 at ${stage}, then restart: the oracle holds after the kill and at the end`, async (rs) => {
    const scenario = await openScenario(rs, stage.replaceAll("-", "_"));
    try {
      const workload = await writeWorkload(scenario.db);
      const reference = await readReference(scenario.db, scenario.startAt, workload.tail);
      await PORT_KILLS[stage](scenario, workload, reference);
      await recover(scenario, workload.end, { batchSize: BATCH });
      const final = await assertOracle(scenario, reference, `the end after ${stage}`, { final: workload.end });
      assert.ok(final.compared > 0);
    } finally {
      await scenario.close();
    }
  });
}
