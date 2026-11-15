#!/usr/bin/env node
/**
 * Loads the generated files into empty tables with COPY, then builds every
 * index, the unique keys included (#6343). Times each step.
 *
 *   NEON_DIRECT_URL=... node load.mjs [--out <dir>] [--concurrency <n>]
 *
 * NEON_DIRECT_URL must point at localhost or at the throwaway project's
 * direct endpoint (model.mjs refuses anything else). No part of it is
 * printed: every line is a label and numbers, and an error is its code only.
 * The schema `timed_copy` is dropped and created again first; nothing else
 * in the database is touched.
 */
import { createReadStream, readFileSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";

import { inputsDigest } from "./generate.mjs";
import { SCHEMA, assertTarget, errorCode, planCollection, pool, print, readInputs } from "./model.mjs";

export async function connect(url, size) {
  const { default: pg } = await import("pg");
  const clients = [];
  try {
    for (let k = 0; k < size; k += 1) {
      const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 30_000, application_name: "neon-timed-copy" });
      // A late socket error must not crash with a message that names the host.
      client.on("error", () => {});
      clients.push(client);
      await client.connect();
    }
  } catch (error) {
    // The connections already open would keep the process alive.
    await Promise.all(clients.map((c) => c.end().catch(() => {})));
    throw error;
  }
  return clients;
}

export function readRun(outDir) {
  const manifest = JSON.parse(readFileSync(path.join(outDir, "manifest.json"), "utf8"));
  const inputs = readInputs();
  if (manifest.inputs_sha256 !== inputsDigest(inputs)) throw new Error("the inputs changed since generate.mjs ran");
  return { manifest, plans: inputs.map((input, ordinal) => planCollection(input, ordinal)) };
}

/**
 * The compute's size-dependent settings and uptime (a restart resets it), the
 * time, and this machine's load averages: labels and numbers only.
 */
export async function serverFacts(client) {
  const { rows: [s] } = await client.query(
    `SELECT current_setting('server_version') AS version, current_setting('shared_buffers') AS shared_buffers,
            current_setting('maintenance_work_mem') AS maintenance_work_mem,
            current_setting('max_parallel_maintenance_workers') AS parallel_maintenance_workers,
            round(extract(epoch FROM now() - pg_postmaster_start_time()))::int AS compute_uptime_s`,
  );
  return { ...s, at: new Date().toISOString(), loadavg: os.loadavg().map((v) => Math.round(v * 100) / 100) };
}

export const options = {
  out: { type: "string", default: "out" },
  concurrency: { type: "string", default: "4" },
};

const since = (started) => Math.round(performance.now() - started);

async function main() {
  const { values } = parseArgs({ options });
  const url = process.env.NEON_DIRECT_URL;
  if (!url) {
    console.error("missing: NEON_DIRECT_URL");
    return 2;
  }
  const target = assertTarget(url);
  const concurrency = Number(values.concurrency);
  const { manifest, plans } = readRun(values.out);
  const clients = await connect(url, concurrency);
  try {
    const server = await serverFacts(clients[0]);
    print({ step: "start", target, concurrency, seed: manifest.seed, ...server });

    const loadStarted = performance.now();
    await clients[0].query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE; CREATE SCHEMA ${SCHEMA}; ${plans.map((p) => p.createSql).join("; ")}`);
    const schemaMs = since(loadStarted);
    const { from: copyFrom } = await import("pg-copy-streams");
    const files = manifest.collections
      .flatMap((c, ordinal) => c.files.map((file) => ({ ordinal, file: path.join(values.out, file) })))
      .map((job) => ({ ...job, bytes: statSync(job.file).size }))
      .sort((a, b) => b.bytes - a.bytes);
    await pool(files, concurrency, async (job, slot) => {
      const started = performance.now();
      await pipeline(createReadStream(job.file), clients[slot].query(copyFrom(`COPY ${plans[job.ordinal].table} FROM STDIN`)));
      job.ms = since(started);
    });
    const loadMs = since(loadStarted);
    const bytes = files.reduce((s, f) => s + f.bytes, 0);
    for (const [ordinal, c] of manifest.collections.entries()) {
      if (c.rows >= 10_000) print({ step: "load", table: c.name, rows: c.rows, bytes: c.bytes, copy_ms: files.filter((f) => f.ordinal === ordinal).reduce((s, f) => s + f.ms, 0) });
    }
    print({ step: "load", schema_ms: schemaMs, files: files.length, bytes, ms: loadMs, mb_per_s: Math.round(bytes / 1e6 / (loadMs / 1000)), ...(await serverFacts(clients[0])) });

    const indexes = plans.flatMap((p) => p.indexSql.map((sql) => ({ name: p.name, rows: p.rows, sql })));
    indexes.sort((a, b) => b.rows - a.rows);
    const indexStarted = performance.now();
    await pool(indexes, concurrency, async (job, slot) => {
      const started = performance.now();
      await clients[slot].query(job.sql);
      job.ms = since(started);
    });
    const indexMs = since(indexStarted);
    for (const p of plans.filter((x) => x.rows >= 10_000)) {
      const mine = indexes.filter((i) => i.name === p.name);
      print({ step: "index", table: p.name, indexes: mine.length, build_ms: mine.reduce((s, i) => s + i.ms, 0) });
    }
    print({ step: "index", indexes: indexes.length, ms: indexMs, ...(await serverFacts(clients[0])) });
    writeFileSync(path.join(values.out, "load-times.json"), `${JSON.stringify({ target, server: server.version, concurrency, load_ms: loadMs, schema_ms: schemaMs, index_ms: indexMs })}\n`);
    return 0;
  } finally {
    await Promise.all(clients.map((c) => c.end().catch(() => {})));
  }
}

if (process.argv[1] && import.meta.filename === path.resolve(process.argv[1])) {
  process.exitCode = await main().catch((error) => {
    print({ error: errorCode(error) });
    return 1;
  });
}
