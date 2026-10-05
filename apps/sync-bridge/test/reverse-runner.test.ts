// The reverse runner (#3016 V3; ADR-0002 "Rejections and the HALTED state")
// against fakes: a scripted consumer, a recording halt port, alert sink and
// heartbeat, and a clock that only the fake sleep moves. No database.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Alert, AlertSink, Heartbeat } from "../src/ops/types.ts";
import { ReverseSpecError, type BatchCounts } from "../src/reverse/consumer.ts";
import { ReverseError } from "../src/reverse/project.ts";
import { createReverseRunner, type ReverseRunnerOptions, type ReverseStep } from "../src/reverse/runner.ts";
import type { ReverseHalt } from "../src/reverse/state.ts";

const NS = "gogocash.accounts";
const PLANTED = "synthetic-value@example.invalid";

const counts = (rows: number): BatchCounts => ({
  rows,
  documents: rows,
  updated: rows,
  replaced: 0,
  upserted: 0,
  deleted: 0,
  deletedAbsent: 0,
});

type Outcome = BatchCounts | Error | (() => BatchCounts | Error);

interface Rig {
  readonly log: string[];
  readonly marks: ReverseHalt[];
  readonly pages: Alert[];
  readonly reports: string[];
  readonly sleeps: number[];
  /** consumeBatch calls so far. */
  calls(): number;
  now(): number;
  readonly options: ReverseRunnerOptions;
}

/**
 * A runner over fakes. `script` answers consumeBatch in order, then repeats
 * its last entry. Each call takes `callMs` on the clock; sleeps move it too.
 */
function rig(
  script: readonly Outcome[],
  overrides: {
    readonly random?: () => number;
    readonly callMs?: number;
    readonly mark?: (halt: ReverseHalt) => Promise<boolean>;
    readonly send?: (alert: Alert) => Promise<void>;
    readonly idleMs?: number;
    readonly retry?: ReverseRunnerOptions["retry"];
  } = {},
): Rig {
  const log: string[] = [];
  const marks: ReverseHalt[] = [];
  const pages: Alert[] = [];
  const reports: string[] = [];
  const sleeps: number[] = [];
  let clock = 0;
  let calls = 0;
  const callMs = overrides.callMs ?? 0;
  const alerts: AlertSink = {
    async send(alert) {
      log.push("page");
      pages.push(alert);
      await overrides.send?.(alert);
    },
  };
  const heartbeat: Heartbeat = {
    beat: () => log.push("beat"),
    stop: () => log.push("stop"),
  };
  const options: ReverseRunnerOptions = {
    consumer: {
      async consumeBatch() {
        const entry = script[Math.min(calls, script.length - 1)]!;
        calls += 1;
        clock += callMs;
        log.push("batch");
        const outcome = typeof entry === "function" ? entry() : entry;
        if (outcome instanceof Error) throw outcome;
        return outcome;
      },
    },
    state: {
      async markHalted(halt) {
        log.push("mark");
        marks.push(halt);
        return overrides.mark === undefined ? true : overrides.mark(halt);
      },
    },
    alerts,
    heartbeat,
    report: (line) => reports.push(line),
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    now: () => clock,
    random: overrides.random ?? (() => 1),
    idleMs: overrides.idleMs ?? 1_000,
    retry: overrides.retry,
  };
  return { log, marks, pages, reports, sleeps, calls: () => calls, now: () => clock, options };
}

// A transient class whose write was never sent, so no in-flight floor applies.
const transient = () => new ReverseError("mongo-write-failed", NS, "MongoServerSelectionError");
const busy = () => new ReverseError("consumer-busy");
const rejection = (detail: number | string | null = 11000) => new ReverseError("mongo-write-failed", NS, detail);

async function stepUntil(runner: { step(): Promise<ReverseStep> }, done: (step: ReverseStep) => boolean, max = 100): Promise<ReverseStep[]> {
  const steps: ReverseStep[] = [];
  for (let i = 0; i < max; i += 1) {
    const step = await runner.step();
    steps.push(step);
    if (done(step)) return steps;
  }
  assert.fail(`no matching step within ${max}`);
}

const halted = (step: ReverseStep) => step.kind === "halted" || step.kind === "halted-elsewhere";

