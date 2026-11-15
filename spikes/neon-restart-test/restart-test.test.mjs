/**
 * Tests for the restart test (#6342). No database and no network: an in-memory
 * ledger stands in for Postgres and a fake fetch for the Neon API.
 *
 *   node --test restart-test.test.mjs
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  GOGOCASH_PROJECT_ID,
  projectGuard,
  serverProjectGuard,
  isNeonHost,
  percentile,
  summarize,
  errorLabel,
} from "./common.mjs";
import {
  backoffMs,
  commitKey,
  keyFor,
  amountFor,
  writeKey,
  prepareRun,
  writeLoop,
} from "./writer.mjs";
import {
  RESTART_TARGET,
  randomGapMs,
  isReady,
  classifyStatus,
  neonApi,
  runRestarts,
} from "./restarter.mjs";
import {
  PASS_RECONNECT_P95_MS,
  compareKeys,
  contiguous,
  pausePerRestart,
  evaluate,
  readRunFromDb,
} from "./checker.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SPIKE_PROJECT = "summer-wildflower-08153938";
const SPIKE_ENDPOINT = "ep-broad-frost-a1bjfgbw";

// ---------------------------------------------------------------------------
// An in-memory ledger with the same rules as the real tables: a unique key,
// a running total, and nothing visible until COMMIT. `failures` is a queue of
// faults, each consumed by the first statement it matches:
//   { at: "connect" }                  the connection attempt fails
//   { at: "insert" | "raise" }         the statement fails, nothing applied
//   { at: "commit", applied: false }   the connection drops before COMMIT lands
//   { at: "commit", applied: true }    COMMIT lands, then the connection drops
// ---------------------------------------------------------------------------
function fakeLedger(failures = []) {
  const db = { rows: new Map(), totals: { count: 0, sum: 0 }, connects: 0 };
  const fault = (at) => {
    if (failures.length && failures[0].at === at) return failures.shift();
    return null;
  };
  const dropped = () =>
    Object.assign(new Error("Connection terminated unexpectedly"), {});
  async function connect() {
    db.connects += 1;
    if (fault("connect"))
      throw Object.assign(new Error("x"), { code: "ECONNREFUSED" });
    let tx = null;
    let dead = false;
    return {
      ended: false,
      async query(sql, params = []) {
        if (dead) throw new Error("Client was closed and is not queryable");
        const s = sql.trim().toUpperCase();
        if (s === "BEGIN") {
          tx = { rows: new Map(), count: 0, sum: 0 };
          return { rowCount: 0, rows: [] };
        }
        if (s.startsWith("INSERT INTO RESTART_LEDGER")) {
          if (fault("insert")) {
            dead = true;
            throw dropped();
          }
          const [, key, amount] = params;
          if (db.rows.has(key) || tx.rows.has(key))
            return { rowCount: 0, rows: [] };
          tx.rows.set(key, amount);
          return { rowCount: 1, rows: [{ seq: db.rows.size + tx.rows.size }] };
        }
        if (s.startsWith("UPDATE RESTART_TOTALS")) {
          if (fault("raise")) {
            dead = true;
            throw dropped();
          }
          const [, amount] = params;
          tx.count += 1;
          tx.sum += amount;
          return { rowCount: 1, rows: [] };
        }
        if (s === "COMMIT") {
          const f = fault("commit");
          if (f && !f.applied) {
            dead = true;
            tx = null;
            throw dropped();
          }
          for (const [k, v] of tx.rows) db.rows.set(k, v);
          db.totals.count += tx.count;
          db.totals.sum += tx.sum;
          tx = null;
          if (f) {
            dead = true;
            throw dropped();
          }
          return { rowCount: 0, rows: [] };
        }
        if (s === "ROLLBACK") {
          tx = null;
          return { rowCount: 0, rows: [] };
        }
        throw new Error(`unexpected statement ${s.slice(0, 30)}`);
      },
      async end() {
        this.ended = true;
        dead = true;
      },
    };
  }
  return { db, connect };
}

function fakeClock() {
  let t = 1_000_000;
  const sleeps = [];
  return {
    now: () => t,
    sleep: async (ms) => {
      sleeps.push(ms);
      t += ms;
    },
    advance: (ms) => {
      t += ms;
    },
    sleeps,
  };
}

async function writeKeys(ledger, clock, count, extra = {}) {
  const state = { client: null };
  const records = [];
  for (let i = 0; i < count; i += 1) {
    records.push(
      await writeKey(state, {
        runId: "t1",
        index: i,
        connect: ledger.connect,
        sleep: clock.sleep,
        now: clock.now,
        maxOutageMs: 60_000,
        ...extra,
      }),
    );
  }
  return records;
}

// --------------------------------- common ----------------------------------

test("the guard refuses the gogocash project and malformed ids, and allows the spike", () => {
  assert.equal(GOGOCASH_PROJECT_ID, "quiet-wind-76450848");
  assert.equal(projectGuard(GOGOCASH_PROJECT_ID).ok, false);
  assert.match(projectGuard(GOGOCASH_PROJECT_ID).reason, /gogocash/);
  assert.equal(projectGuard(` ${GOGOCASH_PROJECT_ID} `).ok, false);
  assert.equal(projectGuard(GOGOCASH_PROJECT_ID.toUpperCase()).ok, false);
  assert.equal(projectGuard("").ok, false);
  assert.equal(projectGuard(undefined).ok, false);
  assert.equal(projectGuard("../projects").ok, false);
  assert.equal(projectGuard(SPIKE_PROJECT).ok, true);
});

/** A client whose server reports `projectId` as `neon.project_id`; it records every statement. */
function guardClient(projectId) {
  const statements = [];
  return {
    statements,
    async query(sql) {
      statements.push(sql);
      if (/neon\.project_id/.test(sql))
        return { rows: [{ project_id: projectId }], rowCount: 1 };
      return { rows: [{ n: 1, count: "0", sum: "0" }], rowCount: 1 };
    },
  };
}

