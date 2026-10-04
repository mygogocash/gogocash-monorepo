import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";

import { OpsConfigError, parseCredentialUrl, postToCredentialUrl, type CredentialUrl } from "../src/ops/credential-url.ts";

// Never a real endpoint: every fetch below is a fake. The URL carries
// userinfo, a token in the path and one in the query, and none of them may
// reach an error, a result or an inspection.
const SENTINEL_URL = "https://hook-user:Sentinel-Pa55word@sentinel-host.example.invalid/hooks/SENTINEL-TOKEN-9f1c?key=SENTINEL-QUERY";
const SECRET_PARTS = ["hook-user", "Sentinel-Pa55word", "sentinel-host", "SENTINEL-TOKEN-9f1c", "SENTINEL-QUERY"];
/** The URL a request is sent to: the username and password travel as Basic authorization instead. */
const REQUEST_URL = "https://sentinel-host.example.invalid/hooks/SENTINEL-TOKEN-9f1c?key=SENTINEL-QUERY";
const SENTINEL_AUTHORIZATION = `Basic ${Buffer.from("hook-user:Sentinel-Pa55word", "utf8").toString("base64")}`;

function assertValueFree(text: string, label: string): void {
  for (const part of SECRET_PARTS) assert.equal(text.includes(part), false, `${label} leaks a credential part`);
}

