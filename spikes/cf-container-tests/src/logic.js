/**
 * The parts of the S0.20 Worker (#6354) that need no Cloudflare runtime: the
 * schedule, the probe targets, the routes, and how beats and probe runs are
 * counted. src/worker.js imports this file; test/logic.test.mjs tests it.
 */

/** A heartbeat every minute (step 2 of the Plan). */
export const BEAT_CRON = "* * * * *";
/** A probe run every six hours (step 1), besides one after each container start. */
export const PROBE_CRON = "0 */6 * * *";

export const MINUTE_MS = 60_000;
export const CONTAINER_PORT = 8080;
export const PROBE_PORT = 5432;
/** How long the container keeps running when no beat reaches its Durable Object. */
export const INACTIVITY_TIMEOUT_MS = 15 * MINUTE_MS;
/** A beat gives up before the next minute's beat starts. */
export const READY_TIMEOUT_MS = 45_000;
/** Two targets of 300 connects 50 ms apart take about 35 s. */
export const PROBE_TIMEOUT_MS = 5 * MINUTE_MS;

const MISSED_LIST_CAP = 200;
const HOST_RE = /^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/;
const TARGETS = Object.freeze([
  { label: "pooled", variable: "PROBE_POOLED_HOST" },
  { label: "direct", variable: "PROBE_DIRECT_HOST" },
]);

export function minuteOf(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) {
    throw new RangeError("a time in milliseconds is required");
  }
  return Math.floor(ms / MINUTE_MS) * MINUTE_MS;
}

/**
 * The two Neon host names, set at deploy time with `--var`. A host name only:
 * anything with a scheme, a user, a port or a path is refused, and the refusal
 * never repeats the value.
 */
export function probeTargets(env) {
  const missing = TARGETS.filter((t) => env?.[t.variable] == null).map((t) => t.variable);
  if (missing.length > 0) throw new Error(`missing: ${missing.join(", ")}`);
  return TARGETS.map(({ label, variable }) => {
    const host = env[variable];
    if (typeof host !== "string" || !HOST_RE.test(host)) {
      throw new Error(`refused: ${variable} must be a host name only`);
    }
    return { label, target: `${host}:${PROBE_PORT}` };
  });
}

const ROUTES = Object.freeze({
  "/results": "results",
  "/results/beats": "beats",
  "/results/probes": "probes",
});

/** The public surface: three read-only paths. None starts the container. */
export function route(method, pathname) {
  const kind = ROUTES[pathname];
  if (!kind) return { status: 404 };
  if (method !== "GET") return { status: 405 };
  return { kind };
}

const iso = (ms) => new Date(ms).toISOString();

const given = (text) => text != null && text !== "";

/**
 * The window that /results counts: `from` and `to` as ISO times or
 * milliseconds. By default, the first beat to the last whole minute. `to` never
 * goes past the last whole minute (the current minute's beat may not have run
 * yet), so a checkpoint before the window ends counts only minutes that passed.
 */
export function parseWindow(fromText, toText, { first, now }) {
  const parse = (text, fallback) => {
    if (!given(text)) return fallback;
    const ms = /^[0-9]+$/.test(text) ? Number(text) : Date.parse(text);
    if (!Number.isFinite(ms)) throw new RangeError("from and to must be ISO times or milliseconds");
    return minuteOf(ms);
  };
  const lastWhole = minuteOf(now) - MINUTE_MS;
  const from = parse(fromText, first ?? lastWhole);
  let to = Math.min(parse(toText, lastWhole), lastWhole);
  // With no times asked for, the first beat may be in the current minute.
  if (to < from && !given(fromText) && !given(toText)) to = from;
  if (to < from) throw new RangeError("the window must end after it starts");
  return { from, to };
}

/** The latest END_AT may be, so a typo cannot keep the container running for weeks. */
export const MAX_END_AHEAD_MS = 7 * 24 * 60 * MINUTE_MS;

/**
 * END_AT, set at deploy time with `--var`: after it, beats stop the container
 * and start nothing, so a missed delete stops the container bill. Required, an
 * ISO time with Z or an offset, at most seven days after `now`. A past time is
 * valid: it means stop.
 */
export function endAt(env, now) {
  const text = env?.END_AT;
  if (!given(text)) throw new Error("missing: END_AT");
  const ms = Date.parse(text);
  // A time zone is required (Z or ±hh:mm): a bare local time is not read as UTC.
  const withZone = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,3})?)?(Z|[+-][0-9]{2}:[0-9]{2})$/;
  if (typeof text !== "string" || !withZone.test(text) || !Number.isFinite(ms)) {
    throw new Error("refused: END_AT must be an ISO time");
  }
  if (ms > now + MAX_END_AHEAD_MS) throw new Error("refused: END_AT is more than 7 days ahead");
  return ms;
}

