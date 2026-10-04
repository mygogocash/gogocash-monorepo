import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";

import { parseCredentialUrl, type CredentialUrl } from "../src/ops/credential-url.ts";
import { createDeadman } from "../src/ops/deadman.ts";

// Never a real heartbeat: every fetch below is a fake, and the clock is a
// number the test moves by hand.
const SENTINEL_URL = "https://hook-user:Sentinel-Pa55word@sentinel-host.example.invalid/ping/SENTINEL-TOKEN-9f1c?key=SENTINEL-QUERY";
const SECRET_PARTS = ["hook-user", "Sentinel-Pa55word", "sentinel-host", "SENTINEL-TOKEN-9f1c", "SENTINEL-QUERY"];
/** The URL a ping is sent to: the username and password travel as Basic authorization instead. */
const REQUEST_URL = "https://sentinel-host.example.invalid/ping/SENTINEL-TOKEN-9f1c?key=SENTINEL-QUERY";

function assertValueFree(text: string, label: string): void {
  for (const part of SECRET_PARTS) assert.equal(text.includes(part), false, `${label} leaks a credential part`);
}

type FetchCall = { url: string; init: RequestInit | undefined };
function fakeFetch(respond: (call: FetchCall) => Promise<Response> | Response): typeof fetch & { calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(input), init };
    calls.push(call);
    return respond(call);
  }) as typeof fetch & { calls: FetchCall[] };
  fn.calls = calls;
  return fn;
}

