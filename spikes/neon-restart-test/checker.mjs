#!/usr/bin/env node
/**
 * The checker of the restart test (Neon move, Stage 0, S0.3, #6342).
 *
 * Runs after the writer and the restarter of one run (--label <name>). Reads
 * out/<label>-writer.json, out/<label>-acked.txt and out/<label>-restarter.json,
 * and the run's rows from the database (NEON_DATABASE_URL, NEON_PROJECT_ID).
 * Prints, as labels and numbers only, one line per pass line:
 *
 *   restarts        the API accepted 50 restarts, all inside the write loop;
 *   exercised       the writer acknowledged at least one key, and saw at least
 *                   one outage per accepted restart (an empty run, or one the
 *                   restarts did not reach, passes nothing);
 *   duplicates      no key twice in the table (and its UNIQUE constraint is there),
 *                   no key acknowledged twice;
 *   missing         every acknowledged key is in the table;
 *   total           the running total equals the row count and the sum of amounts;
 *   same_key_retry  the acknowledged keys are 0..n-1 of the run, in order, and the
 *                   writer never gave up: no failed key was skipped;
 *   reconnect_p95   reconnect p95 under 10 s (proposed), the maximum reported;
 *                   a measure with no samples fails.
 *
 * Exits 0 when every line passes, 1 otherwise.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import {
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
import { RESTART_TARGET } from "./restarter.mjs";

/** Proposed pass line on #6342: reconnect p95 under 10 seconds. */
export const PASS_RECONNECT_P95_MS = 10_000;

/** A commit gap is put down to a restart when it starts this close to it. */
export const PAUSE_WINDOW = Object.freeze({ beforeMs: 1_000, afterMs: 20_000 });

export function compareKeys({ acked, dbKeys }) {
  const inDb = new Set(dbKeys);
  const ackedSet = new Set(acked);
  let missing = 0;
  for (const key of ackedSet) if (!inDb.has(key)) missing += 1;
  let extra = 0;
  for (const key of inDb) if (!ackedSet.has(key)) extra += 1;
  return {
    acked: acked.length,
    rows: dbKeys.length,
    missing,
    extra,
    ackedTwice: acked.length - ackedSet.size,
  };
}

/**
 * The acknowledged keys are exactly `<runId>:0` .. `<runId>:<n-1>`, in that
 * order, with n at least 1: an empty run proves nothing.
 */
export function contiguous(acked, runId) {
  return acked.length > 0 && acked.every((key, i) => key === `${runId}:${i}`);
}

/**
 * For each accepted restart, the longest commit gap (from the writer's stalls,
 * gaps of at least 200 ms) that starts within the window around it; 0 when none.
 * This is how long writes stopped, whether the driver saw an error or the
 * pooler held the transaction.
 */
export function pausePerRestart(restarts, stalls, window = PAUSE_WINDOW) {
  return restarts.map((r) => {
    let longest = 0;
    for (const s of stalls) {
      if (
        s.startAt >= r.at - window.beforeMs &&
        s.startAt < r.at + window.afterMs
      ) {
        longest = Math.max(longest, s.gapMs);
      }
    }
    return longest;
  });
}

/** A measure passes only when it has samples and its p95 is under the limit. */
const under = (summary, limit) => summary.count > 0 && summary.p95_ms < limit;

export function evaluate(x) {
  const insideLoop =
    x.restarter.firstAt !== null &&
    x.restarter.firstAt >= x.writer.startedAt &&
    x.restarter.lastAt <= x.writer.stoppedAt;
  const lines = [
    {
      line: "restarts",
      result: x.restarter.accepted === x.target && insideLoop,
      accepted: x.restarter.accepted,
      target: x.target,
      inside_write_loop: insideLoop,
    },
    {
      // An empty run, or one where the restarts dropped no connection, tests nothing.
      line: "exercised",
      result: x.keys.acked > 0 && x.outages >= x.restarter.accepted,
      keys_written: x.keys.acked,
      outages: x.outages,
      accepted_restarts: x.restarter.accepted,
    },
    {
      line: "duplicates",
      result:
        x.duplicates === 0 &&
        x.uniqueConstraint === true &&
        x.keys.ackedTwice === 0,
      keys_in_table_more_than_once: x.duplicates,
      unique_constraint: x.uniqueConstraint,
      keys_acknowledged_twice: x.keys.ackedTwice,
    },
    {
      line: "missing",
      result: x.keys.missing === 0,
      acknowledged: x.keys.acked,
      rows: x.keys.rows,
      acknowledged_missing: x.keys.missing,
      rows_not_acknowledged: x.keys.extra,
    },
    {
      line: "total",
      result:
        x.totals.rowCount === x.totals.count &&
        x.totals.amountSum === x.totals.sum,
      total_row_count: String(x.totals.rowCount),
      rows: String(x.totals.count),
      total_amount: String(x.totals.amountSum),
      sum_of_amounts: String(x.totals.sum),
    },
    {
      line: "same_key_retry",
      result: x.contiguous === true && x.writer.gaveUp === false,
      acknowledged_keys_contiguous: x.contiguous,
      writer_gave_up: x.writer.gaveUp,
    },
    {
      line: "reconnect_p95",
      result:
        under(x.reconnect, PASS_RECONNECT_P95_MS) &&
        under(x.pause, PASS_RECONNECT_P95_MS),
      limit_ms: PASS_RECONNECT_P95_MS,
      reconnect: x.reconnect,
      pause_per_restart: x.pause,
    },
  ].map((l) => ({ ...l, result: l.result ? "pass" : "fail" }));
  return {
    result: lines.every((l) => l.result === "pass") ? "pass" : "fail",
    lines,
  };
}