test("a Neon host is recognised from the connection string, without printing it", () => {
  assert.equal(
    isNeonHost(
      "postgresql://u:p@ep-x-pooler.ap-southeast-1.aws.neon.tech/db?sslmode=require",
    ),
    true,
  );
  assert.equal(
    isNeonHost("postgresql://u:p@ep-x.ap-southeast-1.aws.neon.tech:5432/db"),
    true,
  );
  assert.equal(isNeonHost("postgresql://u:p@127.0.0.1:5432/db"), false);
  assert.equal(isNeonHost("postgresql://u:p@neon.tech.example.com/db"), false);
  assert.equal(isNeonHost("not a url"), false);
  assert.equal(isNeonHost(undefined), false);
});

test("the server-side guard reads neon.project_id and refuses gogocash, another project, and a silent Neon host", async () => {
  const gogocash = await serverProjectGuard(
    guardClient(GOGOCASH_PROJECT_ID),
    SPIKE_PROJECT,
    {
      neonHost: true,
    },
  );
  assert.equal(gogocash.ok, false);
  assert.match(gogocash.reason, /gogocash/);

  const other = await serverProjectGuard(
    guardClient("other-project-123"),
    SPIKE_PROJECT,
    {
      neonHost: true,
    },
  );
  assert.equal(other.ok, false);
  assert.match(other.reason, /NEON_PROJECT_ID/);

  const spike = await serverProjectGuard(
    guardClient(SPIKE_PROJECT),
    SPIKE_PROJECT,
    {
      neonHost: true,
    },
  );
  assert.deepEqual([spike.ok, spike.server], [true, "neon_spike"]);

  const silentNeon = await serverProjectGuard(
    guardClient(null),
    SPIKE_PROJECT,
    { neonHost: true },
  );
  assert.equal(silentNeon.ok, false);
  assert.match(silentNeon.reason, /refused/);

  const local = await serverProjectGuard(guardClient(null), SPIKE_PROJECT, {
    neonHost: false,
  });
  assert.deepEqual([local.ok, local.server], [true, "not_neon"]);
});

test("the writer's setup runs the server-side guard first and creates nothing when it refuses", async () => {
  const refused = guardClient(GOGOCASH_PROJECT_ID);
  const out = await prepareRun(refused, {
    projectId: SPIKE_PROJECT,
    runId: "r1",
    neonHost: true,
  });
  assert.equal(out.ok, false);
  assert.match(out.reason, /gogocash/);
  assert.equal(refused.statements.length, 1, "only the guard's read ran");

  const ok = guardClient(SPIKE_PROJECT);
  const ran = await prepareRun(ok, {
    projectId: SPIKE_PROJECT,
    runId: "r1",
    neonHost: true,
  });
  assert.deepEqual([ran.ok, ran.server], [true, "neon_spike"]);
  assert.match(ok.statements[0], /neon\.project_id/);
  assert.ok(
    ok.statements.some((s) =>
      /CREATE TABLE IF NOT EXISTS restart_ledger/.test(s),
    ),
  );
  assert.match(ok.statements.at(-1), /INSERT INTO restart_totals/);
});

