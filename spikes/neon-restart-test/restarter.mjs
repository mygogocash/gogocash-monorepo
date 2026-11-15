#!/usr/bin/env node
/**
 * The restarter of the restart test (Neon move, Stage 0, S0.3, #6342).
 *
 * Calls Neon's "Restart compute endpoint" API
 * (POST https://console.neon.tech/api/v2/projects/{project_id}/endpoints/{endpoint_id}/restart)
 * 50 times, at random points 20 to 60 seconds apart, while writer.mjs runs.
 * Neon restarts only an active compute, and answers 423 Locked while another
 * operation runs, so before each call it polls the endpoint until
 * `current_state` is `active` with no `pending_state`, and the project's
 * operations until none is unfinished. Only a 200 counts toward the 50; every
 * response code is recorded. After a 200 it follows the operations the call
 * started (the trial run saw six: start_compute, prewarm_replica,
 * suspend_compute, promote_replica, start_compute, suspend_compute) until
 * they end.
 *
 * Reads NEON_API_KEY, NEON_PROJECT_ID and NEON_ENDPOINT_ID, takes --label
 * <name> (and --restarts <n> for a short trial; the checker still asks for
 * 50). Refuses the `gogocash` project before any call. Prints labels and
 * numbers only, never the key and never a response body. Writes
 * out/<label>-restarter.json (ignored by git).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

import {
  OUT_DIR,
  errorLabel,
  outFile,
  preflight,
  print,
  projectGuard,
  readLabel,
  summarize,
} from "./common.mjs";

export const RESTART_TARGET = 50;
export const GAP_MIN_MS = 20_000;
export const GAP_MAX_MS = 60_000;
export const API_BASE = "https://console.neon.tech/api/v2";

const ENDPOINT_ID_PATTERN = /^ep-[a-z0-9-]{1,57}$/;
const OPERATION_ID_PATTERN = /^[0-9a-f-]{36}$/;
/** Neon's OperationStatus values that end an operation. */
const TERMINAL = new Set([
  "finished",
  "skipped",
  "failed",
  "error",
  "cancelled",
]);
/** "The successful terminal statuses are `finished` and `skipped`" (Neon, System operations). */
const SUCCEEDED = new Set(["finished", "skipped"]);

/** A whole number of milliseconds from 20,000 to 60,000. */
export function randomGapMs(rng = Math.random) {
  return GAP_MIN_MS + Math.floor(rng() * (GAP_MAX_MS - GAP_MIN_MS + 1));
}

/**
 * Ready for a restart: the compute is active with no transition in progress,
 * and no operation in the project is unfinished (an unknown status counts as
 * unfinished).
 */
export function isReady(endpointBody, operationsBody) {
  const endpoint = endpointBody?.endpoint;
  if (
    !endpoint ||
    endpoint.current_state !== "active" ||
    endpoint.pending_state
  )
    return false;
  const operations = operationsBody?.operations;
  if (!Array.isArray(operations)) return false;
  return operations.every((op) => TERMINAL.has(op?.status));
}

/** 200 counts. 423 (locked), 429 and 5xx are tried again. Anything else stops the run. */
export function classifyStatus(status) {
  if (status === 200) return "accepted";
  if (status === 423 || status === 429 || status >= 500) return "retry";
  return "fatal";
}

/** Neon's error `code` as a label; never its message. */
function codeLabel(body) {
  const code = body?.code;
  return typeof code === "string" && /^[A-Za-z0-9_]{1,40}$/.test(code)
    ? code
    : null;
}

/**
 * The four Neon calls the restarter makes, bound to one project and one
 * compute. Throws "refused: ..." for the gogocash project or a malformed id.
 * The key goes into the Authorization header and nowhere else.
 */
