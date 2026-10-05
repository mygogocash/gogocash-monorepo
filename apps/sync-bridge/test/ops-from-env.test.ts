import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { inspect } from "node:util";

import { OpsConfigError } from "../src/ops/credential-url.ts";
import { opsFromEnv } from "../src/ops/from-env.ts";

// Never a real endpoint: every fetch below is a fake, and the bin tests stop
// before anything could be sent (a refused config, or a missing Mongo URI).
const PAGE_URL = "https://hook-user:Sentinel-Pa55word@sentinel-host.example.invalid/hooks/SENTINEL-TOKEN-9f1c?key=SENTINEL-QUERY";
const DEADMAN_URL = "https://ping-user:Sentinel-Pa55word@sentinel-host.example.invalid/ping/SENTINEL-TOKEN-9f1c";
const SECRET_PARTS = ["hook-user", "ping-user", "Sentinel-Pa55word", "sentinel-host", "SENTINEL-TOKEN-9f1c", "SENTINEL-QUERY"];
// The URLs requests are sent to: each username and password travel as Basic authorization instead.
const PAGE_REQUEST_URL = "https://sentinel-host.example.invalid/hooks/SENTINEL-TOKEN-9f1c?key=SENTINEL-QUERY";
const DEADMAN_REQUEST_URL = "https://sentinel-host.example.invalid/ping/SENTINEL-TOKEN-9f1c";
const basic = (userAndPassword: string) => `Basic ${Buffer.from(userAndPassword, "utf8").toString("base64")}`;
const AT = new Date("2026-10-03T01:02:03.004Z");
const BIN = fileURLToPath(new URL("../bin/sync-bridge.ts", import.meta.url));

function assertValueFree(text: string, label: string): void {
  for (const part of SECRET_PARTS) assert.equal(text.includes(part), false, `${label} leaks a credential part`);
}

type FetchCall = { url: string; init: RequestInit | undefined };
function fakeFetch(): typeof fetch & { calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return new Response(null, { status: 204 });
  }) as typeof fetch & { calls: FetchCall[] };
  fn.calls = calls;
  return fn;
}

