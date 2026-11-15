#!/usr/bin/env node
/**
 * Statement, transaction and connection timing to Neon (Neon move, Stage 0,
 * S0.2b, #6340). Runs once inside a temporary Railway preview service, next to
 * the API, against the `preview` branch: the pooled endpoint (what the app will
 * query through) and the direct endpoint (migrations and the job lock).
 *
 * Reads NEON_POOLED_URL and NEON_DIRECT_URL and prints no part of either: every
 * output line is a label and numbers, and an error is printed as its code only.
 *
 * Per endpoint:
 *   - wake-up: the first connect and `SELECT 1` (the compute may be paused);
 *   - warm-up: 50 statements, not counted;
 *   - single: 1,000 `SELECT 1` on one open connection;
 *   - transaction: 200 runs of BEGIN, a row lock, six reads, two inserts, one
 *     update, COMMIT (ten statements inside), on a synthetic table made for
 *     this run and dropped after it;
 *   - connect: 50 new connections, each closed at once.
 * Then a verdict per endpoint against the Plan's pass lines: single p50 at most
 * 5 ms and p95 at most 20 ms, transaction p95 at most 500 ms.
 */
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

export const ENDPOINTS = Object.freeze([
  { name: "pooled", variable: "NEON_POOLED_URL" },
  { name: "direct", variable: "NEON_DIRECT_URL" },
]);

const COUNTS = Object.freeze({
  warmup: 50,
  single: 1000,
  transaction: 200,
  connect: 50,
});
const PASS = Object.freeze({
  singleP50: 5,
  singleP95: 20,
  transactionP95: 500,
});

/** Nearest-rank percentile; null for no values; the input is not reordered. */
export function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(1, Math.ceil((p / 100) * sorted.length)) - 1];
}

const round = (v) => (v === null ? null : Math.round(v * 1000) / 1000);

export function summarize(label, samples) {
  return {
    label,
    count: samples.length,
    p50_ms: round(percentile(samples, 50)),
    p95_ms: round(percentile(samples, 95)),
    max_ms: round(samples.length ? Math.max(...samples) : null),
  };
}

export function verdict({ single, transaction }) {
  const ok =
    single.p50_ms <= PASS.singleP50 &&
    single.p95_ms <= PASS.singleP95 &&
    transaction.p95_ms <= PASS.transactionP95;
  return ok ? "pass" : "fail";
}

/** An error as a code only: a driver message can quote a host or a user. */
function errorCode(error) {
  if (error && typeof error.code === "string") return error.code;
  if (error && typeof error.name === "string") return error.name;
  return "error";
}

const print = (line) => console.log(JSON.stringify(line));

async function time(fn) {
  const started = performance.now();
  await fn();
  return performance.now() - started;
}

async function measure(pg, endpoint, url, timeoutMs) {
  const config = {
    connectionString: url,
    enableChannelBinding: true,
    connectionTimeoutMillis: timeoutMs,
  };
  const table = `neon_timing_${process.pid}_${endpoint.name}`;
  const client = new pg.Client(config);
  // A late socket error must not crash with a message that names the host.
  client.on("error", () => {});
  const wakeUp = await time(async () => {
    await client.connect();
    await client.query("SELECT 1");
  });
  print({ endpoint: endpoint.name, label: "wake_up", ms: round(wakeUp) });
  try {
    for (let i = 0; i < COUNTS.warmup; i += 1) await client.query("SELECT 1");

    const single = [];
    for (let i = 0; i < COUNTS.single; i += 1)
      single.push(await time(() => client.query("SELECT 1")));

    await client.query(
      `CREATE TABLE ${table} (id int PRIMARY KEY, balance bigint NOT NULL)`,
    );
    await client.query(
      `CREATE TABLE ${table}_log (id bigserial PRIMARY KEY, account int NOT NULL, amount bigint NOT NULL)`,
    );
    await client.query(
      `INSERT INTO ${table} SELECT g, 1000 FROM generate_series(1, 100) g`,
    );
    const transaction = [];
    for (let i = 0; i < COUNTS.transaction; i += 1) {
      const account = (i % 100) + 1;
      transaction.push(
        await time(async () => {
          await client.query("BEGIN");
          await client.query(
            `SELECT balance FROM ${table} WHERE id = $1 FOR UPDATE`,
            [account],
          );
          for (let r = 0; r < 6; r += 1) {
            await client.query(`SELECT balance FROM ${table} WHERE id = $1`, [
              ((account + r) % 100) + 1,
            ]);
          }
          await client.query(
            `INSERT INTO ${table}_log (account, amount) VALUES ($1, 1)`,
            [account],
          );
          await client.query(
            `INSERT INTO ${table}_log (account, amount) VALUES ($1, -1)`,
            [account],
          );
          await client.query(
            `UPDATE ${table} SET balance = balance + 0 WHERE id = $1`,
            [account],
          );
          await client.query("COMMIT");
        }),
      );
    }

    const connect = [];
    for (let i = 0; i < COUNTS.connect; i += 1) {
      const c = new pg.Client(config);
      c.on("error", () => {});
      connect.push(await time(() => c.connect()));
      await c.end();
    }

    const results = {
      single: summarize("single", single),
      transaction: summarize("transaction", transaction),
      connect: summarize("connect", connect),
    };
    for (const r of Object.values(results))
      print({ endpoint: endpoint.name, ...r });
    print({
      endpoint: endpoint.name,
      label: "verdict",
      result: verdict(results),
    });
  } finally {
    await client.query(`DROP TABLE IF EXISTS ${table}_log`).catch(() => {});
    await client.query(`DROP TABLE IF EXISTS ${table}`).catch(() => {});
    await client.end().catch(() => {});
  }
}

async function main() {
  const missing = ENDPOINTS.filter((e) => !process.env[e.variable]).map(
    (e) => e.variable,
  );
  if (missing.length > 0) {
    console.error(`missing: ${missing.join(", ")}`);
    return 2;
  }
  const timeoutMs = Number(process.env.TIMING_CONNECT_TIMEOUT_MS) || 30_000;
  const { default: pg } = await import("pg");
  let exitCode = 0;
  for (const endpoint of ENDPOINTS) {
    try {
      await measure(pg, endpoint, process.env[endpoint.variable], timeoutMs);
    } catch (error) {
      print({ endpoint: endpoint.name, error: errorCode(error) });
      exitCode = 1;
    }
  }
  print({ label: "done" });
  return exitCode;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = await main();
}