test("the checker runs the server-side guard first and reads no ledger row when it refuses", async () => {
  for (const [projectId, neonHost] of [
    [GOGOCASH_PROJECT_ID, true],
    [null, true],
  ]) {
    const client = guardClient(projectId);
    const out = await readRunFromDb(client, {
      projectId: SPIKE_PROJECT,
      neonHost,
      runId: "r1",
    });
    assert.equal(out.refused !== undefined, true);
    assert.match(out.refused, /refused/);
    assert.ok(
      !client.statements.some((s) => /restart_ledger|restart_totals/.test(s)),
    );
  }
});

test("nearest-rank percentiles, no reordering of the input", () => {
  const values = [5, 1, 4, 2, 3];
  assert.equal(percentile(values, 50), 3);
  assert.equal(percentile(values, 95), 5);
  assert.equal(percentile([], 50), null);
  assert.deepEqual(values, [5, 1, 4, 2, 3]);
  assert.deepEqual(summarize([3, 9, 1]), {
    count: 3,
    p50_ms: 3,
    p95_ms: 9,
    max_ms: 9,
  });
  assert.deepEqual(summarize([]), {
    count: 0,
    p50_ms: null,
    p95_ms: null,
    max_ms: null,
  });
});

test("an error is reduced to a label: a code, a known driver message, or its name", () => {
  assert.equal(
    errorLabel({ code: "57P01", message: "terminating connection" }),
    "57P01",
  );
  assert.equal(
    errorLabel(new Error("Connection terminated unexpectedly")),
    "connection_terminated",
  );
  assert.equal(errorLabel(new Error("Query read timeout")), "query_timeout");
  assert.equal(
    errorLabel(
      new Error(
        "Client has encountered a connection error and is not queryable",
      ),
    ),
    "client_not_queryable",
  );
  assert.equal(
    errorLabel(
      new Error("password authentication failed for user planted_user"),
    ),
    "Error",
  );
  assert.equal(errorLabel(null), "error");
});

// --------------------------------- writer ----------------------------------

test("keys are unique per run and index, amounts are positive integers", () => {
  assert.equal(keyFor("run-a", 7), "run-a:7");
  assert.notEqual(keyFor("run-a", 7), keyFor("run-b", 7));
  for (let i = 0; i < 300; i += 1) {
    assert.ok(Number.isInteger(amountFor(i)) && amountFor(i) > 0);
  }
});

test("the backoff doubles from 50 ms and is capped at 1 s", () => {
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7, 20].map(backoffMs),
    [50, 100, 200, 400, 800, 1000, 1000, 1000],
  );
});

test("one transaction inserts the row and raises the total together", async () => {
  const ledger = fakeLedger();
  const client = await ledger.connect();
  assert.equal(
    await commitKey(client, { runId: "t1", key: "t1:0", amount: 5 }),
    "inserted",
  );
  assert.equal(
    await commitKey(client, { runId: "t1", key: "t1:0", amount: 5 }),
    "already_present",
  );
  assert.equal(ledger.db.rows.size, 1);
  assert.deepEqual(ledger.db.totals, { count: 1, sum: 5 });
});

test("with no fault every key commits on the first try", async () => {
  const ledger = fakeLedger();
  const clock = fakeClock();
  const records = await writeKeys(ledger, clock, 3);
  assert.deepEqual(
    records.map((r) => [r.key, r.outcome, r.failedAttempts]),
    [
      ["t1:0", "inserted", 0],
      ["t1:1", "inserted", 0],
      ["t1:2", "inserted", 0],
    ],
  );
  assert.equal(ledger.db.connects, 1);
  assert.deepEqual(ledger.db.totals, {
    count: 3,
    sum: [0, 1, 2].map(amountFor).reduce((a, b) => a + b),
  });
});