function build(env: Record<string, string | undefined>) {
  const fetch = fakeFetch();
  const lines: string[] = [];
  const ops = opsFromEnv(env, { fetch, now: () => AT, report: (line) => lines.push(line) });
  return { fetch, lines, ops };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("neither URL set, or both blank, gives no ops and no keys", () => {
  for (const env of [{}, { SYNC_BRIDGE_PAGE_URL: "", SYNC_BRIDGE_DEADMAN_URL: "  " }]) {
    const { fetch, ops } = build(env);
    assert.deepEqual(ops, {});
    assert.equal("alerts" in ops, false);
    assert.equal("heartbeat" in ops, false);
    assert.equal(fetch.calls.length, 0);
  }
});

test("the page URL alone gives alerts only, posting to that URL", async () => {
  const { fetch, ops } = build({ SYNC_BRIDGE_PAGE_URL: PAGE_URL });
  assert.deepEqual(Object.keys(ops), ["alerts"]);
  assert.equal(fetch.calls.length, 0, "nothing is sent at construction");
  await ops.alerts!.send({ kind: "halt", code: "X", ns: null });
  assert.equal(fetch.calls.length, 1);
  assert.equal(fetch.calls[0]!.url, PAGE_REQUEST_URL);
  assert.equal(new Headers(fetch.calls[0]!.init?.headers).get("authorization"), basic("hook-user:Sentinel-Pa55word"));
  assert.equal(fetch.calls[0]!.init?.redirect, "error");
  assert.deepEqual(JSON.parse(fetch.calls[0]!.init!.body as string), {
    source: "sync-bridge",
    kind: "halt",
    code: "X",
    ns: null,
    at: "2026-10-03T01:02:03.004Z",
  });
});

test("the dead-man URL alone gives a heartbeat only, pinging that URL", async () => {
  const { fetch, ops } = build({ SYNC_BRIDGE_DEADMAN_URL: DEADMAN_URL });
  assert.deepEqual(Object.keys(ops), ["heartbeat"]);
  ops.heartbeat!.beat();
  await settle();
  ops.heartbeat!.stop();
  assert.equal(fetch.calls.length, 1);
  assert.equal(fetch.calls[0]!.url, DEADMAN_REQUEST_URL);
  assert.equal(new Headers(fetch.calls[0]!.init?.headers).get("authorization"), basic("ping-user:Sentinel-Pa55word"));
  assert.equal(fetch.calls[0]!.init?.method, "POST");
  assert.equal(fetch.calls[0]!.init?.redirect, "error");
});

test("both URLs give both ops, each sending only to its own URL, and nothing shows a URL", async () => {
  const { fetch, lines, ops } = build({ SYNC_BRIDGE_PAGE_URL: PAGE_URL, SYNC_BRIDGE_DEADMAN_URL: DEADMAN_URL });
  assert.deepEqual(Object.keys(ops).sort(), ["alerts", "heartbeat"]);
  assertValueFree(`${JSON.stringify(ops)}\n${inspect(ops, { showHidden: true, depth: Infinity })}`, "ops");
  ops.heartbeat!.beat();
  await ops.alerts!.send({ kind: "margin-low", code: "OPLOG_MARGIN", ns: null });
  await settle();
  ops.heartbeat!.stop();
  assert.deepEqual(
    fetch.calls.map((call) => [call.url, new Headers(call.init?.headers).get("authorization")]).sort(),
    [
      [DEADMAN_REQUEST_URL, basic("ping-user:Sentinel-Pa55word")],
      [PAGE_REQUEST_URL, basic("hook-user:Sentinel-Pa55word")],
    ].sort(),
  );
  assert.deepEqual(lines, []);
});

test("only the two ops variables are read from the environment", () => {
  const read = new Set<string | symbol>();
  const env = new Proxy({ SYNC_BRIDGE_PAGE_URL: PAGE_URL, SYNC_BRIDGE_MONGO_URI: "mongodb://never-read" } as Record<string, string | undefined>, {
    get(target, key) {
      read.add(key);
      return Reflect.get(target, key);
    },
  });
  opsFromEnv(env, { fetch: fakeFetch(), now: () => AT, report: () => {} });
  assert.deepEqual([...read].sort(), ["SYNC_BRIDGE_DEADMAN_URL", "SYNC_BRIDGE_PAGE_URL"]);
});

test("a bad URL throws OpsConfigError with the variable's code and never quotes it", () => {
  const cases = [
    [{ SYNC_BRIDGE_PAGE_URL: "http://hook-user:Sentinel-Pa55word@sentinel-host.example.invalid/x" }, "PAGE_URL_NOT_HTTPS"],
    [{ SYNC_BRIDGE_PAGE_URL: "not a url SENTINEL-TOKEN-9f1c" }, "PAGE_URL_INVALID"],
    [{ SYNC_BRIDGE_DEADMAN_URL: "http://sentinel-host.example.invalid/ping/SENTINEL-TOKEN-9f1c" }, "DEADMAN_URL_NOT_HTTPS"],
    [{ SYNC_BRIDGE_PAGE_URL: PAGE_URL, SYNC_BRIDGE_DEADMAN_URL: "::Sentinel-Pa55word" }, "DEADMAN_URL_INVALID"],
  ] as const;
  for (const [env, code] of cases) {
    let thrown: unknown;
    try {
      build(env);
    } catch (error) {
      thrown = error;
    }
    assert.ok(thrown instanceof OpsConfigError, code);
    assert.equal(thrown.code, code);
    assertValueFree(`${thrown.message}\n${thrown.stack ?? ""}\n${inspect(thrown, { showHidden: true })}`, code);
  }
});

function runBin(env: Record<string, string>) {
  return spawnSync(process.execPath, [BIN, "run"], {
    env: { PATH: process.env.PATH ?? "", ...env },
    encoding: "utf8",
    timeout: 30_000,
  });
}

test("bin: a bad ops URL exits 2 with the code on stderr, before any connection", () => {
  const child = runBin({
    SYNC_BRIDGE_PAGE_URL: "http://hook-user:Sentinel-Pa55word@127.0.0.1:9/hooks/SENTINEL-TOKEN-9f1c",
    // Valid-looking targets on loopback: had the bin connected, stderr would say so.
    SYNC_BRIDGE_MONGO_URI: "mongodb://127.0.0.1:9/gogocash?replicaSet=rs0",
    SYNC_BRIDGE_PG_URL: "postgresql://bridge_rw@127.0.0.1:9/gogocash?sslmode=verify-full",
  });
  assert.equal(child.status, 2, child.stderr);
  assert.equal(child.stdout, "");
  assert.match(child.stderr, /^sync-bridge: PAGE_URL_NOT_HTTPS: [^\n]+\n$/);
  assertValueFree(child.stderr, "bin stderr");
});

test("bin: valid ops URLs reach main(), which still refuses a missing Mongo URI with exit 2", () => {
  const child = runBin({
    SYNC_BRIDGE_PAGE_URL: "https://hook-user:Sentinel-Pa55word@127.0.0.1:9/hooks/SENTINEL-TOKEN-9f1c",
    SYNC_BRIDGE_DEADMAN_URL: "https://127.0.0.1:9/ping/SENTINEL-TOKEN-9f1c",
  });
  assert.equal(child.status, 2, child.stderr);
  assert.match(child.stderr, /MONGO_URI_MISSING/);
  assert.doesNotMatch(child.stderr, /URL_(INVALID|NOT_HTTPS)/);
  assertValueFree(`${child.stdout}\n${child.stderr}`, "bin output");
});
