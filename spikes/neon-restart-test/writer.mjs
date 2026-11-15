#!/usr/bin/env node
/**
 * The writer of the restart test (Neon move, Stage 0, S0.3, #6342).
 *
 * Runs a loop of ledger-shaped transactions on a synthetic table while
 * restarter.mjs restarts the compute. Each transaction inserts one row under a
 * fresh unique key and raises the run's running total, both or neither. A key
 * counts as acknowledged only after COMMIT returns.
 *
 * On any error the client is thrown away, the writer reconnects with a bounded
 * backoff and retries the SAME key. If the connection dropped while COMMIT was
 * in flight, the outcome is unknown: the retry's INSERT ... ON CONFLICT (key)
 * DO NOTHING then finds the row if that COMMIT landed (and does not raise the
 * total again), or inserts it if it did not. Either way the key is applied
 * exactly once (the money-write rule: a retried write must be safe to repeat).
 *
 * Reads NEON_DATABASE_URL and NEON_PROJECT_ID, takes --label <name>, and runs
 * until SIGTERM or SIGINT (or WRITER_MAX_MINUTES, default 120). Prints labels
 * and numbers only. Writes, under out/ (ignored by git):
 *   <label>-acked.txt    one acknowledged key per line, in commit order;
 *   <label>-writer.json  counts, every outage, reconnect times, commit gaps.
 */
