/**
 * Tests for timing.mjs (#6340). No database: the statistics, the endpoint
 * names, the verdict, and that no part of a connection string is ever printed.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  percentile,
  summarize,
  verdict,
  ENDPOINTS,
  COUNTS,
  PASS,
} from "./timing.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

test("nearest-rank percentiles, no reordering of the input", () => {
  const values = [5, 1, 4, 2, 3];
  assert.equal(percentile(values, 50), 3);
  assert.equal(percentile(values, 95), 5);
  assert.equal(percentile([], 50), null);
  assert.deepEqual(values, [5, 1, 4, 2, 3]);
});

test("summarize keeps numbers and a label only", () => {
  const s = summarize("single", [1, 2, 3, 4]);
  assert.deepEqual(Object.keys(s).sort(), [
    "count",
    "label",
    "max_ms",
    "p50_ms",
    "p95_ms",
  ]);
  assert.equal(s.count, 4);
});

test("the two endpoints read the two variables", () => {
  assert.deepEqual(
    ENDPOINTS.map((e) => e.variable),
    ["NEON_POOLED_URL", "NEON_DIRECT_URL"],
  );
});

test("the verdict applies the Plan pass lines", () => {
  const ok = {
    single: { p50_ms: 4, p95_ms: 19 },
    transaction: { p95_ms: 499 },
  };
  assert.equal(verdict(ok), "pass");
  assert.equal(verdict({ ...ok, single: { p50_ms: 6, p95_ms: 19 } }), "fail");
  assert.equal(verdict({ ...ok, single: { p50_ms: 4, p95_ms: 21 } }), "fail");
  assert.equal(verdict({ ...ok, transaction: { p95_ms: 501 } }), "fail");
});

test("run with no variables, it refuses and prints no value", () => {
  const run = spawnSync(process.execPath, [path.join(here, "timing.mjs")], {
    env: { PATH: process.env.PATH },
    encoding: "utf8",
  });
  assert.equal(run.status, 2);
  assert.match(run.stdout + run.stderr, /NEON_POOLED_URL/);
});

test("run against an unreachable host, no part of the connection string is printed", () => {
  const planted = "PLANTEDpw9q7";
  const url = `postgresql://planted_user:${planted}@127.0.0.1:1/planted_db?sslmode=disable`;
  const run = spawnSync(process.execPath, [path.join(here, "timing.mjs")], {
    env: {
      PATH: process.env.PATH,
      NEON_POOLED_URL: url,
      NEON_DIRECT_URL: url,
      TIMING_CONNECT_TIMEOUT_MS: "500",
    },
    encoding: "utf8",
  });
  const out = run.stdout + run.stderr;
  assert.equal(run.status, 1);
  for (const part of [planted, "planted_user", "planted_db", "127.0.0.1"]) {
    assert.ok(!out.includes(part), `printed ${part}`);
  }
  assert.match(run.stdout, /"error"/);
});

test("the pass lines are inclusive and pinned to the Plan", () => {
  assert.deepEqual(
    { ...PASS },
    { singleP50: 5, singleP95: 20, transactionP95: 500 },
  );
  const edge = {
    single: { p50_ms: 5, p95_ms: 20 },
    transaction: { p95_ms: 500 },
  };
  assert.equal(verdict(edge), "pass");
  assert.equal(verdict({ ...edge, transaction: { p95_ms: 500.001 } }), "fail");
});

test("the run counts are the Plan's", () => {
  assert.deepEqual(
    { ...COUNTS },
    { warmup: 50, single: 1000, transaction: 200, connect: 50 },
  );
});

test("max is the largest sample", () => {
  assert.equal(summarize("x", [3, 9, 1]).max_ms, 9);
});

test("the source rolls back before it drops, and every client has an error handler", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(path.join(here, "timing.mjs"), "utf8");
  const rollback = source.indexOf('client.query("ROLLBACK")');
  const drop = source.indexOf("DROP TABLE IF EXISTS");
  assert.ok(rollback > 0 && drop > rollback, "ROLLBACK must come before DROP");
  const clients = (source.match(/new pg\.Client\(/g) ?? []).length;
  const handlers = (source.match(/\.on\("error", \(\) => \{\}\)/g) ?? [])
    .length;
  assert.equal(handlers, clients);
});