test("transient failures back off with full jitter under min(10 s, 500 ms * 2^n); the 60 s budget ends in one mark and one page", async () => {
  const r = rig([transient()]);
  const steps = await stepUntil(createReverseRunner(r.options), halted);

  // random() = 1: the delay is the bound itself.
  assert.deepEqual(r.sleeps, [500, 1_000, 2_000, 4_000, 8_000, 10_000, 10_000, 10_000, 10_000, 10_000]);
  assert.deepEqual(
    steps.slice(0, -1).map((step) => step.kind),
    Array(10).fill("retry"),
  );
  const last = steps.at(-1)!;
  assert.ok(last.kind === "halted");
  assert.equal(last.haltKind, "transient");
  assert.equal(r.calls(), 11);
  assert.deepEqual(r.marks, [{ code: "mongo-write-failed", kind: "transient", ns: NS, detail: "MongoServerSelectionError" }]);
  assert.deepEqual(r.pages, [{ kind: "halt", code: "reverse.mongo-write-failed.MongoServerSelectionError", ns: NS }]);
});

test("every delay stays inside [0, bound]: random() = 0 and 0.5", async () => {
  const zero = rig([transient()], { random: () => 0, callMs: 5_000 });
  await stepUntil(createReverseRunner(zero.options), halted);
  assert.ok(zero.sleeps.every((ms) => ms === 0), "random 0 waits 0");
  assert.equal(zero.marks.length, 1);

  const half = rig([transient()], { random: () => 0.5 });
  await stepUntil(createReverseRunner(half.options), halted);
  assert.deepEqual(half.sleeps.slice(0, 6), [250, 500, 1_000, 2_000, 4_000, 5_000]);
  assert.equal(half.pages.length, 1);
});

test("a successful batch resets the transient budget; an empty batch sleeps idleMs", async () => {
  const r = rig([transient(), transient(), counts(2), transient(), counts(0)], { idleMs: 750 });
  const runner = createReverseRunner(r.options);
  const kinds: string[] = [];
  for (let i = 0; i < 5; i += 1) kinds.push((await runner.step()).kind);

  assert.deepEqual(kinds, ["retry", "retry", "batch", "retry", "idle"]);
  // The fourth step is the first failure of a new streak: 500 again, not 2_000.
  assert.deepEqual(r.sleeps, [500, 1_000, 500, 750]);
  assert.deepEqual(r.marks, []);
  assert.deepEqual(r.pages, []);
});

test("a rejection stops the heartbeat, then marks, then pages exactly once", async () => {
  const r = rig([rejection()]);
  const runner = createReverseRunner(r.options);
  const step = await runner.step();

  assert.ok(step.kind === "halted");
  assert.equal(step.haltKind, "rejection");
  assert.equal(step.marked, true);
  assert.deepEqual(r.log, ["batch", "stop", "mark", "page"]);
  assert.deepEqual(r.marks, [{ code: "mongo-write-failed", kind: "rejection", ns: NS, detail: 11000 }]);
  assert.deepEqual(r.pages, [{ kind: "halt", code: "reverse.mongo-write-failed.11000", ns: NS }]);
  assert.deepEqual(r.sleeps, [], "a halt never waits");

  // A stopped runner never calls the consumer again, and never pages again.
  assert.equal((await runner.step()).kind, "halted");
  assert.equal(r.calls(), 1);
  assert.equal(r.pages.length, 1);
});

test("refusals and unexpected failures halt at once with their kind", async () => {
  for (const [error, kind, page] of [
    [new ReverseError("group-not-pg-owned", NS, "core"), "refusal", "reverse.group-not-pg-owned.core"],
    [new ReverseError("sql-failed", null, "42501"), "unexpected", "reverse.sql-failed.42501"],
    [new ReverseError("consumer-failed", null, "TypeError"), "unexpected", "reverse.consumer-failed.TypeError"],
  ] as const) {
    const r = rig([error]);
    const step = await createReverseRunner(r.options).step();
    assert.ok(step.kind === "halted", error.code);
    assert.equal(step.haltKind, kind);
    assert.equal(r.pages[0]!.code, page);
    assert.equal(r.calls(), 1, "no retry");
  }
});

