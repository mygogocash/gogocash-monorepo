// Ambiguous commits, a connection lost mid-group, and duplicate delivery, on
// the real engines (#3018 C2; plan §14.2-B). Each case ends with the oracle
// over the whole workload, so every group is applied exactly once: raw.docs,
// typed rows and delete_log match the source, and stream_counts equal the
// events the stream delivered.
//
// The terminate cases need a Postgres backend (a PGlite database has no
// backend to terminate), so they run in the conformance workflow's e2e step
// and are SKIPPED on PGlite.

import assert from "node:assert/strict";

import {
  assertExit,
  assertOracle,
  openScenario,
  readReference,
  recover,
  rewindCheckpoint,
  storeState,
  writeMore,
  writeWorkload,
  writtenDigest,
} from "./harness.ts";
import { e2eTest } from "./e2e-test.ts";

const BATCH = 4;
const PG_ONLY = "needs a Postgres backend (SYNC_BRIDGE_TEST_PG_URL): PGlite has no backend to terminate";

/** A run that halts on `fault`, the oracle while HALTED, the recovery, and the oracle at the end. */
function haltsThenRecovers(label: string, fault: string, committedBefore: number) {
  return async (rs: Parameters<Parameters<typeof e2eTest>[1]>[0]) => {
    const scenario = await openScenario(rs, label);
    try {
      const workload = await writeWorkload(scenario.db);
      const reference = await readReference(scenario.db, scenario.startAt, workload.tail);
      assertExit(await scenario.run(["run"], { fault, until: workload.end, batchSize: BATCH }), 4, fault);
      assert.equal((await storeState(scenario)).reason, "sql-error");
      const halted = await assertOracle(scenario, reference, `halted by ${fault}`, { state: "HALTED" });
      assert.equal(halted.groups, committedBefore, `the groups committed before the halt (${fault})`);
      assert.equal(await recover(scenario, workload.end, { batchSize: BATCH }), 1, "one clear-halt");
      await assertOracle(scenario, reference, `the end after ${fault}`, { final: workload.end });
    } finally {
      await scenario.close();
    }
  };
}

e2eTest(
  "an ambiguous COMMIT that landed (the acknowledgement lost): the run halts, clear-halt resumes after the group, and it counts once",
  haltsThenRecovers("ack_lost", "ack-lost@commit-ack-lost:5", 5),
);

e2eTest(
  "an ambiguous COMMIT that never landed (the backend terminated before COMMIT): the group applies once after the clear",
  haltsThenRecovers("never_landed", "terminate@before-commit:5", 4),
  600_000,
  { pgOnly: PG_ONLY },
);

e2eTest(
  "a primary failover mid-group on a direct connection (the backend terminated after 3 statements): nothing of the group lands; it applies once",
  haltsThenRecovers("failover", "terminate@tx-stmt-3:6", 5),
  600_000,
  { pgOnly: PG_ONLY },
);

e2eTest("duplicate delivery: every group delivered twice is a no-op the second time", async (rs) => {
  const scenario = await openScenario(rs, "redeliver");
  try {
    const workload = await writeWorkload(scenario.db);
    const reference = await readReference(scenario.db, scenario.startAt, workload.tail);
    assertExit(await scenario.run(["run"], { redeliver: true, until: workload.end, batchSize: BATCH }), 0, "the run with re-delivery");
    await assertOracle(scenario, reference, "every group delivered twice", { final: workload.end });
  } finally {
    await scenario.close();
  }
});

e2eTest("a checkpoint rewound to an older history row: the re-delivered groups halt group-regressed and write nothing; restored, it resumes", async (rs) => {
  const scenario = await openScenario(rs, "rewound");
  try {
    const workload = await writeWorkload(scenario.db);
    assertExit(await scenario.run(["run"], { until: workload.end, batchSize: BATCH }), 0, "the first run");
    const written = await writtenDigest(scenario);

    await rewindCheckpoint(scenario, 3);
    const more = await writeMore(scenario.db, "after-rewind");
    assertExit(await scenario.run(["run"], { until: more.end, batchSize: BATCH }), 4, "the run from the rewound token");
    assert.deepEqual(await storeState(scenario), { state: "HALTED", reason: "group-regressed" });
    assert.equal(await writtenDigest(scenario), written, "the halted run wrote nothing");

    // The operator puts the token back on the last history row and clears.
    await rewindCheckpoint(scenario, 0);
    assert.equal(await recover(scenario, more.end, { batchSize: BATCH }), 1, "one clear-halt");
    const reference = await readReference(scenario.db, scenario.startAt, more.tail);
    await assertOracle(scenario, reference, "the end after the rewind", { final: more.end });
  } finally {
    await scenario.close();
  }
});

e2eTest("a checkpoint rewound by one row: the re-delivered last group is a no-op and later groups apply once", async (rs) => {
  const scenario = await openScenario(rs, "rewound_one");
  try {
    const workload = await writeWorkload(scenario.db);
    assertExit(await scenario.run(["run"], { until: workload.end, batchSize: BATCH }), 0, "the first run");
    await rewindCheckpoint(scenario, 1);
    const more = await writeMore(scenario.db, "after-rewind");
    assertExit(await scenario.run(["run"], { until: more.end, batchSize: BATCH }), 0, "the run from the rewound token");
    const reference = await readReference(scenario.db, scenario.startAt, more.tail);
    await assertOracle(scenario, reference, "the end after the one-row rewind", { final: more.end });
  } finally {
    await scenario.close();
  }
});