import { randomBytes } from "node:crypto";
import { createWriteStream, mkdirSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

import {
  OUT_DIR,
  clientConfig,
  errorLabel,
  isNeonHost,
  outFile,
  preflight,
  print,
  readLabel,
  serverProjectGuard,
  summarize,
} from "./common.mjs";

export const DDL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS restart_ledger (
     seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     run_id text NOT NULL,
     key text NOT NULL,
     amount bigint NOT NULL CHECK (amount > 0),
     committed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
     CONSTRAINT restart_ledger_key_unique UNIQUE (key)
   )`,
  "CREATE INDEX IF NOT EXISTS restart_ledger_run_id ON restart_ledger (run_id)",
  `CREATE TABLE IF NOT EXISTS restart_totals (
     run_id text PRIMARY KEY,
     row_count bigint NOT NULL,
     amount_sum bigint NOT NULL
   )`,
]);
export const OPEN_RUN =
  "INSERT INTO restart_totals (run_id, row_count, amount_sum) VALUES ($1, 0, 0)";
export const INSERT_ROW =
  "INSERT INTO restart_ledger (run_id, key, amount) VALUES ($1, $2, $3) ON CONFLICT (key) DO NOTHING RETURNING seq";
export const RAISE_TOTAL =
  "UPDATE restart_totals SET row_count = row_count + 1, amount_sum = amount_sum + $2 WHERE run_id = $1";

/** A gap between two commits of at least this long is kept as a stall (a normal gap from the developer Mac to Singapore is about 120 ms). */
export const STALL_MS = 200;

export const keyFor = (runId, index) => `${runId}:${index}`;

/** Integer minor units, 1 to 97, so the sum check is not just a count. */
export const amountFor = (index) => (index % 97) + 1;

/** 50 ms, doubling, capped at 1 s: attempt 1 waits 50 ms. */
export const backoffMs = (attempt) => Math.min(1_000, 50 * 2 ** (attempt - 1));

/**
 * One transaction for one key. Returns "inserted", or "already_present" when
 * an earlier attempt's COMMIT had landed. `onPhase` names the statement in
 * flight, so a failure during COMMIT is known to have an unknown outcome.
 */
export async function commitKey(
  client,
  { runId, key, amount },
  onPhase = () => {},
) {
  onPhase("begin");
  await client.query("BEGIN");
  onPhase("insert");
  const inserted = await client.query(INSERT_ROW, [runId, key, amount]);
  if (inserted.rowCount === 1) {
    onPhase("raise");
    const raised = await client.query(RAISE_TOTAL, [runId, amount]);
    if (raised.rowCount !== 1) {
      throw Object.assign(new Error("the run has no totals row"), {
        code: "no_totals_row",
        fatal: true,
      });
    }
  }
  onPhase("commit");
  await client.query("COMMIT");
  return inserted.rowCount === 1 ? "inserted" : "already_present";
}

/** Throws the client away without waiting: a dead socket must not hold the loop. */
function discard(state) {
  const client = state.client;
  state.client = null;
  if (client) Promise.resolve(client.end()).catch(() => {});
}

/**
 * Writes key `index` of the run, retrying the same key until it commits or the
 * outage passes `maxOutageMs` (then it throws with `gaveUp`, and the key is not
 * acknowledged). `state.client` is reused across keys and replaced after any
 * error. The reconnect time is from the first error to the successful commit.
 */
export async function writeKey(
  state,
  { runId, index, connect, sleep, now, maxOutageMs },
) {
  const key = keyFor(runId, index);
  const amount = amountFor(index);
  let failedAttempts = 0;
  let firstErrorAt = null;
  let firstPhase = null;
  let unknownCommit = false;
  const errorLabels = [];
  for (;;) {
    let phase = "connect";
    try {
      if (!state.client) state.client = await connect();
      const outcome = await commitKey(
        state.client,
        { runId, key, amount },
        (p) => {
          phase = p;
        },
      );
      const committedAt = now();
      return {
        key,
        index,
        amount,
        outcome,
        failedAttempts,
        firstErrorAt,
        firstPhase,
        unknownCommit,
        errorLabels,
        committedAt,
        reconnectMs: firstErrorAt === null ? null : committedAt - firstErrorAt,
      };
    } catch (error) {
      discard(state);
      if (error && error.fatal) throw error;
      const at = now();
      failedAttempts += 1;
      if (firstErrorAt === null) {
        firstErrorAt = at;
        firstPhase = phase;
      }
      if (phase === "commit") unknownCommit = true;
      errorLabels.push(errorLabel(error));
      if (at - firstErrorAt >= maxOutageMs) {
        throw Object.assign(new Error("gave up"), {
          gaveUp: true,
          key,
          index,
          failedAttempts,
          errorLabels,
        });
      }
      await sleep(backoffMs(failedAttempts));
    }
  }
}

/**
 * The run's setup on its first connection: the server-side project guard
 * first, then the tables and the run's totals row. On a refusal nothing is
 * created. Returns the guard's answer ({ ok, reason, server }).
 */
export async function prepareRun(client, { projectId, runId, neonHost }) {
  const guard = await serverProjectGuard(client, projectId, { neonHost });
  if (!guard.ok) return guard;
  for (const sql of DDL) await client.query(sql);
  await client.query(OPEN_RUN, [runId]);
  return guard;
}

/**
 * Writes keys 0, 1, 2, ... until `stopRequested()` names a reason, the
 * deadline passes, or a key fails for good. A key is never skipped: when the
 * writer gives up on one, the loop stops there. `onRecord` gets each
 * acknowledged key's record, in order.
 */
export async function writeLoop({
  state,
  runId,
  connect,
  sleep,
  now,
  maxOutageMs,
  deadline = Number.POSITIVE_INFINITY,
  stopRequested = () => null,
  onRecord = () => {},
}) {
  for (let index = 0; ; index += 1) {
    const requested = stopRequested();
    if (requested) return { stopReason: requested, gaveUp: null, fatal: null };
    if (now() >= deadline) {
      return { stopReason: "max_minutes", gaveUp: null, fatal: null };
    }
    let record;
    try {
      record = await writeKey(state, {
        runId,
        index,
        connect,
        sleep,
        now,
        maxOutageMs,
      });
    } catch (error) {
      if (error && error.gaveUp) {
        return {
          stopReason: "gave_up",
          gaveUp: {
            index: error.index,
            failedAttempts: error.failedAttempts,
            errorLabels: error.errorLabels,
          },
          fatal: null,
        };
      }
      return { stopReason: "fatal", gaveUp: null, fatal: errorLabel(error) };
    }
    onRecord(record);
  }
}

const now = () => performance.timeOrigin + performance.now();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const round = (v) => Math.round(v * 1000) / 1000;
const bump = (counts, name) => {
  counts[name] = (counts[name] ?? 0) + 1;
};

function runIdFor(label) {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\..*$/, "");
  return `${label}-${stamp}-${randomBytes(3).toString("hex")}`;
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const refused = preflight(
    ["NEON_DATABASE_URL", "NEON_PROJECT_ID"],
    argv,
    env,
  );
  if (refused !== null) return refused;
  const label = readLabel(argv);
  const maxMinutes = Number(env.WRITER_MAX_MINUTES) || 120;
  const maxOutageMs = Number(env.WRITER_MAX_OUTAGE_MS) || 300_000;

  const { default: pg } = await import("pg");
  const config = clientConfig(env.NEON_DATABASE_URL, env);
  const connect = async () => {
    const client = new pg.Client(config);
    // A socket error between queries must not crash the process (or print a host).
    client.on("error", () => {});
    try {
      await client.connect();
    } catch (error) {
      Promise.resolve(client.end()).catch(() => {});
      throw error;
    }
    return client;
  };

  const runId = runIdFor(label);
  const state = { client: null };
  let guard;
  try {
    state.client = await connect();
    guard = await prepareRun(state.client, {
      projectId: env.NEON_PROJECT_ID,
      runId,
      neonHost: isNeonHost(env.NEON_DATABASE_URL),
    });
    if (!guard.ok) {
      console.error(guard.reason);
      discard(state);
      return 2;
    }
  } catch (error) {
    print({ label: "setup", error: errorLabel(error) });
    discard(state);
    return 1;
  }

  mkdirSync(OUT_DIR, { recursive: true });
  const acked = createWriteStream(outFile(label, "acked.txt"), { flags: "w" });
  let stopReason = null;
  process.on("SIGTERM", () => {
    stopReason ??= "sigterm";
  });
  process.on("SIGINT", () => {
    stopReason ??= "sigint";
  });

  const startedAt = now();
  const deadline = startedAt + maxMinutes * 60_000;
  print({
    label: "start",
    run_id: runId,
    started_at: new Date(startedAt).toISOString(),
    server: guard.server,
  });

  const outcomes = {};
  const errorsByLabel = {};
  const errorsByPhase = {};
  const unknown = { total: 0, had_applied: 0, had_not_applied: 0 };
  const outages = [];
  const reconnects = [];
  const gaps = [];
  const stalls = [];
  let keysAcked = 0;
  let failedAttempts = 0;
  let lastCommitAt = startedAt;
  let lastProgressAt = startedAt;

  const onRecord = (record) => {
    acked.write(`${record.key}\n`);
    keysAcked += 1;
    const retried = record.failedAttempts > 0;
    bump(
      outcomes,
      `${record.outcome}_${retried ? "after_retry" : "first_try"}`,
    );
    if (retried) {
      failedAttempts += record.failedAttempts;
      for (const l of record.errorLabels) bump(errorsByLabel, l);
      bump(errorsByPhase, record.firstPhase);
      reconnects.push(record.reconnectMs);
      if (record.unknownCommit) {
        unknown.total += 1;
        if (record.outcome === "already_present") unknown.had_applied += 1;
        else unknown.had_not_applied += 1;
      }
      outages.push({
        key_index: record.index,
        start_at: round(record.firstErrorAt),
        reconnect_ms: round(record.reconnectMs),
        failed_attempts: record.failedAttempts,
        first_phase: record.firstPhase,
        unknown_commit: record.unknownCommit,
        outcome: record.outcome,
        labels: [...new Set(record.errorLabels)],
      });
    }
    const gap = record.committedAt - lastCommitAt;
    gaps.push(gap);
    if (gap >= STALL_MS)
      stalls.push({ start_at: round(lastCommitAt), gap_ms: round(gap) });
    lastCommitAt = record.committedAt;
    if (record.committedAt - lastProgressAt >= 60_000) {
      lastProgressAt = record.committedAt;
      print({
        label: "progress",
        keys_acked: keysAcked,
        outages: outages.length,
      });
    }
  };

  const loop = await writeLoop({
    state,
    runId,
    connect,
    sleep,
    now,
    maxOutageMs,
    deadline,
    stopRequested: () => stopReason,
    onRecord,
  });
  stopReason = loop.stopReason;
  const gaveUp = loop.gaveUp
    ? {
        index: loop.gaveUp.index,
        failed_attempts: loop.gaveUp.failedAttempts,
      }
    : null;
  const fatal = loop.fatal;
  if (loop.gaveUp) {
    failedAttempts += loop.gaveUp.failedAttempts;
    for (const l of loop.gaveUp.errorLabels) bump(errorsByLabel, l);
  }

  await new Promise((resolve) => acked.end(resolve));
  discard(state);
  const stoppedAt = now();
  const summary = {
    label,
    run_id: runId,
    started_at: round(startedAt),
    stopped_at: round(stoppedAt),
    stop_reason: stopReason,
    gave_up: gaveUp,
    fatal_error: fatal,
    keys_acked: keysAcked,
    transactions_per_second: round(
      keysAcked / ((stoppedAt - startedAt) / 1000),
    ),
    outcomes,
    failed_attempts: failedAttempts,
    errors_by_label: errorsByLabel,
    first_error_phase: errorsByPhase,
    unknown_commit: unknown,
    reconnect: summarize(reconnects),
    commit_gap: summarize(gaps),
    stall_threshold_ms: STALL_MS,
    stalls,
    outages,
  };
  writeFileSync(
    outFile(label, "writer.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  const { stalls: _s, outages: _o, ...short } = summary;
  print({
    ...short,
    label: "writer_done",
    run: label,
    outages: outages.length,
    stalls: stalls.length,
  });
  return stopReason === "sigterm" ||
    stopReason === "sigint" ||
    stopReason === "max_minutes"
    ? 0
    : 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = await main();
}
