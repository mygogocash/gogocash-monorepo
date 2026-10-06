import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";

import { parseCredentialUrl, type CredentialUrl } from "../src/ops/credential-url.ts";
import { createWebhookAlertSink } from "../src/ops/pager.ts";
import type { Alert, AlertKind } from "../src/ops/types.ts";

// Never a real webhook: every fetch below is a fake.
const SENTINEL_URL = "https://hook-user:Sentinel-Pa55word@sentinel-host.example.invalid/hooks/SENTINEL-TOKEN-9f1c?key=SENTINEL-QUERY";
const SECRET_PARTS = ["hook-user", "Sentinel-Pa55word", "sentinel-host", "SENTINEL-TOKEN-9f1c", "SENTINEL-QUERY"];
/** The URL a page is sent to: the username and password travel as Basic authorization instead. */
const REQUEST_URL = "https://sentinel-host.example.invalid/hooks/SENTINEL-TOKEN-9f1c?key=SENTINEL-QUERY";
const AT = new Date("2026-10-03T01:02:03.004Z");
const KINDS: readonly AlertKind[] = [
  "halt",
  "reseed-required",
  "route-c-stale",
  "image-rebuilt",
  "halt-cleared",
  "margin-low",
  "lag-high",
  "images-missing",
  "collection-created",
  "index-drift",
  "reverse.stray-write",
  "reverse.lost-write",
];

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

function hangUntilAborted(call: FetchCall): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const signal = call.init?.signal;
    if (!signal) return;
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

function url(): CredentialUrl {
  const parsed = parseCredentialUrl(SENTINEL_URL, "page");
  assert.ok(parsed !== null);
  return parsed;
}

