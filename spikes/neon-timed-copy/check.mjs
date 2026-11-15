#!/usr/bin/env node
/**
 * Compares every table with the generator's manifest: row count and checksum
 * (the sum, over rows, of the first 8 bytes of md5 of the row's COPY text,
 * computed in Postgres), and the number of indexes and unique indexes (#6343).
 * Then the verdict: load plus index build plus check against 10 minutes.
 *
 *   NEON_DIRECT_URL=... node check.mjs [--out <dir>] [--concurrency <n>]
 *
 * Reads only. Prints labels and numbers; an error is its code only.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";

import { connect, options, readRun, serverFacts } from "./load.mjs";
import { BUDGET_MS, SCHEMA, assertTarget, errorCode, pool, print } from "./model.mjs";

async function main() {
  const { values } = parseArgs({ options });
  const url = process.env.NEON_DIRECT_URL;
  if (!url) {
    console.error("missing: NEON_DIRECT_URL");
    return 2;
  }
  const target = assertTarget(url);
  const { manifest, plans } = readRun(values.out);
  const clients = await connect(url, Number(values.concurrency));
  try {
    print({ step: "check-start", target, ...(await serverFacts(clients[0])) });
    const started = performance.now();
    const results = [];
    await pool(plans, clients.length, async (plan, slot) => {
      const { rows: [got] } = await clients[slot].query(plan.checksumSql);
      const want = manifest.collections.find((c) => c.name === plan.name);
      results.push({ table: plan.name, rows: Number(got.n), checksum: got.s, match: Number(got.n) === want.rows && got.s === want.checksum });
    });
    const { rows: [ix] } = await clients[0].query(
      `SELECT count(*)::int AS total, (count(*) FILTER (WHERE i.indisunique))::int AS uniq
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1`,
      [SCHEMA],
    );
    const checkMs = Math.round(performance.now() - started);
    const sql = plans.flatMap((p) => p.indexSql);
    const wantIndexes = { total: sql.length, uniq: sql.filter((s) => s.startsWith("CREATE UNIQUE")).length };
    const order = new Map(plans.map((p, i) => [p.name, i]));
    results.sort((a, b) => order.get(a.table) - order.get(b.table));
    for (const r of results) print({ step: "check", table: r.table, rows: r.rows, checksum: r.checksum, match: r.match });
    const matched = results.filter((r) => r.match).length;
    const ok = matched === plans.length && ix.total === wantIndexes.total && ix.uniq === wantIndexes.uniq;
    print({
      step: "check",
      target,
      tables: plans.length,
      matched,
      rows: results.reduce((s, r) => s + r.rows, 0),
      indexes: ix.total,
      indexes_expected: wantIndexes.total,
      unique_indexes: ix.uniq,
      unique_expected: wantIndexes.uniq,
      ms: checkMs,
      result: ok ? "pass" : "fail",
      ...(await serverFacts(clients[0])),
    });
    let times = null;
    try {
      times = JSON.parse(readFileSync(path.join(values.out, "load-times.json"), "utf8"));
    } catch {
      print({ step: "verdict", result: "no load-times.json: run load.mjs first" });
    }
    if (times && times.target !== target) print({ step: "verdict", result: "load-times.json is from another target" });
    if (times && times.target === target) {
      const total = times.load_ms + times.index_ms + checkMs;
      print({ step: "verdict", load_ms: times.load_ms, index_ms: times.index_ms, check_ms: checkMs, total_ms: total, budget_ms: BUDGET_MS, result: total <= BUDGET_MS ? "inside the budget" : "over the budget" });
    }
    return ok ? 0 : 1;
  } finally {
    await Promise.all(clients.map((c) => c.end().catch(() => {})));
  }
}

process.exitCode = await main().catch((error) => {
  print({ error: errorCode(error) });
  return 1;
});
