import assert from "node:assert/strict";
import { test } from "node:test";
import {
  WAYS,
  WAY_LABELS,
  bindsRoot,
  describeOutcome,
  probe,
  recommend,
  renderTable,
} from "./mongo-readonly-drill.mjs";

// These tests start no database: they pin how an observation is worded and how
// the recommendation is drawn from the observations. The run against a real
// `mongod` is the drill itself (`node scripts/migration/mongo-readonly-drill.mjs`).

const observation = (overrides = {}) => ({
  appWrite: "refused (NotWritablePrimary)",
  read: "ok",
  fullRead: "ok",
  openTransaction: "refused (NotWritablePrimary)",
  rootWrite: "refused (NotWritablePrimary)",
  transactionCommitted: false,
  lifted: true,
  lift: "lifted in 0.1 s",
  ...overrides,
});

test("every way has a label", () => {
  assert.deepEqual(WAYS, ["role", "fsyncLock", "stepDown"]);
  for (const way of WAYS) assert.ok(WAY_LABELS[way]);
});

test("describeOutcome words a success, a wait, a refusal and an error", () => {
  assert.equal(describeOutcome({ ok: true }), "ok");
  assert.equal(describeOutcome({ ok: false, timedOut: true }), "left waiting");
  assert.equal(
    describeOutcome({ ok: false, timedOut: false, codeName: "Unauthorized" }),
    "refused (Unauthorized)",
  );
  assert.equal(
    describeOutcome({ ok: false, timedOut: false, codeName: null }),
    "error (no name)",
  );
  assert.equal(
    describeOutcome({
      ok: false,
      timedOut: false,
      codeName: "NotWritablePrimary",
      transient: true,
    }),
    "refused (NotWritablePrimary, marked for a retry)",
  );
});

test("describeOutcome never calls a dropped connection or a bug a refusal", () => {
  for (const codeName of [
    "MongoNetworkError",
    "MongoServerSelectionError",
    "TypeError",
  ]) {
    assert.equal(
      describeOutcome({ ok: false, timedOut: false, codeName }),
      `error (${codeName})`,
    );
  }
});

test("probe records the label that makes the driver try a transaction again", async () => {
  const error = Object.assign(new Error("x"), {
    codeName: "NotWritablePrimary",
    hasErrorLabel: (label) => label === "TransientTransactionError",
  });
  const result = await probe(async () => {
    throw error;
  }, 50);
  assert.equal(result.transient, true);
});

test("probe reports a write that succeeds", async () => {
  assert.deepEqual(await probe(async () => 1, 50), { ok: true });
});

test("probe reports a refused write by its code name, never by its message", async () => {
  const error = Object.assign(
    new Error("not authorized on drill to execute command as user app"),
    {
      codeName: "Unauthorized",
    },
  );
  const result = await probe(async () => {
    throw error;
  }, 50);
  assert.deepEqual(result, {
    ok: false,
    timedOut: false,
    codeName: "Unauthorized",
    transient: false,
  });
  assert.ok(!JSON.stringify(result).includes("app"));
});

test('probe calls a write that never answers "left waiting"', async () => {
  const result = await probe(() => new Promise(() => {}), 20);
  assert.deepEqual(result, { ok: false, timedOut: true });
});

test("probe calls the server's own time limit left waiting, not refused", async () => {
  const result = await probe(async () => {
    throw Object.assign(new Error("operation exceeded time limit"), {
      codeName: "MaxTimeMSExpired",
    });
  }, 50);
  assert.deepEqual(result, { ok: false, timedOut: true });
});

test("bindsRoot is false only when root can still write", () => {
  assert.equal(bindsRoot(observation({ rootWrite: "ok" })), false);
  assert.equal(bindsRoot(observation({ rootWrite: "left waiting" })), true);
  assert.equal(bindsRoot(observation()), true);
});

test("recommend rejects a way that leaves root able to write", () => {
  const pick = recommend({
    role: observation({ appWrite: "refused (Unauthorized)", rootWrite: "ok" }),
  });
  assert.equal(pick.way, null);
});

test("recommend rejects a way that breaks reads, the full read or the lift", () => {
  assert.equal(
    recommend({ stepDown: observation({ read: "left waiting" }) }).way,
    null,
  );
  assert.equal(
    recommend({
      stepDown: observation({ fullRead: "refused (NotPrimaryNoSecondaryOk)" }),
    }).way,
    null,
  );
  assert.equal(
    recommend({ stepDown: observation({ lifted: false, lift: "NOT lifted" }) })
      .way,
    null,
  );
});

test("recommend rejects a way that lets the application write", () => {
  assert.equal(
    recommend({ stepDown: observation({ appWrite: "ok" }) }).way,
    null,
  );
});

test("recommend rejects a way where the open transaction still commits", () => {
  assert.equal(
    recommend({ stepDown: observation({ transactionCommitted: true }) }).way,
    null,
  );
});

test("recommend rejects a way whose write probe ended in an error", () => {
  for (const field of ["appWrite", "rootWrite"]) {
    const pick = recommend({
      stepDown: observation({ [field]: "error (MongoNetworkError)" }),
    });
    assert.equal(pick.way, null);
  }
});

test("recommend prefers a refused write to a waiting one", () => {
  const pick = recommend({
    role: observation({ appWrite: "refused (Unauthorized)", rootWrite: "ok" }),
    fsyncLock: observation({
      appWrite: "left waiting",
      rootWrite: "left waiting",
    }),
    stepDown: observation(),
  });
  assert.equal(pick.way, "stepDown");
  assert.match(pick.reason, /refused at once/);
});

test("recommend falls back to a waiting way and says the writers must stop first", () => {
  const pick = recommend({
    role: observation({ rootWrite: "ok" }),
    fsyncLock: observation({
      appWrite: "left waiting",
      rootWrite: "left waiting",
    }),
  });
  assert.equal(pick.way, "fsyncLock");
  assert.match(pick.reason, /stop the writers first/);
});

test("renderTable prints one row per observed way, in order", () => {
  const table = renderTable({
    stepDown: observation(),
    role: observation({ rootWrite: "ok" }),
  });
  const lines = table.split("\n");
  assert.equal(lines.length, 4);
  assert.ok(lines[2].startsWith(`| ${WAY_LABELS.role} |`));
  assert.ok(lines[3].startsWith(`| ${WAY_LABELS.stepDown} |`));
  assert.ok(lines[3].endsWith("| lifted in 0.1 s |"));
});