function everyView(value: unknown): string {
  return [
    JSON.stringify(value) ?? "",
    inspect(value),
    inspect(value, { depth: Infinity }),
    inspect(value, { showHidden: true, depth: Infinity }),
    String(value),
  ].join("\n");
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

/** A request that never answers, and rejects with the signal's reason when aborted, as fetch does. */
function hangUntilAborted(call: FetchCall): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const signal = call.init?.signal;
    if (!signal) return;
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

function target(): CredentialUrl {
  const url = parseCredentialUrl(SENTINEL_URL, "page");
  assert.ok(url !== null);
  return url;
}

test("an unset or blank URL is null for both variables", () => {
  for (const which of ["page", "deadman"] as const) {
    assert.equal(parseCredentialUrl(undefined, which), null);
    assert.equal(parseCredentialUrl("", which), null);
    assert.equal(parseCredentialUrl("   \t", which), null);
  }
});

test("an unparseable URL is *_INVALID, and the error never quotes it", () => {
  const raw = "not a url Sentinel-Pa55word SENTINEL-TOKEN-9f1c";
  for (const [which, code] of [
    ["page", "PAGE_URL_INVALID"],
    ["deadman", "DEADMAN_URL_INVALID"],
  ] as const) {
    let thrown: unknown;
    try {
      parseCredentialUrl(raw, which);
    } catch (error) {
      thrown = error;
    }
    assert.ok(thrown instanceof OpsConfigError, `${which} throws OpsConfigError`);
    assert.equal(thrown.code, code);
    assert.equal(thrown.name, "OpsConfigError");
    assert.equal(thrown.cause, undefined, "no cause: the URL parser's error carries the input");
    assertValueFree(`${thrown.message}\n${thrown.stack ?? ""}\n${everyView(thrown)}`, `${which} invalid error`);
  }
});

test("a protocol other than https is *_NOT_HTTPS, and the error never quotes it", () => {
  const cases = [
    ["page", "http://hook-user:Sentinel-Pa55word@sentinel-host.example.invalid/SENTINEL-TOKEN-9f1c", "PAGE_URL_NOT_HTTPS"],
    ["deadman", "http://sentinel-host.example.invalid/ping/SENTINEL-TOKEN-9f1c", "DEADMAN_URL_NOT_HTTPS"],
    ["page", "ftp://sentinel-host.example.invalid/SENTINEL-TOKEN-9f1c", "PAGE_URL_NOT_HTTPS"],
    ["deadman", "data:text/plain,SENTINEL-TOKEN-9f1c", "DEADMAN_URL_NOT_HTTPS"],
  ] as const;
  for (const [which, raw, code] of cases) {
    let thrown: unknown;
    try {
      parseCredentialUrl(raw, which);
    } catch (error) {
      thrown = error;
    }
    assert.ok(thrown instanceof OpsConfigError, `${raw.slice(0, 5)} throws OpsConfigError`);
    assert.equal(thrown.code, code);
    assertValueFree(`${thrown.message}\n${thrown.stack ?? ""}\n${everyView(thrown)}`, `${code} error`);
  }
});

test("an https URL is held non-enumerable: JSON.stringify and inspect never show it", () => {
  const url = parseCredentialUrl(`  ${SENTINEL_URL}  `, "deadman");
  assert.ok(url !== null);
  assert.equal(url.href, SENTINEL_URL);
  assert.equal(url.which, "deadman");
  assert.equal(Object.keys(url).includes("href"), false);
  assert.equal(Object.getOwnPropertyDescriptor(url, "href")?.enumerable, false);
  assert.ok(Object.isFrozen(url));
  assertValueFree(everyView(url), "credential url");
  assertValueFree(everyView({ nested: { url } }), "nested credential url");
});

test("a POST is sent once to the URL with redirect 'error', a signal, and the body and type given", async () => {
  const fetch = fakeFetch(() => new Response("ok", { status: 200 }));
  const result = await postToCredentialUrl(target(), { body: '{"a":1}', contentType: "application/json" }, { fetch, timeoutMs: 1_000 });
  assert.deepEqual(result, { ok: true });
  assert.equal(fetch.calls.length, 1);
  const { url, init } = fetch.calls[0]!;
  assert.equal(url, REQUEST_URL);
  assert.equal(init?.method, "POST");
  assert.equal(init?.redirect, "error");
  assert.ok(init?.signal instanceof AbortSignal);
  assert.equal(init?.body, '{"a":1}');
  assert.equal(new Headers(init?.headers).get("content-type"), "application/json");
  assert.equal(new Headers(init?.headers).get("authorization"), SENTINEL_AUTHORIZATION);
});

test("a POST without a body sends no body and no content type, still with redirect 'error'", async () => {
  const fetch = fakeFetch(() => new Response(null, { status: 204 }));
  assert.deepEqual(await postToCredentialUrl(target(), {}, { fetch, timeoutMs: 1_000 }), { ok: true });
  const init = fetch.calls[0]!.init;
  assert.equal(init?.method, "POST");
  assert.equal(init?.redirect, "error");
  assert.equal(init?.body, undefined);
  assert.equal(new Headers(init?.headers).has("content-type"), false);
});

test("a non-2xx answer, a redirect included, is status-<nnn> and is never followed", async () => {
  for (const status of [302, 307, 404, 429, 500, 503]) {
    const fetch = fakeFetch(() => new Response(null, { status, headers: status < 400 ? { location: "https://elsewhere.example.invalid/" } : {} }));
    const result = await postToCredentialUrl(target(), {}, { fetch, timeoutMs: 1_000 });
    assert.deepEqual(result, { ok: false, code: `status-${status}` });
    assert.equal(fetch.calls.length, 1, `${status} is sent once and not followed`);
    assert.equal(fetch.calls[0]!.init?.redirect, "error");
  }
});

test("a rejection is reported by the error name only, never thrown, never quoting the message", async () => {
  const typeError = fakeFetch(() => {
    throw new TypeError(`fetch failed for ${SENTINEL_URL}`);
  });
  const result = await postToCredentialUrl(target(), {}, { fetch: typeError, timeoutMs: 1_000 });
  assert.deepEqual(result, { ok: false, code: "TypeError" });
  assertValueFree(everyView(result), "rejection result");

  const nonError = fakeFetch(() => Promise.reject(`refused ${SENTINEL_URL}`));
  assert.deepEqual(await postToCredentialUrl(target(), {}, { fetch: nonError, timeoutMs: 1_000 }), { ok: false, code: "unexpected-error" });

  const oddName = fakeFetch(() => {
    const error = new Error("x");
    error.name = `Odd ${SENTINEL_URL}`;
    throw error;
  });
  const odd = await postToCredentialUrl(target(), {}, { fetch: oddName, timeoutMs: 1_000 });
  assert.deepEqual(odd, { ok: false, code: "unexpected-error" });

  // A fetch that throws before returning a promise is caught too.
  const syncThrow = ((() => {
    throw new RangeError(SENTINEL_URL);
  }) as unknown) as typeof fetch;
  assert.deepEqual(await postToCredentialUrl(target(), {}, { fetch: syncThrow, timeoutMs: 1_000 }), { ok: false, code: "RangeError" });
});

test("a request that never answers is 'timeout' after timeoutMs", async () => {
  const fetch = fakeFetch(hangUntilAborted);
  const started = performance.now();
  const result = await postToCredentialUrl(target(), {}, { fetch, timeoutMs: 25 });
  assert.deepEqual(result, { ok: false, code: "timeout" });
  assert.ok(performance.now() - started < 5_000);
  assert.equal(fetch.calls[0]!.init?.signal?.aborted, true);
});

test("the wait is bounded even when fetch ignores its signal", async () => {
  const fetch = fakeFetch(() => new Promise<Response>(() => {}));
  // A guard that fails the test instead of hanging the run when the wait is unbounded.
  let guard: NodeJS.Timeout | undefined;
  const unbounded = new Promise<"unbounded">((resolve) => {
    guard = setTimeout(() => resolve("unbounded"), 5_000);
  });
  try {
    const result = await Promise.race([postToCredentialUrl(target(), {}, { fetch, timeoutMs: 25 }), unbounded]);
    assert.deepEqual(result, { ok: false, code: "timeout" });
  } finally {
    clearTimeout(guard);
  }
});

test("the caller's signal aborts the request, combined with the timeout", async () => {
  const fetch = fakeFetch(hangUntilAborted);
  const controller = new AbortController();
  const pending = postToCredentialUrl(target(), {}, { fetch, timeoutMs: 60_000, signal: controller.signal });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fetch.calls.length, 1);
  assert.notEqual(fetch.calls[0]!.init?.signal, controller.signal, "the signal is combined with the timeout");
  controller.abort();
  assert.deepEqual(await pending, { ok: false, code: "AbortError" });
  assert.equal(fetch.calls[0]!.init?.signal?.aborted, true);
});

