#!/usr/bin/env node
/**
 * Compares every table with the generator's manifest: row count and checksum
 * (the sum, over rows, of the first 8 bytes of md5 of the row's COPY text,
 * computed in Postgres), and every planned index by name, table, uniqueness,
 * partial filter and access method (#6343). Then, only when all of that
 * passes, the verdict: load plus index build plus check against 10 minutes.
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
import { SCHEMA, assertTarget, compareIndexes, compareTables, errorCode, indexShape, pool, print, verdict } from "./model.mjs";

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
      results.push({ table: plan.name, rows: Number(got.n), checksum: got.s });
    });
    const { rows: found } = await clients[0].query(
      `SELECT c.relname AS name, t.relname AS "table", i.indisunique AS "unique", i.indpred IS NOT NULL AS partial, am.amname AS method
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_class t ON t.oid = i.indrelid
         JOIN pg_am am ON am.oid = c.relam
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1`,
      [SCHEMA],
    );
    const checkMs = Math.round(performance.now() - started);
    const order = new Map(plans.map((p, i) => [p.name, i]));
    results.sort((a, b) => order.get(a.table) - order.get(b.table));
    const tables = compareTables(manifest.collections, results);
    const planned = plans.flatMap((p) => p.indexSql.map((sql) => indexShape(sql, p.name)));
    const indexes = compareIndexes(planned, found);
    for (const r of tables.tables) print({ step: "check", table: r.table, rows: r.rows, checksum: r.checksum, match: r.match });
    for (const name of indexes.wrong) print({ step: "check", index: name, match: false });
    const ok = tables.ok && indexes.ok;
    print({
      step: "check",
      target,
      tables: plans.length,
      matched: tables.matched,
      rows: results.reduce((s, r) => s + r.rows, 0),
      indexes: found.length,
      indexes_expected: planned.length,
      indexes_matched: indexes.matched,
      unique_indexes: found.filter((f) => f.unique).length,
      unique_expected: planned.filter((p) => p.unique).length,
      ms: checkMs,
      result: ok ? "pass" : "fail",
      ...(await serverFacts(clients[0])),
    });
    if (!ok) {
      print({ step: "verdict", result: "none: the check failed" });
      return 1;
    }
    let times = null;
    try {
      times = JSON.parse(readFileSync(path.join(values.out, "load-times.json"), "utf8"));
    } catch {
      print({ step: "verdict", result: "none: no load-times.json, run load.mjs first" });
    }
    if (times && times.target !== target) print({ step: "verdict", result: "none: load-times.json is from another target" });
    if (times && times.target === target) print({ step: "verdict", ...verdict(times, checkMs) });
    return 0;
  } finally {
    await Promise.all(clients.map((c) => c.end().catch(() => {})));
  }
}

process.exitCode = await main().catch((error) => {
  print({ error: errorCode(error) });
  return 1;
});
