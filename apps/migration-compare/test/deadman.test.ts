import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";

import type { Verdict, VerdictKind } from "../src/canary/verdict.ts";
import type { CompareReport } from "../src/compare/run-compare.ts";
import { pingDeadman, shouldPing } from "../src/deadman.ts";
import type { NightOutcome } from "../src/night.ts";

// Never a real heartbeat: every fetch below is a fake.
const URL_SENTINEL = "https://hc.example.invalid/ping/SENTINEL-TOKEN-9f1c";

const verdict = (kind: VerdictKind): NightOutcome => ({
  kind: "verdict",
  verdict: { kind, reasons: [], planned: 0, found: 0, missed: 0, unplanned: 0, unresolved: 0 } satisfies Verdict,
  report: {} as CompareReport,
  expectedSeq: "1",
  targetUs: "2",
});

test("shouldPing is true only for a recorded COUNTING or FAIL verdict", () => {
  assert.equal(shouldPing(verdict("COUNTING")), true);
  assert.equal(shouldPing(verdict("FAIL")), true);
  assert.equal(shouldPing(verdict("VOID")), false);
  assert.equal(shouldPing({ kind: "wait", reason: "BRIDGE_BEHIND", retryAfterMs: null }), false);
  assert.equal(shouldPing({ kind: "wait", reason: "TOO_RECENT", retryAfterMs: 5 }), false);
  assert.equal(shouldPing({ kind: "refuse", reason: "SEQ_MISMATCH" }), false);
});

type FetchCall = { url: string; init: RequestInit | undefined };
function fakeFetch(respond: (call: FetchCall) => Promise<Response>): typeof fetch & { calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(input), init };
    calls.push(call);
    return respond(call);
  }) as typeof fetch & { calls: FetchCall[] };
  fn.calls = calls;
  return fn;
}

/** Runs `fn` with console output captured, and returns it with the result. */
async function captured<T>(fn: () => Promise<T>): Promise<{ result: T; output: string }> {
  const lines: string[] = [];
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  const capture = (...args: unknown[]) => {
    lines.push(args.map((a) => inspect(a)).join(" "));
  };
  Object.assign(console, { log: capture, error: capture, warn: capture, info: capture });
  try {
    return { result: await fn(), output: lines.join("\n") };
  } finally {
    Object.assign(console, saved);
  }
}

test("a 2xx answer is PASS, sent as a GET that follows no redirect", async () => {
  const fetch = fakeFetch(async () => new Response("OK", { status: 200 }));
  const { result, output } = await captured(() => pingDeadman(URL_SENTINEL, { fetch }));
  assert.equal(result, "PASS");
  assert.equal(fetch.calls.length, 1);
  assert.equal(fetch.calls[0]!.url, URL_SENTINEL);
  assert.equal(fetch.calls[0]!.init?.method, "GET");
  assert.equal(fetch.calls[0]!.init?.redirect, "error");
  assert.ok(fetch.calls[0]!.init?.signal instanceof AbortSignal);
  assert.equal(output, "");
});

test("a 500, a redirect, a thrown fetch or a timeout is FAIL, and never throws", async () => {
  for (const status of [500, 404, 302]) {
    const fetch = fakeFetch(async () => new Response(null, { status }));
    assert.equal(await pingDeadman(URL_SENTINEL, { fetch }), "FAIL", String(status));
  }
  const throwing = fakeFetch(async () => {
    throw new TypeError(`fetch failed for ${URL_SENTINEL}`);
  });
  assert.equal(await pingDeadman(URL_SENTINEL, { fetch: throwing }), "FAIL");

  // A heartbeat that never answers: the timeout aborts the request.
  const hanging = fakeFetch(
    (call) =>
      new Promise<Response>((_resolve, reject) => {
        call.init?.signal?.addEventListener("abort", () => reject(call.init!.signal!.reason));
      }),
  );
  const started = Date.now();
  assert.equal(await pingDeadman(URL_SENTINEL, { fetch: hanging, timeoutMs: 30 }), "FAIL");
  assert.ok(Date.now() - started < 5_000);
});

test("only an https URL is pinged; anything else is FAIL without a request", async () => {
  for (const url of ["http://hc.example.invalid/ping/x", "ftp://hc.example.invalid/x", "not a url", ""]) {
    const fetch = fakeFetch(async () => new Response(null, { status: 200 }));
    assert.equal(await pingDeadman(url, { fetch }), "FAIL", JSON.stringify(url.length));
    assert.equal(fetch.calls.length, 0);
  }
});

test("the URL never reaches a return value, the console or an error", async () => {
  const outcomes = [
    fakeFetch(async () => new Response(null, { status: 200 })),
    fakeFetch(async () => new Response(URL_SENTINEL, { status: 500 })),
    fakeFetch(async () => {
      throw new Error(`connect ECONNREFUSED ${URL_SENTINEL}`);
    }),
  ];
  for (const fetch of outcomes) {
    const { result, output } = await captured(() => pingDeadman(URL_SENTINEL, { fetch }));
    assert.ok(result === "PASS" || result === "FAIL");
    assert.ok(!output.includes("SENTINEL"), "the console holds the URL");
    assert.ok(!String(result).includes("SENTINEL"));
  }
});