test("busy never marks or pages, reports once per change of state, and leaves the transient budget alone", async () => {
  const r = rig([transient(), busy(), busy(), busy(), transient(), counts(1)], { idleMs: 2_000 });
  const runner = createReverseRunner(r.options);
  const kinds: string[] = [];
  for (let i = 0; i < 6; i += 1) kinds.push((await runner.step()).kind);

  assert.deepEqual(kinds, ["retry", "busy", "busy", "busy", "retry", "batch"]);
  // Busy sleeps idleMs; the second transient is attempt 2 (1_000), not a new streak.
  assert.deepEqual(r.sleeps, [500, 2_000, 2_000, 2_000, 1_000]);
  assert.deepEqual(r.marks, []);
  assert.deepEqual(r.pages, []);
  const busyLines = r.reports.filter((line) => /busy|lock again/.test(line));
  assert.equal(busyLines.length, 2, `one line in, one line out: ${JSON.stringify(r.reports)}`);
});

test("standing by while busy for longer than the budget never halts", async () => {
  const r = rig([busy()], { idleMs: 30_000 });
  const runner = createReverseRunner(r.options);
  for (let i = 0; i < 20; i += 1) assert.equal((await runner.step()).kind, "busy");
  assert.ok(r.now() >= 600_000);
  assert.deepEqual(r.marks, []);
  assert.deepEqual(r.pages, []);
  assert.equal(r.reports.length, 1);
});

test("busy time pauses the transient budget without resetting it: transient, busy past the budget, transient is a retry", async () => {
  const r = rig([transient(), ...Array<Outcome>(10).fill(busy()), transient(), counts(1)], { idleMs: 10_000 });
  const runner = createReverseRunner(r.options);
  const kinds: string[] = [];
  for (let i = 0; i < 13; i += 1) kinds.push((await runner.step()).kind);

  // 100 s busy between two failures 500 ms of backoff apart.
  assert.deepEqual(kinds, ["retry", ...Array(10).fill("busy"), "retry", "batch"]);
  // Not reset: the second failure is attempt 2 of the same streak.
  assert.deepEqual(r.sleeps, [500, ...Array(10).fill(10_000), 1_000]);
  assert.deepEqual(r.marks, []);
  assert.deepEqual(r.pages, []);
});

test("transient failures spread across busy periods still halt once their own time passes the budget", async () => {
  // Each failure is followed by 90 s standing by (another consumer took the lock).
  const script: Outcome[] = [];
  for (let i = 0; i < 12; i += 1) script.push(transient(), busy(), busy(), busy());
  const r = rig(script, { idleMs: 30_000 });
  const steps = await stepUntil(createReverseRunner(r.options), halted, 200);

  const retries = steps.filter((step) => step.kind === "retry");
  // The same ten retries as without the busy periods: 500 ms to 10 s, 55.5 s of backoff in all.
  assert.deepEqual(
    retries.map((step) => (step.kind === "retry" ? step.delayMs : -1)),
    [500, 1_000, 2_000, 4_000, 8_000, 10_000, 10_000, 10_000, 10_000, 10_000],
  );
  const last = steps.at(-1)!;
  assert.ok(last.kind === "halted");
  assert.equal(last.haltKind, "transient");
  assert.ok(r.now() > 10 * 90_000, "the busy time passed too");
  assert.equal(r.marks.length, 1);
  assert.equal(r.pages.length, 1);
});

test("busy report lines are rate-limited: one standing-by line per minute and its end, then a count of the periods not reported", async () => {
  // A standby that flips every second: 31 busy periods, one every 2 s.
  const script: Outcome[] = [];
  for (let i = 0; i < 31; i += 1) script.push(busy(), counts(0));
  const r = rig(script, { idleMs: 1_000 });
  const runner = createReverseRunner(r.options);
  for (let i = 0; i < 61; i += 1) await runner.step();

  const lines = r.reports.filter((line) => /busy/.test(line));
  assert.equal(lines.length, 3, JSON.stringify(r.reports));
  assert.match(lines[0]!, /standing by$/);
  assert.match(lines[1]!, /no longer busy/);
  // The 31st period starts at 60 s: a minute after the first line, with the 29 between counted.
  assert.match(lines[2]!, /standing by; 29 more busy periods since the last report/);
});

test("a mark that throws is reported value-free, and the runner still pages and stops", async () => {
  const r = rig([rejection(121)], {
    mark: async () => {
      throw new Error(`could not reach ${PLANTED}`);
    },
  });
  const step = await createReverseRunner(r.options).step();

  assert.ok(step.kind === "halted");
  assert.equal(step.marked, null);
  assert.deepEqual(r.log, ["batch", "stop", "mark", "page"]);
  assert.equal(r.pages.length, 1);
  assert.ok(r.reports.some((line) => /marking HALTED failed \(Error\)/.test(line)), JSON.stringify(r.reports));
  assert.doesNotMatch(r.reports.join("\n"), /example\.invalid/);
});