test("COMMIT lands and the connection drops: the retry of the same key finds it, no second row, no second raise", async () => {
  const ledger = fakeLedger([{ at: "commit", applied: true }]);
  const clock = fakeClock();
  const [r] = await writeKeys(ledger, clock, 1);
  assert.equal(r.key, "t1:0");
  assert.equal(r.outcome, "already_present");
  assert.equal(r.unknownCommit, true);
  assert.equal(r.failedAttempts, 1);
  assert.equal(r.firstPhase, "commit");
  assert.equal(ledger.db.rows.size, 1);
  assert.deepEqual(ledger.db.totals, { count: 1, sum: amountFor(0) });
});

test("the connection drops before COMMIT lands: the retry of the same key inserts it once", async () => {
  const ledger = fakeLedger([{ at: "commit", applied: false }]);
  const clock = fakeClock();
  const [r] = await writeKeys(ledger, clock, 1);
  assert.equal(r.outcome, "inserted");
  assert.equal(r.unknownCommit, true);
  assert.equal(ledger.db.rows.size, 1);
  assert.deepEqual(ledger.db.totals, { count: 1, sum: amountFor(0) });
});

test("a failure inside the transaction is retried with the same key and applied once", async () => {
  const ledger = fakeLedger([{ at: "insert" }, { at: "raise" }]);
  const clock = fakeClock();
  const records = await writeKeys(ledger, clock, 2);
  assert.deepEqual(
    records.map((r) => [r.key, r.outcome, r.failedAttempts, r.unknownCommit]),
    [
      ["t1:0", "inserted", 2, false],
      ["t1:1", "inserted", 0, false],
    ],
  );
  assert.equal(ledger.db.rows.size, 2);
  assert.equal(ledger.db.totals.count, 2);
});

test("the reconnect time runs from the first error to the next successful commit, with bounded backoff", async () => {
  const ledger = fakeLedger([
    { at: "insert" },
    { at: "connect" },
    { at: "connect" },
  ]);
  const clock = fakeClock();
  const [r] = await writeKeys(ledger, clock, 1);
  assert.equal(r.failedAttempts, 3);
  assert.deepEqual(clock.sleeps, [50, 100, 200]);
  assert.equal(r.reconnectMs, 350);
  assert.equal(r.committedAt - r.firstErrorAt, 350);
  assert.deepEqual(r.errorLabels, [
    "connection_terminated",
    "ECONNREFUSED",
    "ECONNREFUSED",
  ]);
});

test("a failed client is discarded, never reused", async () => {
  const ledger = fakeLedger([{ at: "insert" }]);
  const clock = fakeClock();
  await writeKeys(ledger, clock, 2);
  assert.equal(ledger.db.connects, 2);
});

test("the writer gives up on a key after the outage limit, and the key is not acknowledged", async () => {
  const failures = Array.from({ length: 1000 }, () => ({ at: "connect" }));
  const ledger = fakeLedger([{ at: "insert" }, ...failures]);
  const clock = fakeClock();
  await assert.rejects(
    writeKeys(ledger, clock, 1, { maxOutageMs: 5_000 }),
    (error) => error.gaveUp === true && error.key === "t1:0",
  );
  assert.equal(ledger.db.rows.size, 0);
});

test("the write loop stops when it gives up on a key: it never skips to the next key", async () => {
  const ledger = fakeLedger();
  const clock = fakeClock();
  const attempted = new Set();
  let broken = false;
  let refusedConnects = 0;
  // The database comes back after 30 refused connects, long after the writer
  // gives up on key 1 (about 10). A loop that went on to key 2 would then
  // write it, and the assertions below would see it rather than hang.
  const connect = async () => {
    if (broken && refusedConnects < 30) {
      refusedConnects += 1;
      throw Object.assign(new Error("x"), { code: "ECONNREFUSED" });
    }
    const client = await ledger.connect();
    const query = client.query.bind(client);
    client.query = async (sql, params) => {
      if (/^INSERT INTO restart_ledger/i.test(sql.trim())) {
        attempted.add(params[1]);
        if (params[1] === "t1:1" && !broken) {
          broken = true;
          throw new Error("Connection terminated unexpectedly");
        }
      }
      return query(sql, params);
    };
    return client;
  };
  const records = [];
  const out = await writeLoop({
    state: { client: null },
    runId: "t1",
    connect,
    sleep: clock.sleep,
    now: clock.now,
    maxOutageMs: 5_000,
    stopRequested: () => (records.length >= 3 ? "test_stop" : null),
    onRecord: (r) => records.push(r.key),
  });
  assert.ok(
    refusedConnects < 30,
    "the writer gave up before the database came back",
  );
  assert.equal(out.stopReason, "gave_up");
  assert.equal(out.gaveUp.index, 1);
  assert.deepEqual(records, ["t1:0"]);
  assert.deepEqual([...attempted], ["t1:0", "t1:1"]);
  assert.deepEqual([...ledger.db.rows.keys()], ["t1:0"]);
});