/** A ping the test answers by hand; an abort rejects it with the signal's reason, as fetch does. */
function manualFetch() {
  const pending: Array<{ resolve: (response: Response) => void }> = [];
  const fetch = fakeFetch(
    (call) =>
      new Promise<Response>((resolve, reject) => {
        pending.push({ resolve });
        const signal = call.init?.signal;
        if (!signal) return;
        if (signal.aborted) reject(signal.reason);
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
  );
  return { fetch, pending };
}

/** Lets every queued promise callback run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

function url(): CredentialUrl {
  const parsed = parseCredentialUrl(SENTINEL_URL, "deadman");
  assert.ok(parsed !== null);
  return parsed;
}

function setup(fetchFn: typeof fetch, options: { minIntervalMs?: number; timeoutMs?: number } = {}) {
  const clock = { ms: 1_000_000 };
  const lines: string[] = [];
  const heartbeat = createDeadman({
    url: url(),
    fetch: fetchFn,
    now: () => clock.ms,
    report: (line) => {
      lines.push(line);
    },
    ...options,
  });
  return { clock, lines, heartbeat };
}

test("a beat POSTs to the URL with redirect 'error', at most once per 60 s by default", async () => {
  const fetch = fakeFetch(() => new Response(null, { status: 200 }));
  const { clock, lines, heartbeat } = setup(fetch);
  assert.equal(heartbeat.beat(), undefined);
  await settle();
  assert.equal(fetch.calls.length, 1);
  assert.equal(fetch.calls[0]!.url, REQUEST_URL);
  assert.equal(fetch.calls[0]!.init?.method, "POST");
  assert.equal(fetch.calls[0]!.init?.redirect, "error");
  assert.equal(
    new Headers(fetch.calls[0]!.init?.headers).get("authorization"),
    `Basic ${Buffer.from("hook-user:Sentinel-Pa55word", "utf8").toString("base64")}`,
  );

  clock.ms += 1;
  heartbeat.beat();
  clock.ms += 59_998;
  heartbeat.beat();
  await settle();
  assert.equal(fetch.calls.length, 1, "no second ping inside 60 s");

  clock.ms += 1; // exactly 60 s after the first ping
  heartbeat.beat();
  await settle();
  assert.equal(fetch.calls.length, 2);

  clock.ms += 30_000;
  heartbeat.beat();
  await settle();
  assert.equal(fetch.calls.length, 2);
  clock.ms += 30_000;
  heartbeat.beat();
  await settle();
  assert.equal(fetch.calls.length, 3);
  for (const call of fetch.calls) assert.equal(call.init?.redirect, "error");
  assert.deepEqual(lines, []);
});

test("minIntervalMs sets the rate limit", async () => {
  const fetch = fakeFetch(() => new Response(null, { status: 200 }));
  const { clock, heartbeat } = setup(fetch, { minIntervalMs: 5_000 });
  heartbeat.beat();
  await settle();
  clock.ms += 4_999;
  heartbeat.beat();
  await settle();
  assert.equal(fetch.calls.length, 1);
  clock.ms += 1;
  heartbeat.beat();
  await settle();
  assert.equal(fetch.calls.length, 2);
});

test("pings never overlap: a beat while one is in flight sends nothing, whatever the clock says", async () => {
  const { fetch, pending } = manualFetch();
  const { clock, lines, heartbeat } = setup(fetch);
  heartbeat.beat();
  await settle();
  assert.equal(fetch.calls.length, 1);

  clock.ms += 10 * 60_000;
  heartbeat.beat();
  heartbeat.beat();
  await settle();
  assert.equal(fetch.calls.length, 1, "the first ping is still in flight");

  pending[0]!.resolve(new Response(null, { status: 200 }));
  await settle();
  heartbeat.beat();
  await settle();
  assert.equal(fetch.calls.length, 2, "the next beat after the answer pings");
  assert.deepEqual(lines, []);
});

test("a failed ping is reported, never thrown, and still counts toward the rate limit", async () => {
  const fetch = fakeFetch(() => new Response(null, { status: 503 }));
  const { clock, lines, heartbeat } = setup(fetch);
  heartbeat.beat();
  await settle();
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /dead-man/);
  assert.match(lines[0]!, /status-503/);

  clock.ms += 1_000;
  heartbeat.beat();
  await settle();
  assert.equal(fetch.calls.length, 1, "a failure does not retry inside the interval");

  const rejecting = setup(fakeFetch(() => Promise.reject(new TypeError(`fetch failed ${SENTINEL_URL}`))));
  rejecting.heartbeat.beat();
  await settle();
  assert.equal(rejecting.lines.length, 1);
  assert.match(rejecting.lines[0]!, /TypeError/);

  const redirect = setup(fakeFetch(() => new Response(null, { status: 302, headers: { location: "https://elsewhere.example.invalid/" } })));
  redirect.heartbeat.beat();
  await settle();
  assert.match(redirect.lines[0]!, /status-302/);

  assertValueFree([...lines, ...rejecting.lines, ...redirect.lines].join("\n"), "reports");
});

test("a ping that never answers times out, is reported, and frees the next beat", async () => {
  const { fetch } = manualFetch();
  const { clock, lines, heartbeat } = setup(fetch, { timeoutMs: 20 });
  heartbeat.beat();
  // Polled rather than slept for a fixed time, so a loaded machine cannot flake it.
  const deadline = performance.now() + 5_000;
  while (lines.length === 0 && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /timeout/);
  clock.ms += 60_000;
  heartbeat.beat();
  await settle();
  assert.equal(fetch.calls.length, 2);
});

test("stop() aborts the in-flight ping and silences every later beat", async () => {
  const { fetch } = manualFetch();
  const { clock, lines, heartbeat } = setup(fetch);
  heartbeat.beat();
  await settle();
  const signal = fetch.calls[0]!.init?.signal;
  assert.ok(signal instanceof AbortSignal);
  assert.equal(signal.aborted, false);

  assert.equal(heartbeat.stop(), undefined);
  assert.equal(signal.aborted, true, "the in-flight ping is aborted");
  await settle();

  for (let i = 0; i < 3; i += 1) {
    clock.ms += 120_000;
    heartbeat.beat();
    await settle();
  }
  assert.equal(fetch.calls.length, 1, "no ping after stop()");
  heartbeat.stop(); // a second stop is harmless
  assert.deepEqual(lines, [], "an abort by stop() is not a failure");
});

test("stop() before any beat means no ping ever", async () => {
  const fetch = fakeFetch(() => new Response(null, { status: 200 }));
  const { heartbeat } = setup(fetch);
  heartbeat.stop();
  heartbeat.beat();
  await settle();
  assert.equal(fetch.calls.length, 0);
});

test("beat() never throws: a throwing fetch, clock or report is contained", async () => {
  const syncThrow = ((() => {
    throw new RangeError(SENTINEL_URL);
  }) as unknown) as typeof fetch;
  const a = setup(syncThrow);
  assert.doesNotThrow(() => a.heartbeat.beat());
  await settle();
  assert.equal(a.lines.length, 1);
  assertValueFree(a.lines.join("\n"), "report");

  const lines: string[] = [];
  const badClock = createDeadman({
    url: url(),
    fetch: fakeFetch(() => new Response(null, { status: 200 })),
    now: () => {
      throw new Error(SENTINEL_URL);
    },
    report: (line) => {
      lines.push(line);
    },
  });
  assert.doesNotThrow(() => badClock.beat());
  assertValueFree(lines.join("\n"), "report");

  const nanFetch = fakeFetch(() => new Response(null, { status: 200 }));
  const nanClock = createDeadman({ url: url(), fetch: nanFetch, now: () => Number.NaN, report: () => {} });
  nanClock.beat();
  nanClock.beat();
  await settle();
  assert.ok(nanFetch.calls.length <= 1, "a broken clock never floods the heartbeat");

  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    const throwingReport = createDeadman({
      url: url(),
      fetch: fakeFetch(() => new Response(null, { status: 500 })),
      now: () => 0,
      report: () => {
        throw new Error("report broke");
      },
    });
    assert.doesNotThrow(() => throwingReport.beat());
    await settle();
    await settle();
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
  assert.deepEqual(unhandled, []);
});

test("the heartbeat never shows the URL when inspected or serialised", () => {
  const { heartbeat } = setup(fakeFetch(() => new Response(null, { status: 200 })));
  assertValueFree(`${JSON.stringify(heartbeat)}\n${inspect(heartbeat, { showHidden: true, depth: Infinity })}`, "heartbeat");
});