/**
 * Beats in [from, to] (both minutes included). A restart is a change of
 * boot_id between two answered beats; a missed minute has no answered beat,
 * either because no row was written (the trigger or the Durable Object did not
 * run) or because the container did not answer.
 */
export function summarizeBeats(rows, { from, to }) {
  const start = minuteOf(from);
  const end = minuteOf(to);
  if (end < start) throw new RangeError("the window must end after it starts");
  const expected = (end - start) / MINUTE_MS + 1;

  const byMinute = new Map();
  for (const row of rows) {
    const minute = minuteOf(row.minute);
    if (minute < start || minute > end) continue;
    const seen = byMinute.get(minute);
    if (!seen || (!seen.ok && row.ok)) byMinute.set(minute, { ...row, minute });
  }
  const inWindow = [...byMinute.values()].sort((a, b) => a.minute - b.minute);
  const answered = inWindow.filter((r) => r.ok);
  const failed = inWindow.length - answered.length;

  const boots = [];
  let restarts = 0;
  for (const row of answered) {
    const last = boots.at(-1);
    if (last && last.boot_id === row.boot_id) {
      last.last_minute = iso(row.minute);
      last.beats += 1;
      continue;
    }
    if (last) restarts += 1;
    boots.push({
      boot_id: row.boot_id,
      started_at: row.started_at,
      location: row.location,
      first_minute: iso(row.minute),
      last_minute: iso(row.minute),
      beats: 1,
    });
  }

  const answeredMinutes = new Set(answered.map((r) => r.minute));
  const missedMinutes = [];
  let missed = 0;
  for (let m = start; m <= end; m += MINUTE_MS) {
    if (answeredMinutes.has(m)) continue;
    missed += 1;
    if (missedMinutes.length < MISSED_LIST_CAP) missedMinutes.push(iso(m));
  }

  return {
    from: iso(start),
    to: iso(end),
    expected,
    ok: answered.length,
    missed,
    no_row: expected - inWindow.length,
    failed,
    restarts,
    started_by_beat: answered.filter((r) => r.started_now).length,
    boots,
    missed_minutes: missedMinutes,
    missed_minutes_truncated: missed > missedMinutes.length,
  };
}

/** Nearest-rank median, the same rule as the probe's percentiles. */
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(1, Math.ceil(sorted.length / 2)) - 1];
}

/**
 * Probe runs per label: the spread of p50 across runs, the worst p95 and
 * maximum. A target that errored (a DNS failure, for example) has no numbers:
 * it is counted in `errors` for its label, and its run counts as failed.
 */
export function summarizeProbes(runs) {
  const locations = [];
  const byLabel = {};
  let failedRuns = 0;
  for (const run of runs) {
    const results = run.results ?? [];
    if (run.error || results.some((r) => r.error)) failedRuns += 1;
    if (run.location && !locations.includes(run.location)) locations.push(run.location);
    for (const r of results) {
      const acc = (byLabel[r.label] ??= {
        runs: 0,
        errors: 0,
        p50: [],
        p95: [],
        max: [],
        samples: 0,
        failures: 0,
      });
      if (r.error) {
        acc.errors += 1;
        continue;
      }
      acc.runs += 1;
      acc.samples += r.samples ?? 0;
      acc.failures += r.failures ?? 0;
      if (r.p50_ms != null) acc.p50.push(r.p50_ms);
      if (r.p95_ms != null) acc.p95.push(r.p95_ms);
      if (r.max_ms != null) acc.max.push(r.max_ms);
    }
  }
  const out = {};
  for (const [label, acc] of Object.entries(byLabel)) {
    out[label] = {
      runs: acc.runs,
      errors: acc.errors,
      samples: acc.samples,
      failures: acc.failures,
      p50_min_ms: acc.p50.length ? Math.min(...acc.p50) : null,
      p50_median_ms: acc.p50.length ? median(acc.p50) : null,
      p50_max_ms: acc.p50.length ? Math.max(...acc.p50) : null,
      p95_max_ms: acc.p95.length ? Math.max(...acc.p95) : null,
      max_ms: acc.max.length ? Math.max(...acc.max) : null,
    };
  }
  return { runs: runs.length, failed_runs: failedRuns, locations, by_label: out };
}