test("the write loop stops on request or at its deadline, after the key in hand", async () => {
  const clock = fakeClock();
  const records = [];
  const stopped = await writeLoop({
    state: { client: null },
    runId: "t1",
    connect: fakeLedger().connect,
    sleep: clock.sleep,
    now: clock.now,
    maxOutageMs: 5_000,
    stopRequested: () => (records.length >= 3 ? "sigterm" : null),
    onRecord: (r) => records.push(r.key),
  });
  assert.equal(stopped.stopReason, "sigterm");
  assert.deepEqual(records, ["t1:0", "t1:1", "t1:2"]);

  const late = await writeLoop({
    state: { client: null },
    runId: "t2",
    connect: fakeLedger().connect,
    sleep: clock.sleep,
    now: clock.now,
    maxOutageMs: 5_000,
    deadline: clock.now(),
  });
  assert.equal(late.stopReason, "max_minutes");
});

// -------------------------------- restarter --------------------------------

test("50 restarts, gaps drawn from 20 to 60 seconds", () => {
  assert.equal(RESTART_TARGET, 50);
  assert.equal(
    randomGapMs(() => 0),
    20_000,
  );
  assert.equal(
    randomGapMs(() => 0.5),
    40_000,
  );
  assert.ok(randomGapMs(() => 0.999999) <= 60_000);
});

test("ready means active, no pending state, and no unfinished operation", () => {
  const active = { endpoint: { current_state: "active" } };
  const done = {
    operations: [
      { status: "finished" },
      { status: "skipped" },
      { status: "failed" },
    ],
  };
  assert.equal(isReady(active, done), true);
  assert.equal(isReady({ endpoint: { current_state: "idle" } }, done), false);
  assert.equal(isReady({ endpoint: { current_state: "init" } }, done), false);
  assert.equal(
    isReady(
      { endpoint: { current_state: "active", pending_state: "idle" } },
      done,
    ),
    false,
  );
  for (const status of ["scheduling", "running", "cancelling"]) {
    assert.equal(isReady(active, { operations: [{ status }] }), false, status);
  }
  assert.equal(isReady(null, done), false);
});

test("200 is accepted, 423, 429 and 5xx are retried, anything else stops the run", () => {
  assert.equal(classifyStatus(200), "accepted");
  for (const s of [423, 429, 500, 502, 503])
    assert.equal(classifyStatus(s), "retry", String(s));
  for (const s of [400, 401, 403, 404, 409])
    assert.equal(classifyStatus(s), "fatal", String(s));
});

test("the API client sends the documented restart request and refuses the gogocash project", async () => {
  const planted = "PLANTEDkey9q7";
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return {
      status: 200,
      json: async () => ({ endpoint: {}, operations: [] }),
    };
  };
  const api = neonApi({
    key: planted,
    projectId: SPIKE_PROJECT,
    endpointId: SPIKE_ENDPOINT,
    fetch,
  });
  const res = await api.restart();
  assert.equal(res.status, 200);
  assert.equal(
    calls[0].url,
    `https://console.neon.tech/api/v2/projects/${SPIKE_PROJECT}/endpoints/${SPIKE_ENDPOINT}/restart`,
  );
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.authorization, `Bearer ${planted}`);
  assert.equal(calls[0].init.headers.accept, "application/json");
  assert.ok(!JSON.stringify(res).includes(planted));
  assert.throws(
    () =>
      neonApi({
        key: planted,
        projectId: GOGOCASH_PROJECT_ID,
        endpointId: SPIKE_ENDPOINT,
        fetch,
      }),
    /refused/,
  );
  assert.throws(
    () =>
      neonApi({
        key: planted,
        projectId: SPIKE_PROJECT,
        endpointId: "../x",
        fetch,
      }),
    /refused/,
  );
});