export function neonApi({
  key,
  projectId,
  endpointId,
  fetch = globalThis.fetch,
  timeoutMs = 30_000,
}) {
  const guard = projectGuard(projectId);
  if (!guard.ok) throw new Error(guard.reason);
  if (typeof endpointId !== "string" || !ENDPOINT_ID_PATTERN.test(endpointId)) {
    throw new Error("refused: NEON_ENDPOINT_ID is not an endpoint id");
  }
  const project = `${API_BASE}/projects/${projectId}`;
  async function request(method, url) {
    const res = await fetch(url, {
      method,
      headers: { accept: "application/json", authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { status: res.status, body };
  }
  return {
    getEndpoint: () => request("GET", `${project}/endpoints/${endpointId}`),
    listOperations: () => request("GET", `${project}/operations?limit=20`),
    restart: () =>
      request("POST", `${project}/endpoints/${endpointId}/restart`),
    getOperation: (id) => {
      if (typeof id !== "string" || !OPERATION_ID_PATTERN.test(id)) {
        return Promise.resolve({ status: 0, body: null });
      }
      return request("GET", `${project}/operations/${id}`);
    },
  };
}

/** A call that threw (network, timeout) becomes status 0. */
async function safe(call) {
  try {
    return await call();
  } catch (error) {
    return { status: 0, body: null, error: errorLabel(error) };
  }
}

/** Follows the operations a restart started until each one ends, or the time runs out. */
async function followOperations(
  api,
  operations,
  { sleep, now, pollMs, timeoutMs, startedAt },
) {
  const pending = new Map(
    (Array.isArray(operations) ? operations : [])
      .filter((op) => typeof op?.id === "string")
      .map((op) => [
        op.id,
        { action: op.action ?? null, status: op.status ?? null, totalMs: null },
      ]),
  );
  while ([...pending.values()].some((op) => !TERMINAL.has(op.status))) {
    if (now() - startedAt >= timeoutMs) break;
    await sleep(pollMs);
    for (const [id, op] of pending) {
      if (TERMINAL.has(op.status)) continue;
      const res = await safe(() => api.getOperation(id));
      const fresh = res.status === 200 ? res.body?.operation : null;
      if (fresh) {
        op.status = typeof fresh.status === "string" ? fresh.status : op.status;
        op.totalMs = Number.isFinite(fresh.total_duration_ms)
          ? fresh.total_duration_ms
          : op.totalMs;
      }
    }
  }
  const ops = [...pending.values()];
  return {
    count: ops.length,
    all_succeeded:
      ops.length > 0 && ops.every((op) => SUCCEEDED.has(op.status)),
    ended_ms: Math.round(now() - startedAt),
    statuses: ops.map((op) => [op.action, op.status, op.totalMs]),
  };
}

/**
 * The restart loop, with the API, clock and randomness injected. Waits a
 * random 20 to 60 s from the last accepted restart, then until the compute is
 * ready, then calls restart. A retryable refusal waits 2 s and checks again.
 * A restart call with no answer (status 0: network error or timeout) is
 * recorded and not counted. Neon warns that such a POST may still have been
 * processed, so it may have restarted the compute uncounted; the status counts
 * show whether that happened at all.
 */
export async function runRestarts({
  api,
  target = RESTART_TARGET,
  sleep,
  now,
  rng = Math.random,
  pollMs = 1_000,
  readyTimeoutMs = 300_000,
  opsTimeoutMs = 120_000,
  maxAttempts = target * 4,
  shouldStop = () => false,
  log = () => {},
}) {
  const attempts = [];
  const statusCounts = {};
  let accepted = 0;
  let lastAcceptedAt = null;
  let stopReason = "target_reached";
  let plannedGapMs = randomGapMs(rng);
  let nextAt = now() + plannedGapMs;

  while (accepted < target) {
    if (shouldStop()) {
      stopReason = "stopped";
      break;
    }
    if (attempts.length >= maxAttempts) {
      stopReason = "too_many_attempts";
      break;
    }
    const wait = nextAt - now();
    if (wait > 0) await sleep(wait);

    const readyFrom = now();
    let ready = false;
    let polls = 0;
    let pollFatal = null;
    for (;;) {
      const [endpoint, operations] = await Promise.all([
        safe(() => api.getEndpoint()),
        safe(() => api.listOperations()),
      ]);
      polls += 1;
      if (
        endpoint.status === 200 &&
        operations.status === 200 &&
        isReady(endpoint.body, operations.body)
      ) {
        ready = true;
        break;
      }
      for (const res of [endpoint, operations]) {
        if (
          res.status !== 0 &&
          res.status !== 200 &&
          classifyStatus(res.status) === "fatal"
        ) {
          pollFatal = res.status;
        }
      }
      if (pollFatal !== null || now() - readyFrom >= readyTimeoutMs) break;
      await sleep(pollMs);
    }
    if (pollFatal !== null) {
      stopReason = "fatal_status";
      statusCounts[`poll_${pollFatal}`] =
        (statusCounts[`poll_${pollFatal}`] ?? 0) + 1;
      break;
    }
    if (!ready) {
      stopReason = "not_ready";
      break;
    }

    const at = now();
    const res = await safe(() => api.restart());
    const kind = res.status === 0 ? "retry" : classifyStatus(res.status);
    statusCounts[res.status] = (statusCounts[res.status] ?? 0) + 1;
    const attempt = {
      n: attempts.length + 1,
      at: Math.round(at),
      status: res.status,
      accepted: kind === "accepted",
      ready_wait_ms: Math.round(at - readyFrom),
      ready_polls: polls,
      http_ms: Math.round(now() - at),
      planned_gap_ms: plannedGapMs,
      since_last_accepted_ms:
        lastAcceptedAt === null ? null : Math.round(at - lastAcceptedAt),
      error:
        res.status === 0
          ? (res.error ?? "error")
          : kind === "accepted"
            ? null
            : codeLabel(res.body),
    };
    attempts.push(attempt);
    if (kind === "accepted") {
      accepted += 1;
      lastAcceptedAt = at;
      attempt.accepted_n = accepted;
      attempt.ops = await followOperations(api, res.body?.operations, {
        sleep,
        now,
        pollMs,
        timeoutMs: opsTimeoutMs,
        startedAt: at,
      });
      plannedGapMs = randomGapMs(rng);
      nextAt = at + plannedGapMs;
    } else if (kind === "retry") {
      nextAt = now() + 2_000;
    } else {
      stopReason = "fatal_status";
      log(attempt);
      break;
    }
    log(attempt);
  }

  const acceptedAttempts = attempts.filter((a) => a.accepted);
  return {
    target,
    accepted,
    attempts,
    statusCounts,
    stopReason,
    firstAt: acceptedAttempts.length ? acceptedAttempts[0].at : null,
    lastAt: acceptedAttempts.length
      ? acceptedAttempts[acceptedAttempts.length - 1].at
      : null,
  };
}

const now = () => performance.timeOrigin + performance.now();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readRestarts(argv) {
  const i = argv.indexOf("--restarts");
  if (i < 0) return RESTART_TARGET;
  const n = Number(argv[i + 1]);
  return Number.isInteger(n) && n >= 1 && n <= RESTART_TARGET ? n : null;
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const refused = preflight(
    ["NEON_API_KEY", "NEON_PROJECT_ID", "NEON_ENDPOINT_ID"],
    argv,
    env,
  );
  if (refused !== null) return refused;
  const label = readLabel(argv);
  const target = readRestarts(argv);
  if (target === null) {
    console.error(`usage: --restarts <1 to ${RESTART_TARGET}>`);
    return 2;
  }
  let api;
  try {
    api = neonApi({
      key: env.NEON_API_KEY,
      projectId: env.NEON_PROJECT_ID,
      endpointId: env.NEON_ENDPOINT_ID,
    });
  } catch (error) {
    console.error(
      error.message.startsWith("refused") ? error.message : "refused",
    );
    return 2;
  }

  // The compute must be the one named, in the project named.
  const first = await safe(() => api.getEndpoint());
  const endpoint = first.body?.endpoint;
  const matches =
    first.status === 200 &&
    endpoint?.project_id === env.NEON_PROJECT_ID &&
    endpoint?.id === env.NEON_ENDPOINT_ID;
  print({
    label: "endpoint",
    status: first.status,
    matches,
    current_state:
      typeof endpoint?.current_state === "string"
        ? endpoint.current_state
        : null,
    type: typeof endpoint?.type === "string" ? endpoint.type : null,
    error: first.error ?? null,
  });
  if (!matches) return 1;

  let stop = false;
  process.on("SIGTERM", () => {
    stop = true;
  });
  process.on("SIGINT", () => {
    stop = true;
  });

  const startedAt = now();
  const result = await runRestarts({
    api,
    target,
    sleep,
    now,
    shouldStop: () => stop,
    log: (a) =>
      print({
        label: "restart",
        n: a.n,
        accepted_n: a.accepted_n ?? null,
        status: a.status,
        error: a.error,
        ready_wait_ms: a.ready_wait_ms,
        since_last_accepted_ms: a.since_last_accepted_ms,
        ops_ended_ms: a.ops?.ended_ms ?? null,
        ops_all_succeeded: a.ops?.all_succeeded ?? null,
      }),
  });
  const stoppedAt = now();
  const acceptedAttempts = result.attempts.filter((a) => a.accepted);
  const gaps = acceptedAttempts.slice(1).map((a) => a.since_last_accepted_ms);
  const opsEnded = acceptedAttempts
    .map((a) => a.ops?.ended_ms)
    .filter(Number.isFinite);
  const summary = {
    label,
    started_at: Math.round(startedAt),
    stopped_at: Math.round(stoppedAt),
    target,
    accepted: result.accepted,
    requests: result.attempts.length,
    status_counts: result.statusCounts,
    stop_reason: result.stopReason,
    first_accepted_at: result.firstAt,
    last_accepted_at: result.lastAt,
    gap_between_accepted: summarize(gaps),
    ready_wait: summarize(result.attempts.map((a) => a.ready_wait_ms)),
    operations_ended: summarize(opsEnded),
    operations_all_succeeded: acceptedAttempts.filter(
      (a) => a.ops?.all_succeeded,
    ).length,
    attempts: result.attempts,
  };
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(
    outFile(label, "restarter.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  const { attempts: _a, ...short } = summary;
  print({ ...short, label: "restarter_done", run: label });
  return result.accepted === target ? 0 : 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = await main();
}