test("a mark that finds the row already HALTED keeps the first cause and still pages", async () => {
  const r = rig([rejection()], { mark: async () => false });
  const step = await createReverseRunner(r.options).step();
  assert.ok(step.kind === "halted");
  assert.equal(step.marked, false);
  assert.equal(r.pages.length, 1);
  assert.ok(r.reports.some((line) => /already HALTED/.test(line)), JSON.stringify(r.reports));
});

test("an alert sink that throws is caught and reported; the runner still stops", async () => {
  const r = rig([rejection()], {
    send: async () => {
      throw new Error(`webhook ${PLANTED} refused`);
    },
  });
  const step = await createReverseRunner(r.options).step();
  assert.equal(step.kind, "halted");
  assert.ok(r.reports.some((line) => /page not delivered \(Error\)/.test(line)), JSON.stringify(r.reports));
  assert.doesNotMatch(r.reports.join("\n"), /example\.invalid/);
});

test("halted elsewhere: no mark and no page, the heartbeat stops, and the runner stays stopped", async () => {
  const r = rig([new ReverseError("consumer-halted", null, "mongo-write-failed")]);
  const runner = createReverseRunner(r.options);
  assert.equal((await runner.step()).kind, "halted-elsewhere");
  assert.equal((await runner.step()).kind, "halted-elsewhere");

  assert.equal(r.calls(), 1);
  assert.deepEqual(r.marks, []);
  assert.deepEqual(r.pages, []);
  assert.deepEqual(r.log, ["batch", "stop"]);
  assert.ok(r.reports.some((line) => /HALTED \(mongo-write-failed\)/.test(line)), JSON.stringify(r.reports));
});

test("run(signal) loops until aborted, checking between steps; an aborted signal runs nothing", async () => {
  const controller = new AbortController();
  let batches = 0;
  const r = rig([
    () => {
      batches += 1;
      if (batches === 3) controller.abort();
      return counts(1);
    },
  ]);
  const result = await createReverseRunner(r.options).run(controller.signal);
  assert.equal(result.kind, "aborted");
  assert.equal(r.calls(), 3);

  const idle = rig([counts(1)]);
  const aborted = new AbortController();
  aborted.abort();
  assert.equal((await createReverseRunner(idle.options).run(aborted.signal)).kind, "aborted");
  assert.equal(idle.calls(), 0);
});

test("run(signal) returns the halt step once the runner stops", async () => {
  const r = rig([counts(1), counts(0), rejection(10334)]);
  const result = await createReverseRunner(r.options).run(new AbortController().signal);
  assert.ok(result.kind === "halted");
  assert.equal(result.page, "reverse.mongo-write-failed.10334");
  assert.equal(r.calls(), 3);
});