function fakeApi({
  states = [],
  restartStatuses = [],
  opStatuses = ["finished"],
} = {}) {
  const calls = { restart: 0, getEndpoint: 0 };
  return {
    calls,
    async getEndpoint() {
      calls.getEndpoint += 1;
      const current_state = states.length ? states.shift() : "active";
      return {
        status: 200,
        body: { endpoint: { current_state, project_id: SPIKE_PROJECT } },
      };
    },
    async listOperations() {
      return { status: 200, body: { operations: [{ status: "finished" }] } };
    },
    async restart() {
      calls.restart += 1;
      const status = restartStatuses.length ? restartStatuses.shift() : 200;
      return status === 200
        ? {
            status,
            body: {
              operations: opStatuses.map((_, i) => ({
                id: `op-${calls.restart}-${i}`,
                status: "running",
              })),
            },
          }
        : { status, body: { code: "LOCKED", message: "planted message" } };
    },
    async getOperation(id) {
      const status = opStatuses[Number(id.split("-").pop())];
      return {
        status: 200,
        body: { operation: { status, total_duration_ms: 1234 } },
      };
    },
  };
}

test("only accepted restarts count toward the target; every response code is recorded", async () => {
  const clock = fakeClock();
  const api = fakeApi({ restartStatuses: [423, 200, 503, 200, 200] });
  const result = await runRestarts({
    api,
    target: 3,
    sleep: clock.sleep,
    now: clock.now,
    rng: () => 0.5,
  });
  assert.equal(result.accepted, 3);
  assert.deepEqual(
    result.attempts.map((a) => a.status),
    [423, 200, 503, 200, 200],
  );
  assert.deepEqual(result.statusCounts, { 200: 3, 423: 1, 503: 1 });
  assert.ok(!JSON.stringify(result).includes("planted message"));
  const accepted = result.attempts.filter((a) => a.accepted);
  for (let i = 1; i < accepted.length; i += 1) {
    assert.ok(
      accepted[i].at - accepted[i - 1].at >= 20_000,
      "at least 20 s between accepted restarts",
    );
  }
});

test("the restarter waits until the compute is active before each restart", async () => {
  const clock = fakeClock();
  const api = fakeApi({ states: ["idle", "init", "active"] });
  const result = await runRestarts({
    api,
    target: 1,
    sleep: clock.sleep,
    now: clock.now,
    rng: () => 0,
  });
  assert.equal(result.accepted, 1);
  assert.equal(api.calls.getEndpoint >= 3, true);
  assert.ok(result.attempts[0].ready_wait_ms >= 2_000);
});

test("the restarter follows the operations a restart started; finished and skipped count as success", async () => {
  const clock = fakeClock();
  const ok = await runRestarts({
    api: fakeApi({ opStatuses: ["finished", "skipped", "finished"] }),
    target: 1,
    sleep: clock.sleep,
    now: clock.now,
    rng: () => 0,
  });
  assert.equal(ok.attempts[0].ops.count, 3);
  assert.equal(ok.attempts[0].ops.all_succeeded, true);
  const bad = await runRestarts({
    api: fakeApi({ opStatuses: ["finished", "failed"] }),
    target: 1,
    sleep: clock.sleep,
    now: clock.now,
    rng: () => 0,
  });
  assert.equal(bad.attempts[0].ops.all_succeeded, false);
});

test("a fatal response stops the run before the target", async () => {
  const clock = fakeClock();
  const api = fakeApi({ restartStatuses: [200, 401] });
  const result = await runRestarts({
    api,
    target: 5,
    sleep: clock.sleep,
    now: clock.now,
    rng: () => 0,
  });
  assert.equal(result.accepted, 1);
  assert.equal(result.stopReason, "fatal_status");
});

// --------------------------------- checker ---------------------------------

test("compareKeys counts missing acknowledged keys, extra rows and repeated acknowledgements", () => {
  assert.deepEqual(
    compareKeys({ acked: ["a", "b", "c"], dbKeys: ["a", "b", "c", "d"] }),
    {
      acked: 3,
      rows: 4,
      missing: 0,
      extra: 1,
      ackedTwice: 0,
    },
  );
  assert.deepEqual(compareKeys({ acked: ["a", "b", "b"], dbKeys: ["a"] }), {
    acked: 3,
    rows: 1,
    missing: 1,
    extra: 0,
    ackedTwice: 1,
  });
});

