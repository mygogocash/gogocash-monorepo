/**
 * Tests for container/server.mjs (#6354): the heartbeat, the probe endpoint and
 * the stop signal, against a local TCP listener. No Cloudflare runtime, no
 * database, no credential.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { createApp } from "../container/server.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverFile = path.join(here, "..", "container", "server.mjs");

let tcp;
let tcpPort;
let app;
let base;

before(async () => {
  tcp = net.createServer((socket) => socket.destroy());
  await new Promise((resolve) => tcp.listen(0, "127.0.0.1", resolve));
  tcpPort = tcp.address().port;
  app = createApp({
    env: { CLOUDFLARE_LOCATION: "sin01", CLOUDFLARE_REGION: "APAC", CLOUDFLARE_COUNTRY_A2: "SG" },
    probeOptions: { attempts: 6, warmup: 1, gapMs: 1, timeoutMs: 500 },
  });
  await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${app.address().port}`;
});

after(async () => {
  await new Promise((resolve) => app.close(resolve));
  await new Promise((resolve) => tcp.close(resolve));
});

test("the heartbeat names this process and where it runs, and stays the same between calls", async () => {
  const first = await (await fetch(`${base}/heartbeat`)).json();
  const second = await (await fetch(`${base}/heartbeat`)).json();
  assert.equal(first.started_at, second.started_at);
  assert.equal(first.boot_id, second.boot_id);
  assert.match(first.boot_id, /^[0-9a-f]{16}$/);
  assert.ok(!Number.isNaN(Date.parse(first.started_at)));
  assert.equal(first.location, "sin01");
  assert.equal(first.region, "APAC");
  assert.equal(first.country, "SG");
  assert.equal(typeof first.uptime_s, "number");
  assert.equal(typeof first.memory.total_bytes, "number");
  assert.equal(typeof first.memory.rss_bytes, "number");
});

test("a second app is a second boot", async () => {
  const other = createApp({ env: {} });
  await new Promise((resolve) => other.listen(0, "127.0.0.1", resolve));
  try {
    const mine = await (await fetch(`${base}/heartbeat`)).json();
    const theirs = await (
      await fetch(`http://127.0.0.1:${other.address().port}/heartbeat`)
    ).json();
    assert.notEqual(mine.boot_id, theirs.boot_id);
    assert.equal(theirs.location, null);
  } finally {
    await new Promise((resolve) => other.close(resolve));
  }
});

test("the probe runs the #6339 probe and returns labels, never host names", async () => {
  const res = await fetch(`${base}/probe`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      targets: [
        { label: "pooled", target: `127.0.0.1:${tcpPort}` },
        { label: "direct", target: `127.0.0.1:${tcpPort}` },
      ],
    }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.location, "sin01");
  assert.equal(body.results.length, 2);
  for (const result of body.results) {
    assert.deepEqual(Object.keys(result).sort(), [
      "failures",
      "family",
      "label",
      "max_ms",
      "p50_ms",
      "p95_ms",
      "port",
      "samples",
    ]);
    assert.equal(result.samples, 5);
  }
  const text = JSON.stringify(body);
  assert.ok(!text.includes("127.0.0.1"), "a host name was returned");
});

test("a target with a credential is refused with 400, and not repeated", async () => {
  const planted = "PLANTEDpw9q7";
  const res = await fetch(`${base}/probe`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      targets: [{ label: "pooled", target: `postgresql://u:${planted}@h.example:5432/db` }],
    }),
  });
  assert.equal(res.status, 400);
  assert.ok(!(await res.text()).includes(planted));
});

test("a malformed probe request is refused", async () => {
  for (const body of ["not json", JSON.stringify({}), JSON.stringify({ targets: [] }),
    JSON.stringify({ targets: [{ label: "x".repeat(40), target: "a.example:5432" }] }),
    JSON.stringify({ targets: Array.from({ length: 5 }, () => ({ label: "a", target: "a.example:1" })) })]) {
    const res = await fetch(`${base}/probe`, { method: "POST", body });
    assert.equal(res.status, 400, body);
  }
});

test("a body over the limit is refused", async () => {
  const res = await fetch(`${base}/probe`, { method: "POST", body: "x".repeat(20_000) });
  assert.equal(res.status, 413);
});

test("unknown paths and methods are refused", async () => {
  assert.equal((await fetch(`${base}/`)).status, 404);
  assert.equal((await fetch(`${base}/heartbeat`, { method: "POST" })).status, 405);
  assert.equal((await fetch(`${base}/probe`)).status, 405);
});

test("run as a process, it logs a stop signal and exits cleanly", async () => {
  const child = spawn(process.execPath, [serverFile], {
    env: { PATH: process.env.PATH, PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (chunk) => {
    out += chunk;
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no listening line: ${out}`)), 5000);
    child.stdout.on("data", () => {
      if (out.includes('"listening"')) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  child.kill("SIGTERM");
  const code = await new Promise((resolve) => child.on("exit", resolve));
  assert.equal(code, 0);
  assert.match(out, /"event":"sigterm"/);
});