/**
 * A fake that, like the global fetch, builds a Request first. The global
 * fetch refuses a URL with a username or password before any request, so
 * this fake throws the same TypeError for one. Nothing is sent.
 */
function requestBuildingFetch(): typeof fetch & { requests: Request[] } {
  const requests: Request[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return new Response(null, { status: 204 });
  }) as typeof fetch & { requests: Request[] };
  fn.requests = requests;
  return fn;
}

const basic = (userAndPassword: string) => `Basic ${Buffer.from(userAndPassword, "utf8").toString("base64")}`;

test("a username and password are sent as Basic authorization, never in the request URL, so a real fetch accepts them", async () => {
  const fetch = requestBuildingFetch();
  assert.deepEqual(await postToCredentialUrl(target(), { body: "{}", contentType: "application/json" }, { fetch, timeoutMs: 1_000 }), { ok: true });
  assert.equal(fetch.requests.length, 1);
  const request = fetch.requests[0]!;
  assert.equal(request.url, REQUEST_URL);
  assert.equal(request.headers.get("authorization"), SENTINEL_AUTHORIZATION);
  assert.equal(request.headers.get("content-type"), "application/json");
  assert.equal(request.redirect, "error");
});

test("percent-encoded credentials are decoded for Basic authorization, and a URL without them sends no authorization", async () => {
  const encoded = parseCredentialUrl("https://us%40er:p%3Ass@sentinel-host.example.invalid/hooks/x", "page");
  assert.ok(encoded !== null);
  const passwordOnly = parseCredentialUrl("https://:SENTINEL-TOKEN-9f1c@sentinel-host.example.invalid/ping", "deadman");
  assert.ok(passwordOnly !== null);
  const plain = parseCredentialUrl("https://sentinel-host.example.invalid/ping/SENTINEL-TOKEN-9f1c", "deadman");
  assert.ok(plain !== null);

  const fetch = requestBuildingFetch();
  for (const url of [encoded, passwordOnly, plain]) assert.deepEqual(await postToCredentialUrl(url, {}, { fetch, timeoutMs: 1_000 }), { ok: true });
  assert.deepEqual(
    fetch.requests.map((request) => [request.url, request.headers.get("authorization")]),
    [
      ["https://sentinel-host.example.invalid/hooks/x", basic("us@er:p:ss")],
      ["https://sentinel-host.example.invalid/ping", basic(":SENTINEL-TOKEN-9f1c")],
      ["https://sentinel-host.example.invalid/ping/SENTINEL-TOKEN-9f1c", null],
    ],
  );
});

test("a username or password with malformed percent-encoding is *_INVALID, and the error never quotes it", () => {
  for (const [which, raw, code] of [
    ["page", "https://hook-user:Sentinel-Pa55word%zz@sentinel-host.example.invalid/SENTINEL-TOKEN-9f1c", "PAGE_URL_INVALID"],
    ["deadman", "https://hook-user%E0%A4%A@sentinel-host.example.invalid/SENTINEL-TOKEN-9f1c", "DEADMAN_URL_INVALID"],
  ] as const) {
    let thrown: unknown;
    try {
      parseCredentialUrl(raw, which);
    } catch (error) {
      thrown = error;
    }
    assert.ok(thrown instanceof OpsConfigError, `${which} throws OpsConfigError`);
    assert.equal(thrown.code, code);
    assert.equal(thrown.cause, undefined);
    assertValueFree(`${thrown.message}\n${thrown.stack ?? ""}\n${everyView(thrown)}`, `${code} error`);
  }
});

test("a target that is not https is refused without a request", async () => {
  const fetch = fakeFetch(() => new Response(null, { status: 200 }));
  const forged = { which: "page", href: "http://sentinel-host.example.invalid/SENTINEL-TOKEN-9f1c" } as const;
  const result = await postToCredentialUrl(forged, {}, { fetch, timeoutMs: 1_000 });
  assert.deepEqual(result, { ok: false, code: "not-https" });
  assert.equal(fetch.calls.length, 0);
});

test("a target whose password is not valid percent-encoding is refused without a request", async () => {
  const fetch = fakeFetch(() => new Response(null, { status: 200 }));
  const forged = { which: "page", href: "https://hook-user:Sentinel-Pa55word%zz@sentinel-host.example.invalid/" } as const;
  const result = await postToCredentialUrl(forged, {}, { fetch, timeoutMs: 1_000 });
  assert.deepEqual(result, { ok: false, code: "invalid-credentials" });
  assert.equal(fetch.calls.length, 0);
});