test("contiguous: the acknowledged keys are 0..n-1 of the run, in order", () => {
  assert.equal(contiguous(["r:0", "r:1", "r:2"], "r"), true);
  assert.equal(contiguous([], "r"), false, "an empty run proves nothing");
  assert.equal(contiguous(["r:0", "r:2"], "r"), false);
  assert.equal(contiguous(["r:1", "r:0"], "r"), false);
  assert.equal(contiguous(["x:0"], "r"), false);
});

test("pausePerRestart takes the longest commit gap that starts near each accepted restart", () => {
  const restarts = [{ at: 100_000 }, { at: 200_000 }];
  const stalls = [
    { startAt: 100_400, gapMs: 3_000 },
    { startAt: 101_000, gapMs: 1_500 },
    { startAt: 150_000, gapMs: 9_000 },
  ];
  assert.deepEqual(pausePerRestart(restarts, stalls), [3_000, 0]);
});

test("the pause window opens 1 s before the restart call and closes 20 s after it", () => {
  const at = 100_000;
  const pause = (startAt) =>
    pausePerRestart([{ at }], [{ startAt, gapMs: 2_000 }])[0];
  assert.equal(
    pause(at - 500),
    2_000,
    "a gap starting 0.5 s before the call counts",
  );
  assert.equal(pause(at - 1_000), 2_000, "1 s before is inside");
  assert.equal(pause(at - 1_001), 0, "more than 1 s before is outside");
  assert.equal(pause(at + 19_999), 2_000);
  assert.equal(pause(at + 20_000), 0, "20 s after is outside");
});

function goodInputs() {
  return {
    target: 50,
    restarter: { accepted: 50, firstAt: 2_000, lastAt: 9_000 },
    writer: { startedAt: 1_000, stoppedAt: 10_000, gaveUp: false },
    keys: { acked: 100, rows: 100, missing: 0, extra: 0, ackedTwice: 0 },
    contiguous: true,
    outages: 50,
    duplicates: 0,
    uniqueConstraint: true,
    totals: { rowCount: 100n, amountSum: 500n, count: 100n, sum: 500n },
    reconnect: { count: 50, p50_ms: 2_000, p95_ms: 5_000, max_ms: 7_000 },
    pause: { count: 50, p50_ms: 2_000, p95_ms: 5_000, max_ms: 7_000 },
  };
}

test("evaluate passes good numbers and fails each pass line on its own", () => {
  const ok = evaluate(goodInputs());
  assert.equal(ok.result, "pass");
  assert.ok(
    ok.lines.every((l) => l.result === "pass"),
    JSON.stringify(ok.lines),
  );

  const cases = [
    ["restarts", (x) => (x.restarter.accepted = 49)],
    ["restarts", (x) => (x.restarter.lastAt = 11_000)],
    ["duplicates", (x) => (x.duplicates = 1)],
    ["duplicates", (x) => (x.uniqueConstraint = false)],
    ["duplicates", (x) => (x.keys.ackedTwice = 1)],
    ["missing", (x) => (x.keys.missing = 1)],
    ["total", (x) => (x.totals.rowCount = 101n)],
    ["total", (x) => (x.totals.amountSum = 499n)],
    ["same_key_retry", (x) => (x.contiguous = false)],
    ["same_key_retry", (x) => (x.writer.gaveUp = true)],
    ["reconnect_p95", (x) => (x.reconnect.p95_ms = PASS_RECONNECT_P95_MS)],
    ["reconnect_p95", (x) => (x.pause.p95_ms = 10_001)],
    [
      "reconnect_p95",
      (x) =>
        (x.reconnect = { count: 0, p50_ms: null, p95_ms: null, max_ms: null }),
    ],
    ["exercised", (x) => (x.keys.acked = 0)],
    ["exercised", (x) => (x.outages = 49)],
  ];
  for (const [line, mutate] of cases) {
    const x = structuredClone(goodInputs());
    mutate(x);
    const out = evaluate(x);
    assert.equal(out.result, "fail", line);
    assert.equal(out.lines.find((l) => l.line === line).result, "fail", line);
  }
});