function readRun(label) {
  const writer = JSON.parse(
    readFileSync(outFile(label, "writer.json"), "utf8"),
  );
  const restarter = JSON.parse(
    readFileSync(outFile(label, "restarter.json"), "utf8"),
  );
  const acked = readFileSync(outFile(label, "acked.txt"), "utf8")
    .split("\n")
    .filter(Boolean);
  return { writer, restarter, acked };
}

/**
 * The run's rows, read only after the server-side project guard passes. On a
 * refusal it returns { refused } and has read nothing from the ledger.
 */
export async function readRunFromDb(client, { projectId, neonHost, runId }) {
  const guard = await serverProjectGuard(client, projectId, { neonHost });
  if (!guard.ok) return { refused: guard.reason };
  const unique = await client.query(
    "SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid = 'restart_ledger'::regclass AND conname = 'restart_ledger_key_unique' AND contype = 'u'",
  );
  const duplicates = await client.query(
    "SELECT count(*)::int AS n FROM (SELECT key FROM restart_ledger WHERE run_id = $1 GROUP BY key HAVING count(*) > 1) d",
    [runId],
  );
  const keys = await client.query(
    "SELECT key FROM restart_ledger WHERE run_id = $1",
    [runId],
  );
  const totals = await client.query(
    "SELECT row_count::text AS row_count, amount_sum::text AS amount_sum FROM restart_totals WHERE run_id = $1",
    [runId],
  );
  const sums = await client.query(
    "SELECT count(*)::text AS count, coalesce(sum(amount), 0)::text AS sum FROM restart_ledger WHERE run_id = $1",
    [runId],
  );
  return {
    server: guard.server,
    uniqueConstraint: unique.rows[0].n === 1,
    duplicates: duplicates.rows[0].n,
    dbKeys: keys.rows.map((r) => r.key),
    totals: {
      rowCount: BigInt(totals.rows[0]?.row_count ?? -1),
      amountSum: BigInt(totals.rows[0]?.amount_sum ?? -1),
      count: BigInt(sums.rows[0].count),
      sum: BigInt(sums.rows[0].sum),
    },
  };
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const refused = preflight(
    ["NEON_DATABASE_URL", "NEON_PROJECT_ID"],
    argv,
    env,
  );
  if (refused !== null) return refused;
  const label = readLabel(argv);

  const { default: pg } = await import("pg");
  const client = new pg.Client(clientConfig(env.NEON_DATABASE_URL, env));
  client.on("error", () => {});
  let db;
  let run;
  try {
    await client.connect();
    try {
      run = readRun(label);
    } catch {
      print({ label: "checker", error: "run_files_missing", run: label });
      return 1;
    }
    db = await readRunFromDb(client, {
      projectId: env.NEON_PROJECT_ID,
      neonHost: isNeonHost(env.NEON_DATABASE_URL),
      runId: run.writer.run_id,
    });
    if (db.refused) {
      console.error(db.refused);
      return 2;
    }
  } catch (error) {
    print({ label: "checker", error: errorLabel(error) });
    return 1;
  } finally {
    await client.end().catch(() => {});
  }

  const { writer, restarter, acked } = run;
  const accepted = restarter.attempts.filter((a) => a.accepted);
  const stalls = writer.stalls.map((s) => ({
    startAt: s.start_at,
    gapMs: s.gap_ms,
  }));
  const pauses = pausePerRestart(accepted, stalls);
  const reconnects = writer.outages.map((o) => o.reconnect_ms);
  const result = evaluate({
    target: RESTART_TARGET,
    restarter: {
      accepted: restarter.accepted,
      firstAt: restarter.first_accepted_at,
      lastAt: restarter.last_accepted_at,
    },
    writer: {
      startedAt: writer.started_at,
      stoppedAt: writer.stopped_at,
      gaveUp: writer.gave_up !== null,
    },
    keys: compareKeys({ acked, dbKeys: db.dbKeys }),
    contiguous: contiguous(acked, writer.run_id),
    outages: writer.outages.length,
    duplicates: db.duplicates,
    uniqueConstraint: db.uniqueConstraint,
    totals: db.totals,
    reconnect: summarize(reconnects),
    pause: summarize(pauses),
  });

  for (const line of result.lines) print({ run: label, ...line });
  print({
    run: label,
    label: "context",
    server: db.server,
    keys_acknowledged: writer.keys_acked,
    transactions_per_second: writer.transactions_per_second,
    failed_attempts: writer.failed_attempts,
    outages: writer.outages.length,
    restarts_with_a_pause_of_1s_or_more: pauses.filter((p) => p >= 1_000)
      .length,
    unknown_commit: writer.unknown_commit,
    errors_by_label: writer.errors_by_label,
    first_error_phase: writer.first_error_phase,
    longest_commit_gap_ms: writer.commit_gap.max_ms,
    restart_requests: restarter.requests,
    restart_status_counts: restarter.status_counts,
    restart_ready_wait: restarter.ready_wait,
    restart_operations_ended: restarter.operations_ended,
  });
  print({ run: label, label: "verdict", result: result.result });
  return result.result === "pass" ? 0 : 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = await main();
}