test("the page code is reverse.<code>[.<detail>] inside the code shape, else reverse.<code>; a bad ns pages null", async () => {
  const cases: [ReverseError, string, string | null][] = [
    [rejection(11000), "reverse.mongo-write-failed.11000", NS],
    [rejection(null), "reverse.mongo-write-failed", NS],
    [rejection("unacknowledged"), "reverse.mongo-write-failed.unacknowledged", NS],
    // 8 + 18 + 1 + 39 = 66 characters: over 64, so the detail is dropped.
    [rejection(`Mongo${"X".repeat(29)}Error`), "reverse.mongo-write-failed", NS],
    [new ReverseError("consumer-failed", null, "not a name"), "reverse.consumer-failed", null],
    [new ReverseError("key-invalid", "not a namespace", null), "reverse.key-invalid", null],
  ];
  for (const [error, code, ns] of cases) {
    const r = rig([error]);
    await createReverseRunner(r.options).step();
    assert.deepEqual(r.pages, [{ kind: "halt", code, ns }], String(error.detail));
    assert.match(r.pages[0]!.code, /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
  }
  // Exactly 64 characters still carries the detail.
  const detail = `Mongo${"Y".repeat(27)}Error`;
  const fits = `reverse.mongo-write-failed.${detail}`;
  assert.equal(fits.length, 64);
  const r = rig([rejection(detail)]);
  await createReverseRunner(r.options).step();
  assert.equal(r.pages[0]!.code, fits);
});

test("a value planted in a driver message never reaches a page, a mark or a report line", async () => {
  const raw = Object.assign(new Error(`E11000 duplicate key error dup key: { email: "${PLANTED}" }`), {
    code: 11000,
    keyValue: { email: PLANTED },
  });
  const r = rig([raw], {
    mark: async () => {
      throw Object.assign(new Error(`mark failed near ${PLANTED}`), { name: PLANTED });
    },
    send: async () => {
      throw new Error(`send failed near ${PLANTED}`);
    },
  });
  const step = await createReverseRunner(r.options).step();

  // Anything that is not a ReverseError is consumer-failed with its class name.
  assert.ok(step.kind === "halted");
  assert.equal(step.code, "consumer-failed");
  assert.deepEqual(r.pages, [{ kind: "halt", code: "reverse.consumer-failed.Error", ns: null }]);
  const everything = JSON.stringify({ pages: r.pages, marks: r.marks, reports: r.reports, step });
  assert.doesNotMatch(everything, /example\.invalid|dup key|E11000/);
});

test("after a failure that may leave its write in flight, the delay is at least retry.inFlightMs (default 1 s)", async () => {
  for (const detail of ["MongoOperationTimeoutError", "MongoNetworkTimeoutError", "MongoNetworkError"]) {
    const r = rig([new ReverseError("mongo-write-failed", NS, detail), counts(1)], { random: () => 0 });
    const runner = createReverseRunner(r.options);
    assert.deepEqual((await runner.step()).kind, "retry");
    assert.equal((await runner.step()).kind, "batch");
    // random() = 0 would retry at once; the floor holds it 1 s.
    assert.deepEqual(r.sleeps, [1_000], detail);
  }

  const timedOut = new ReverseError("mongo-write-failed", NS, "MongoOperationTimeoutError");
  const floor = rig([timedOut, timedOut, counts(1)], { random: () => 0, retry: { inFlightMs: 5_000 } });
  const floored = createReverseRunner(floor.options);
  for (let i = 0; i < 3; i += 1) await floored.step();
  assert.deepEqual(floor.sleeps, [5_000, 5_000]);

  // The jitter wins when it is longer than the floor.
  const above = rig([timedOut, timedOut, counts(1)], { retry: { inFlightMs: 700 } });
  const jittered = createReverseRunner(above.options);
  for (let i = 0; i < 3; i += 1) await jittered.step();
  assert.deepEqual(above.sleeps, [700, 1_000]);

  // No floor for a write that was never sent or that the server aborted.
  for (const detail of ["MongoServerSelectionError", 50, 189] as const) {
    const r = rig([new ReverseError("mongo-write-failed", NS, detail), counts(1)], { random: () => 0 });
    await createReverseRunner(r.options).step();
    assert.deepEqual(r.sleeps, [0], String(detail));
  }
});

test("a transient failure's report lines carry the code and the delay only", async () => {
  const r = rig([new ReverseError("sql-failed", null, null), counts(1)]);
  const runner = createReverseRunner(r.options);
  assert.equal((await runner.step()).kind, "retry");
  assert.equal((await runner.step()).kind, "batch");
  assert.equal(r.reports.length, 1);
  assert.match(r.reports[0]!, /reverse\.sql-failed/);
  assert.match(r.reports[0]!, /500 ms/);
});

test("the runner refuses bad retry settings", () => {
  const base = rig([counts(0)]).options;
  for (const retry of [
    { baseMs: 0 },
    { capMs: -1 },
    { budgetMs: 1.5 },
    { baseMs: 20_000, capMs: 10_000 },
    { inFlightMs: -1 },
    { inFlightMs: 1.5 },
    { inFlightMs: 3_600_001 },
  ]) {
    assert.throws(() => createReverseRunner({ ...base, retry }), RangeError, JSON.stringify(retry));
  }
});

test("the runner refuses an idleMs under 50 ms, which would spin the batch lock's NOWAIT while busy, as a ReverseSpecError", () => {
  const base = rig([counts(0)]).options;
  for (const idleMs of [0, 1, 49, -1, 1.5, 49.9, 3_600_001, Number.NaN]) {
    assert.throws(
      () => createReverseRunner({ ...base, idleMs }),
      (error: unknown) => error instanceof ReverseSpecError && error.code === "idle-ms" && error.message === `idle-ms ${String(idleMs)}`,
      String(idleMs),
    );
  }
  for (const idleMs of [50, 1_000, 3_600_000]) assert.doesNotThrow(() => createReverseRunner({ ...base, idleMs }), String(idleMs));
});