test("an empty run, or one where restarts caused no outage, does not pass", () => {
  const empty = {
    ...goodInputs(),
    keys: { acked: 0, rows: 0, missing: 0, extra: 0, ackedTwice: 0 },
    contiguous: contiguous([], "r"),
    outages: 0,
    totals: { rowCount: 0n, amountSum: 0n, count: 0n, sum: 0n },
    reconnect: { count: 0, p50_ms: null, p95_ms: null, max_ms: null },
    pause: { count: 50, p50_ms: 0, p95_ms: 0, max_ms: 0 },
  };
  const out = evaluate(empty);
  assert.equal(out.result, "fail");
  assert.equal(out.lines.find((l) => l.line === "exercised").result, "fail");

  const noOutage = { ...goodInputs(), outages: 0, reconnect: empty.reconnect };
  assert.equal(evaluate(noOutage).result, "fail");
  assert.equal(
    evaluate(noOutage).lines.find((l) => l.line === "exercised").result,
    "fail",
  );
});

test("reconnect p95 must be under 10 s: 9,999 ms passes, 10,000 ms fails", () => {
  assert.equal(PASS_RECONNECT_P95_MS, 10_000);
  const x = goodInputs();
  x.reconnect.p95_ms = 9_999;
  assert.equal(
    evaluate(x).lines.find((l) => l.line === "reconnect_p95").result,
    "pass",
  );
});

// ----------------------------------- CLI -----------------------------------

const PLANTED = "PLANTEDpw9q7";
const PLANTED_URL = `postgresql://planted_user:${PLANTED}@127.0.0.1:1/planted_db?sslmode=disable`;

function run(script, env, args = ["--label", "unit"]) {
  return spawnSync(process.execPath, [path.join(here, script), ...args], {
    env: { PATH: process.env.PATH, ...env },
    encoding: "utf8",
    timeout: 30_000,
  });
}

function assertNothingPlanted(out) {
  for (const part of [
    PLANTED,
    "planted_user",
    "planted_db",
    "127.0.0.1",
    "PLANTEDkey",
  ]) {
    assert.ok(!out.includes(part), `printed ${part}`);
  }
}

test("each script names its missing variables and exits 2", () => {
  const w = run("writer.mjs", {});
  assert.equal(w.status, 2);
  assert.match(w.stderr, /NEON_DATABASE_URL/);
  assert.match(w.stderr, /NEON_PROJECT_ID/);
  const r = run("restarter.mjs", {});
  assert.equal(r.status, 2);
  assert.match(r.stderr, /NEON_API_KEY/);
  assert.match(r.stderr, /NEON_ENDPOINT_ID/);
  const c = run("checker.mjs", {});
  assert.equal(c.status, 2);
  assert.match(c.stderr, /NEON_DATABASE_URL/);
});

test("each script refuses the gogocash project id before any connection, printing no secret", () => {
  const env = {
    NEON_PROJECT_ID: GOGOCASH_PROJECT_ID,
    NEON_DATABASE_URL: PLANTED_URL,
    NEON_API_KEY: "PLANTEDkey9q7",
    NEON_ENDPOINT_ID: SPIKE_ENDPOINT,
  };
  for (const script of ["writer.mjs", "restarter.mjs", "checker.mjs"]) {
    const out = run(script, env);
    assert.equal(out.status, 2, script);
    assert.match(out.stderr, /refused/, script);
    assertNothingPlanted(out.stdout + out.stderr);
  }
});

test("a script without --label refuses to run", () => {
  const out = run(
    "writer.mjs",
    { NEON_PROJECT_ID: SPIKE_PROJECT, NEON_DATABASE_URL: PLANTED_URL },
    [],
  );
  assert.equal(out.status, 2);
  assert.match(out.stderr, /--label/);
});

test("the writer and the checker against an unreachable host print no part of the connection string", () => {
  const env = {
    NEON_PROJECT_ID: SPIKE_PROJECT,
    NEON_DATABASE_URL: PLANTED_URL,
    RESTART_TEST_CONNECT_TIMEOUT_MS: "500",
  };
  for (const script of ["writer.mjs", "checker.mjs"]) {
    const out = run(script, env);
    assert.equal(out.status, 1, script);
    assert.match(out.stdout, /"error"/, script);
    assertNothingPlanted(out.stdout + out.stderr);
  }
});