function setup(respond: (call: FetchCall) => Promise<Response> | Response = () => new Response(null, { status: 204 }), timeoutMs?: number) {
  const fetch = fakeFetch(respond);
  const lines: string[] = [];
  const sink = createWebhookAlertSink({
    url: url(),
    fetch,
    now: () => AT,
    report: (line) => {
      lines.push(line);
    },
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  return { fetch, lines, sink };
}

function body(call: FetchCall): Record<string, unknown> {
  assert.equal(typeof call.init?.body, "string");
  return JSON.parse(call.init!.body as string) as Record<string, unknown>;
}

test("an alert is POSTed as JSON with exactly source, kind, code, ns and at", async () => {
  const { fetch, lines, sink } = setup();
  assert.equal(await sink.send({ kind: "halt", code: "DuplicateKey", ns: "gogocash.users" }), undefined);
  assert.equal(fetch.calls.length, 1);
  const call = fetch.calls[0]!;
  assert.equal(call.url, REQUEST_URL);
  assert.equal(call.init?.method, "POST");
  assert.equal(call.init?.redirect, "error");
  assert.equal(new Headers(call.init?.headers).get("content-type"), "application/json");
  assert.equal(new Headers(call.init?.headers).get("authorization"), `Basic ${Buffer.from("hook-user:Sentinel-Pa55word", "utf8").toString("base64")}`);
  const sent = body(call);
  assert.deepEqual(Object.keys(sent), ["source", "kind", "code", "ns", "at"]);
  assert.deepEqual(sent, { source: "sync-bridge", kind: "halt", code: "DuplicateKey", ns: "gogocash.users", at: "2026-10-03T01:02:03.004Z" });
  assert.deepEqual(lines, []);
});

test("every alert kind is sent, and a null ns stays null", async () => {
  const { fetch, sink } = setup();
  for (const kind of KINDS) await sink.send({ kind, code: "SOME_CODE", ns: null });
  assert.deepEqual(
    fetch.calls.map((call) => body(call).kind),
    KINDS,
  );
  for (const call of fetch.calls) assert.equal(body(call).ns, null);
});

test("a code outside the code shape is sent as 'unprintable-code', and a bad ns becomes null", async () => {
  const { fetch, sink } = setup();
  const badCodes = ["E11000 duplicate key { email: \"a@b.c\" }", "", "-leading-dash", "x".repeat(65), SENTINEL_URL];
  for (const code of badCodes) await sink.send({ kind: "halt", code, ns: "gogocash.users" });
  assert.deepEqual(
    fetch.calls.map((call) => body(call).code),
    badCodes.map(() => "unprintable-code"),
  );

  const badNs = ["users", "gogocash.", ".users", "gogo cash.users", `gogocash.${"u".repeat(201)}`, "a@b.c"];
  for (const ns of badNs) await sink.send({ kind: "halt", code: "OK_CODE", ns });
  const nsSent = fetch.calls.slice(badCodes.length).map((call) => body(call).ns);
  assert.deepEqual(nsSent, badNs.map(() => null));

  // A code of exactly 64 printable characters is kept.
  await sink.send({ kind: "halt", code: `A${"b".repeat(63)}`, ns: "gogocash.users.v2" });
  const last = body(fetch.calls.at(-1)!);
  assert.equal(last.code, `A${"b".repeat(63)}`);
  assert.equal(last.ns, "gogocash.users.v2");
});

test("an unknown kind is dropped and reported, without quoting it", async () => {
  const { fetch, lines, sink } = setup();
  const alert = { kind: `halt ${SENTINEL_URL}`, code: "X", ns: null } as unknown as Alert;
  assert.equal(await sink.send(alert), undefined);
  assert.equal(fetch.calls.length, 0);
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /unknown alert kind/);
  assertValueFree(lines.join("\n"), "report");
});

test("a non-2xx answer, a rejection and a timeout are reported, never thrown", async () => {
  const failing = setup(() => new Response(null, { status: 500 }));
  await failing.sink.send({ kind: "halt", code: "X", ns: null });
  const redirected = setup(() => new Response(null, { status: 302, headers: { location: "https://elsewhere.example.invalid/" } }));
  await redirected.sink.send({ kind: "reseed-required", code: "ChangeStreamHistoryLost", ns: null });
  const rejecting = setup(() => Promise.reject(new TypeError(`fetch failed ${SENTINEL_URL}`)));
  await rejecting.sink.send({ kind: "margin-low", code: "OPLOG_MARGIN", ns: null });
  const hanging = setup(hangUntilAborted, 25);
  const started = performance.now();
  await hanging.sink.send({ kind: "route-c-stale", code: "HALTED", ns: null });
  assert.ok(performance.now() - started < 5_000, "the send waits at most about timeoutMs");

  assert.equal(redirected.fetch.calls.length, 1, "a redirect is never followed");
  const reported = [failing, redirected, rejecting, hanging].map((s) => s.lines);
  for (const lines of reported) assert.equal(lines.length, 1);
  assert.match(reported[0]![0]!, /halt/);
  assert.match(reported[0]![0]!, /status-500/);
  assert.match(reported[1]![0]!, /status-302/);
  assert.match(reported[2]![0]!, /TypeError/);
  assert.match(reported[3]![0]!, /timeout/);
  assertValueFree(reported.flat().join("\n"), "reports");
});

test("a clock or report that throws never makes send reject", async () => {
  const fetch = fakeFetch(() => new Response(null, { status: 500 }));
  const lines: string[] = [];
  const badClock = createWebhookAlertSink({
    url: url(),
    fetch,
    now: () => {
      throw new Error(SENTINEL_URL);
    },
    report: (line) => {
      lines.push(line);
    },
  });
  assert.equal(await badClock.send({ kind: "halt", code: "X", ns: null }), undefined);
  assert.equal(lines.length, 1);
  assertValueFree(lines.join("\n"), "report");

  const invalidDate = createWebhookAlertSink({ url: url(), fetch, now: () => new Date(Number.NaN), report: () => {} });
  assert.equal(await invalidDate.send({ kind: "halt", code: "X", ns: null }), undefined);

  const throwingReport = createWebhookAlertSink({
    url: url(),
    fetch,
    now: () => AT,
    report: () => {
      throw new Error("report broke");
    },
  });
  assert.equal(await throwingReport.send({ kind: "halt", code: "X", ns: null }), undefined);
  assert.equal(await throwingReport.send({ kind: "nope" } as unknown as Alert), undefined);
});

test("the sink never shows the URL when inspected or serialised", () => {
  const { sink } = setup();
  assertValueFree(`${JSON.stringify(sink)}\n${inspect(sink, { showHidden: true, depth: Infinity })}`, "sink");
});
