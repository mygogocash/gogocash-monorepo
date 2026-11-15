/**
 * Tests for src/worker.js (#6354) with the Cloudflare runtime replaced by
 * test/fakes.mjs: overlapping probes, request deadlines, the end time, and the
 * rate limit on the public results.
 */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, test } from "node:test";

import { deferred, fakeContainer, fakeState, heartbeat, probeAnswer, tick } from "./fakes.mjs";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers") {
      return { url: new URL("./fakes.mjs", import.meta.url).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const { ProbeContainer, default: worker } = await import("../src/worker.js");

const DEFAULT_TIMEOUTS = { ...ProbeContainer.TIMEOUTS };
afterEach(() => {
  ProbeContainer.TIMEOUTS = { ...DEFAULT_TIMEOUTS };
});

const MINUTE = 60_000;
const hostsAndEnd = (endOffsetMs = 3 * 24 * 60 * MINUTE) => ({
  PROBE_POOLED_HOST: "pooled.example",
  PROBE_DIRECT_HOST: "direct.example",
  END_AT: new Date(Date.now() + endOffsetMs).toISOString(),
});

async function makeObject(handler, { running = false, bindings = hostsAndEnd() } = {}) {
  const container = fakeContainer(handler, { running });
  const state = fakeState(container);
  const object = new ProbeContainer(state, bindings);
  await state.ready();
  return { object, container };
}

const probeCalls = (container) => container.requests.filter((r) => r.path === "/probe").length;

test("a beat starts the container, stores the heartbeat and runs one boot probe", async () => {
  const { object, container } = await makeObject((path) =>
    path === "/heartbeat" ? heartbeat() : probeAnswer(),
  );
  const result = await object.beat(Date.now());
  assert.equal(result.ok, 1);
  assert.deepEqual(container.starts, [{ enableInternet: true }]);
  assert.equal(object.beatRows().length, 1);
  const runs = object.probeRuns();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].reason, "boot");
  assert.equal(runs[0].error, null);
});

test("a probe that is still running is not started again, and leaves no failed row", async () => {
  const held = deferred();
  let busy = false;
  const { object, container } = await makeObject(async (path) => {
    if (path === "/heartbeat") return heartbeat();
    if (busy) return Response.json({ error: "a probe is already running" }, { status: 409 });
    busy = true;
    await held.promise;
    busy = false;
    return probeAnswer();
  });
  const t0 = Date.now();
  const first = object.beat(t0);
  for (let i = 0; i < 20 && probeCalls(container) === 0; i += 1) await tick();
  assert.equal(probeCalls(container), 1, "the boot probe did not start");

  await object.beat(t0 + MINUTE);
  const scheduled = await object.probe(t0 + MINUTE, "schedule");
  assert.equal(scheduled.skipped, "busy");
  assert.equal(probeCalls(container), 1, "a second probe was sent while the first ran");
  assert.equal(object.probeRuns().length, 0);

  held.resolve();
  await first;
  const runs = object.probeRuns();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].error, null);
});

test("a 409 from the container is a skip, not a failed run", async () => {
  const { object } = await makeObject(
    (path) =>
      path === "/heartbeat"
        ? heartbeat()
        : Response.json({ error: "a probe is already running" }, { status: 409 }),
    { running: true },
  );
  const result = await object.probe(Date.now(), "schedule");
  assert.equal(result.skipped, "busy");
  assert.equal(object.probeRuns().length, 0);
});

test("a request that hangs is cut at the deadline, and the signal reaches the fetch", { timeout: 5000 }, async () => {
  ProbeContainer.TIMEOUTS = { readyMs: 200, probeMs: 200, retryGapMs: 10 };
  const signals = [];
  const { object } = await makeObject((path, init) => {
    signals.push(init.signal);
    return new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal.reason), { once: true });
    });
  });
  const started = Date.now();
  const result = await object.beat(Date.now());
  assert.ok(Date.now() - started < 2000, "the beat waited past its deadline");
  assert.equal(result.ok, 0);
  assert.match(result.error, /Timeout|Abort/);
  assert.ok(signals.length > 0 && signals.every((s) => s instanceof AbortSignal));
});

test("a request that ignores its signal is still cut at the deadline", { timeout: 5000 }, async () => {
  ProbeContainer.TIMEOUTS = { readyMs: 200, probeMs: 200, retryGapMs: 10 };
  const { object } = await makeObject(() => new Promise(() => {}));
  const started = Date.now();
  const result = await object.beat(Date.now());
  assert.ok(Date.now() - started < 2000, "the beat waited past its deadline");
  assert.equal(result.ok, 0);
});

test("after END_AT a beat stops the container, starts nothing and stores nothing", async () => {
  const { object, container } = await makeObject(() => heartbeat(), {
    running: true,
    bindings: hostsAndEnd(-MINUTE),
  });
  const result = await object.beat(Date.now());
  assert.equal(result.ended, true);
  assert.equal(container.running, false);
  assert.equal(container.destroyed.length, 1);
  assert.deepEqual(container.starts, []);
  assert.equal(container.requests.length, 0);
  assert.equal(object.beatRows().length, 0);
  const probe = await object.probe(Date.now(), "schedule");
  assert.equal(probe.skipped, "ended");
  assert.equal(object.probeRuns().length, 0);
});

test("with END_AT missing, too far ahead or not a time, nothing starts and the beat says why", async () => {
  const far = hostsAndEnd(8 * 24 * 60 * MINUTE);
  const { END_AT: _drop, ...missing } = hostsAndEnd();
  for (const [bindings, why] of [
    [missing, /missing: END_AT/],
    [far, /more than 7 days ahead/],
    [{ ...hostsAndEnd(), END_AT: "next friday" }, /END_AT must be an ISO time/],
  ]) {
    const { object, container } = await makeObject(() => heartbeat(), { bindings });
    const result = await object.beat(Date.now());
    assert.equal(result.ok, 0);
    assert.match(result.error, why);
    assert.deepEqual(container.starts, []);
    assert.equal(object.beatRows()[0].ok, 0);
  }
});

test("the public results are rate limited before the Durable Object is called", async () => {
  const { object } = await makeObject(() => heartbeat());
  let calls = 0;
  const keys = [];
  let allow = true;
  const bindings = {
    PROBE_CONTAINER: {
      getByName: () => {
        calls += 1;
        return object;
      },
    },
    RESULTS_LIMITER: {
      limit: async ({ key }) => {
        keys.push(key);
        return { success: allow };
      },
    },
  };
  const ok = await worker.fetch(new Request("https://x.example/results"), bindings);
  assert.equal(ok.status, 200);
  allow = false;
  const before = calls;
  const limited = await worker.fetch(new Request("https://x.example/results/beats"), bindings);
  assert.equal(limited.status, 429);
  assert.equal(calls, before, "the Durable Object was called for a limited request");
  assert.deepEqual(keys, ["results", "results"]);
  const missing = await worker.fetch(new Request("https://x.example/nope"), bindings);
  assert.equal(missing.status, 404);
  assert.equal(keys.length, 2, "a 404 used the allowance");
});
