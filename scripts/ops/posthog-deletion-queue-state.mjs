#!/usr/bin/env node
/**
 * posthog-deletion-queue-state: READ-ONLY, COUNTS-ONLY report of one MongoDB
 * collection, posthog_person_deletions (#6645). It holds one row per erased
 * member whose deletion was asked of the analytics provider. This script says
 * whether those requests are waiting, done or failed. Its safety design is the
 * one of scripts/ops/usage-census.mjs, which passed security review.
 *
 * SAFETY
 *  - All database access goes through ONE wrapper, readOnlyDb, that exposes one
 *    read: a fixed aggregation over the one collection. The pipeline is built
 *    inside the script from a clock value, never from input. A test parses this
 *    file and checks that the raw handles are used only inside the wrapper. The
 *    real proof is the run as a user that holds only the `read` role, and the
 *    runbook requires such a user. The script does not probe the role at run
 *    time (the census script does not either); it says so on stderr.
 *  - The pipeline projects away every identifying field before it groups: only
 *    the status (mapped to a fixed list), booleans, attempts and two dates
 *    survive. It prints counts, statuses from a fixed list and ages in whole
 *    days. There is no per-row output and no verbose mode. It never prints the
 *    connection string, its user or its password.
 *  - The connection string comes from MONGO_URI, never argv. The run refuses to
 *    start unless --confirm-target=<hosts>/<database> matches it. A
 *    mongodb+srv:// string is refused: its hosts come from DNS.
 *  - The query has maxTimeMS and the client has a socket timeout backstop.
 *
 * An agent never runs this against production. A person does (the gate
 * machine), on the founder's go, with a read-only user. See
 * docs/runbooks/posthog-deletion-queue-state.md.
 *
 * USAGE
 *   read -rs MONGO_URI && export MONGO_URI   (bash or zsh; nothing is echoed)
 *   node scripts/ops/posthog-deletion-queue-state.mjs --confirm-target=<hosts>/<database>
 *   unset MONGO_URI
 *   Never type the connection string on a command line.
 *   --max-time-ms=<n> changes the query limit (default 20000).
 */
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { MongoClient } from "mongodb";

// The drivers' own parsers/clients resolved from repo/API manifests.
const { ConnectionString } = createRequire(import.meta.url)(
  "mongodb-connection-string-url",
);
const { Client: PgClient } = createRequire(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../apps/api/package.json",
  ),
)("pg");

const FLAG = "--confirm-target=";
const DAY_MS = 86_400_000;
const DEFAULT_MAX_TIME_MS = 20_000;
const RUNBOOK = "See docs/runbooks/posthog-deletion-queue-state.md.";
const COLLECTION = "posthog_person_deletions";
const STATUSES = ["pending", "leased", "completed", "failed", "suppressed"];
const OTHER = "other";
const ATTEMPTS_LIMIT = 8;

export class UsageError extends Error {}

export function resolveDataStore(env = process.env) {
  const raw = String(env.DATA_STORE ?? "")
    .trim()
    .toLowerCase();
  if (!raw || raw === "mongo") return "mongo";
  if (raw === "postgres") return "postgres";
  throw new UsageError(`DATA_STORE must be "mongo" or "postgres". ${RUNBOOK}`);
}

/**
 * Canonical hosts: lower case, no trailing dot, default port made explicit, as a
 * sorted set (order and repeats do not matter). Returns null on a bad host.
 */
function canonicalHosts(list, defaultPort = "27017") {
  const out = new Set();
  for (const entry of list) {
    const m = /^(\[[^\]]+\]|[^:[\]]+)(?::(\d{1,5}))?$/.exec(entry.trim());
    if (!m) return null;
    if (m[2] !== undefined && (Number(m[2]) < 1 || Number(m[2]) > 65535))
      return null;
    const host = m[1].toLowerCase().replace(/\.$/, "");
    if (!host) return null;
    out.add(`${host}:${m[2] ?? defaultPort}`);
  }
  return out.size ? [...out].sort() : null;
}

const WEAK_TLS_OPTIONS = new Set([
  "tlsinsecure",
  "tlsallowinvalidcertificates",
  "tlsallowinvalidhostnames",
]);
const WEAK_PG_SSLMODES = new Set(["disable", "allow", "prefer"]);

/**
 * Seed hosts and database of the connection string, by the driver's parser.
 * Every refusal is a fixed sentence: nothing of the input is ever echoed.
 */
function describeTarget(uri) {
  let parsed;
  try {
    parsed = new ConnectionString(String(uri ?? ""));
  } catch {
    throw new UsageError(
      `MONGO_URI is not a valid mongodb:// connection string. ${RUNBOOK}`,
    );
  }
  if (parsed.isSRV)
    throw new UsageError(
      `mongodb+srv:// is refused because its hosts come from DNS. Use the standard mongodb:// string that lists the hosts. ${RUNBOOK}`,
    );
  // An option that switches off a certificate or host name check is refused:
  // the read would then trust whatever answers on that address.
  for (const [name, value] of parsed.searchParams) {
    if (
      WEAK_TLS_OPTIONS.has(String(name).toLowerCase()) &&
      String(value).toLowerCase() !== "false"
    )
      throw new UsageError(
        `The connection string switches off a TLS check. Remove that option. ${RUNBOOK}`,
      );
  }
  let database = "";
  try {
    database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  } catch {
    // Left empty: refused below.
  }
  const hosts = canonicalHosts(parsed.hosts);
  if (!hosts)
    throw new UsageError(
      `MONGO_URI is not a valid mongodb:// connection string. ${RUNBOOK}`,
    );
  if (!database)
    throw new UsageError(
      `The connection string does not name its database. ${RUNBOOK}`,
    );
  return { hosts, database };
}

/** The typed target, `host[:port],...[/database]`, in the same canonical form. */
function describeConfirm(text, defaultPort = "27017") {
  const at = String(text ?? "").indexOf("/");
  if (at < 0) return null;
  const hosts = canonicalHosts(text.slice(0, at).split(","), defaultPort);
  return hosts ? { hosts, database: text.slice(at + 1) } : null;
}

function describePgTarget(uri) {
  const trimmed = String(uri ?? "").trim();
  if (!/^postgres(?:ql)?:\/\//i.test(trimmed)) {
    throw new UsageError(
      `POSTGRES_URL is not a valid postgres:// connection string. ${RUNBOOK}`,
    );
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new UsageError(
      `POSTGRES_URL is not a valid postgres:// connection string. ${RUNBOOK}`,
    );
  }
  for (const [name, value] of parsed.searchParams) {
    const lowerName = String(name).toLowerCase();
    const lowerVal = String(value).trim().toLowerCase();
    if (lowerName === "sslmode" && WEAK_PG_SSLMODES.has(lowerVal)) {
      throw new UsageError(
        `The connection string switches off or weakens TLS. Remove that option. ${RUNBOOK}`,
      );
    }
    if (
      lowerName === "sslrejectunauthorized" &&
      (lowerVal === "false" || lowerVal === "0")
    ) {
      throw new UsageError(
        `The connection string switches off a TLS check. Remove that option. ${RUNBOOK}`,
      );
    }
  }
  let database = "";
  try {
    database = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
  } catch {
    // Left empty: refused below.
  }
  const hosts = parsed.hostname
    ? canonicalHosts(
        [`${parsed.hostname}${parsed.port ? `:${parsed.port}` : ""}`],
        "5432",
      )
    : null;
  if (!hosts)
    throw new UsageError(
      `POSTGRES_URL is not a valid postgres:// connection string. ${RUNBOOK}`,
    );
  if (!database)
    throw new UsageError(
      `The connection string does not name its database. ${RUNBOOK}`,
    );
  return { hosts, database };
}

export function parseArgs(argv) {
  const out = { maxTimeMs: DEFAULT_MAX_TIME_MS, confirm: null };
  for (const arg of argv) {
    if (arg.startsWith(FLAG)) out.confirm = arg.slice(FLAG.length).trim();
    else if (arg.startsWith("--max-time-ms=")) {
      const n = Number(arg.slice("--max-time-ms=".length));
      if (!Number.isInteger(n) || n < 1)
        throw new UsageError(
          "--max-time-ms needs a whole number of at least 1.",
        );
      out.maxTimeMs = n;
    } else
      throw new UsageError(
        `Unknown argument. Allowed: ${FLAG}<hosts>/<database>, --max-time-ms=<n>. ${RUNBOOK}`,
      );
  }
  return out;
}

/**
 * The connection string's target, if --confirm-target names the same seed
 * hosts (as a set) and the same database. Refusals are fixed sentences.
 */
export function requireConfirmedTarget(uri, confirm) {
  const target = describeTarget(uri);
  if (!confirm)
    throw new UsageError(
      `${FLAG}<hosts>/<database> is required. Type it from your own records. ${RUNBOOK}`,
    );
  const typed = describeConfirm(confirm);
  if (
    !typed ||
    typed.database !== target.database ||
    typed.hosts.join(",") !== target.hosts.join(",")
  )
    throw new UsageError(
      `--confirm-target does not match the connection string. Type it from your own records. ${RUNBOOK}`,
    );
  return target;
}

export function requireConfirmedPgTarget(uri, confirm) {
  const target = describePgTarget(uri);
  if (!confirm)
    throw new UsageError(
      `${FLAG}<hosts>/<database> is required. Type it from your own records. ${RUNBOOK}`,
    );
  const typed = describeConfirm(confirm, "5432");
  if (
    !typed ||
    typed.database !== target.database ||
    typed.hosts.join(",") !== target.hosts.join(",")
  )
    throw new UsageError(
      `--confirm-target does not match the connection string. Type it from your own records. ${RUNBOOK}`,
    );
  return target;
}

const isDate = (field) => ({ $eq: [{ $type: field }, "date"] });
const orNull = (field) => ({ $cond: [isDate(field), field, null] });

/**
 * The one aggregation. Stage 1 keeps only a status bucket from the fixed list,
 * booleans, a number and two dates: no id, no identifier, no text survives.
 * Stage 2 groups by (bucket, request sent, has requested_at). The cut dates are
 * computed from `now` here, so "older than N days" means strictly more.
 */
export function buildPipeline(now) {
  const cutoff = (days) => new Date(now.getTime() - days * DAY_MS);
  const before = (field, days) => ({
    $sum: {
      $cond: [
        { $and: [{ $ne: [field, null] }, { $lt: [field, cutoff(days)] }] },
        1,
        0,
      ],
    },
  });
  return [
    {
      $project: {
        _id: 0,
        bucket: {
          $cond: [{ $in: ["$status", STATUSES] }, "$status", OTHER],
        },
        sent: {
          $and: [
            { $eq: [{ $type: "$vendor_job_id" }, "string"] },
            { $ne: ["$vendor_job_id", ""] },
          ],
        },
        attempts: {
          $cond: [{ $isNumber: "$attempts" }, "$attempts", 0],
        },
        requested: orNull("$requested_at"),
        completed: orNull("$completed_at"),
      },
    },
    {
      $group: {
        _id: {
          bucket: "$bucket",
          sent: "$sent",
          hasRequested: { $ne: ["$requested", null] },
        },
        n: { $sum: 1 },
        maxAttempts: { $max: "$attempts" },
        atLeastLimit: {
          $sum: { $cond: [{ $gte: ["$attempts", ATTEMPTS_LIMIT] }, 1, 0] },
        },
        oldestRequested: { $min: "$requested" },
        newestRequested: { $max: "$requested" },
        oldestCompleted: { $min: "$completed" },
        newestCompleted: { $max: "$completed" },
        olderThan7: before("$requested", 7),
        olderThan14: before("$requested", 14),
      },
    },
  ];
}

/**
 * The ONLY code that touches the database. It receives the raw database handle
 * and exposes one read, a fixed aggregation with maxTimeMS. Nothing else.
 */
export function readOnlyDb(rawDb, maxTimeMs) {
  return {
    async queueGroups(now) {
      return rawDb
        .collection(COLLECTION)
        .aggregate(buildPipeline(now), { maxTimeMS: maxTimeMs })
        .toArray();
    },
  };
}

export function buildPgQueueQuery(now) {
  const cutoff = (days) => new Date(now.getTime() - days * DAY_MS);
  return {
    sql: [
      "SELECT",
      "  CASE WHEN status = ANY($1::text[]) THEN status ELSE $2 END AS bucket,",
      "  (vendor_job_id IS NOT NULL AND vendor_job_id <> '') AS sent,",
      "  (requested_at IS NOT NULL) AS has_requested,",
      "  COUNT(*)::int AS n,",
      "  COALESCE(MAX(GREATEST(attempts, 0)), 0)::int AS max_attempts,",
      "  COALESCE(SUM(CASE WHEN attempts >= $3 THEN 1 ELSE 0 END), 0)::int AS at_least_limit,",
      "  MIN(requested_at) AS oldest_requested,",
      "  MAX(requested_at) AS newest_requested,",
      "  MIN(completed_at) AS oldest_completed,",
      "  MAX(completed_at) AS newest_completed,",
      "  COALESCE(SUM(CASE WHEN requested_at IS NOT NULL AND requested_at < $4 THEN 1 ELSE 0 END), 0)::int AS older_than_7,",
      "  COALESCE(SUM(CASE WHEN requested_at IS NOT NULL AND requested_at < $5 THEN 1 ELSE 0 END), 0)::int AS older_than_14",
      `FROM ${COLLECTION}`,
      "GROUP BY 1, 2, 3",
    ].join("\n"),
    params: [STATUSES, OTHER, ATTEMPTS_LIMIT, cutoff(7), cutoff(14)],
  };
}

/**
 * The ONLY code that touches PostgreSQL. It wraps a single fixed GROUP BY read
 * inside a READ ONLY transaction with local statement_timeout.
 */
export function readOnlyPgDb(rawPgClient, maxTimeMs) {
  const timeoutMs = Math.max(
    1,
    Math.trunc(Number(maxTimeMs) || DEFAULT_MAX_TIME_MS),
  );
  return {
    async queueGroups(now) {
      const { sql, params } = buildPgQueueQuery(now);
      await rawPgClient.query("BEGIN TRANSACTION READ ONLY");
      try {
        await rawPgClient.query(
          `SET LOCAL statement_timeout = '${timeoutMs}ms'`,
        );
        const result = await rawPgClient.query(sql, params);
        await rawPgClient.query("COMMIT");
        return result.rows.map((r) => ({
          _id: {
            bucket: r.bucket,
            sent: r.sent === true,
            hasRequested: r.has_requested === true,
          },
          n: Number(r.n),
          maxAttempts: Number(r.max_attempts ?? 0),
          atLeastLimit: Number(r.at_least_limit ?? 0),
          oldestRequested: r.oldest_requested ?? null,
          newestRequested: r.newest_requested ?? null,
          oldestCompleted: r.oldest_completed ?? null,
          newestCompleted: r.newest_completed ?? null,
          olderThan7: Number(r.older_than_7 ?? 0),
          olderThan14: Number(r.older_than_14 ?? 0),
        }));
      } catch (error) {
        await rawPgClient.query("ROLLBACK").catch(() => {});
        throw error;
      }
    },
  };
}

const wholeDays = (from, now) =>
  from instanceof Date
    ? Math.max(0, Math.floor((now.getTime() - from.getTime()) / DAY_MS))
    : null;
const earliest = (dates) =>
  dates.length ? new Date(Math.min(...dates.map((d) => d.getTime()))) : null;
const latest = (dates) =>
  dates.length ? new Date(Math.max(...dates.map((d) => d.getTime()))) : null;
const present = (list) => list.filter((d) => d instanceof Date);

/** The report from the grouped rows. Built from a fixed allow-list of keys. */
export function summarize(groups, now) {
  const rows = groups.map((g) => ({
    bucket: g._id.bucket,
    sent: g._id.sent === true,
    hasRequested: g._id.hasRequested === true,
    n: g.n,
    maxAttempts: g.maxAttempts ?? 0,
    atLeastLimit: g.atLeastLimit ?? 0,
    oldestRequested: g.oldestRequested,
    newestRequested: g.newestRequested,
    oldestCompleted: g.oldestCompleted,
    newestCompleted: g.newestCompleted,
    olderThan7: g.olderThan7 ?? 0,
    olderThan14: g.olderThan14 ?? 0,
  }));
  const of = (buckets) => rows.filter((r) => buckets.includes(r.bucket));
  const sum = (list, key) => list.reduce((a, r) => a + r[key], 0);
  const count = (list, pick) => sum(list.filter(pick), "n");

  const byStatus = Object.fromEntries(
    [...STATUSES, OTHER].map((s) => [s, sum(of([s]), "n")]),
  );
  const waiting = of(["pending", "leased"]);
  const failed = of(["failed"]);
  const done = of(["suppressed", "completed"]);
  return {
    collection: COLLECTION,
    generated_at: now.toISOString(),
    total: sum(rows, "n"),
    by_status: byStatus,
    waiting: {
      count: sum(waiting, "n"),
      oldest_requested_age_days: wholeDays(
        earliest(present(waiting.map((r) => r.oldestRequested))),
        now,
      ),
      newest_requested_age_days: wholeDays(
        latest(present(waiting.map((r) => r.newestRequested))),
        now,
      ),
      older_than_14_days: sum(waiting, "olderThan14"),
      older_than_7_days: sum(waiting, "olderThan7"),
      request_sent: count(waiting, (r) => r.sent),
      request_never_sent: count(waiting, (r) => !r.sent),
      max_attempts: waiting.reduce((a, r) => Math.max(a, r.maxAttempts), 0),
      with_attempts_at_least_8: sum(waiting, "atLeastLimit"),
    },
    failed: {
      count: sum(failed, "n"),
      oldest_requested_age_days: wholeDays(
        earliest(present(failed.map((r) => r.oldestRequested))),
        now,
      ),
    },
    done: {
      count: sum(done, "n"),
      request_sent: count(done, (r) => r.sent),
      request_never_sent: count(done, (r) => !r.sent),
      oldest_completed_age_days: wholeDays(
        earliest(present(done.map((r) => r.oldestCompleted))),
        now,
      ),
      newest_completed_age_days: wholeDays(
        latest(present(done.map((r) => r.newestCompleted))),
        now,
      ),
    },
    rows_without_requested_at: count(rows, (r) => !r.hasRequested),
  };
}

const flatten = (prefix, value) =>
  value !== null && typeof value === "object"
    ? Object.entries(value).flatMap(([k, v]) =>
        flatten(prefix ? `${prefix}.${k}` : k, v),
      )
    : [[prefix, value]];

/** A short table and the same data as one JSON block. */
function renderReport(report) {
  const lines = [
    `# State of ${report.collection} at ${report.generated_at}`,
    "",
    "Counts only. Ages are whole days, rounded down. No row, id or text is printed.",
    "",
    "| Key | Value |",
    "| --- | --- |",
    ...flatten("", report).map(([k, v]) => `| ${k} | ${v ?? "none"} |`),
    "",
    "```json",
    JSON.stringify(report, null, 2),
    "```",
    "",
  ];
  return lines.join("\n");
}

/** The whole run on a readOnlyDb. One bounded read. */
export async function runQueueState(ro, { now = new Date() } = {}) {
  return renderReport(summarize(await ro.queueGroups(now), now));
}

const RELIES_ON =
  "This script has no write call, and it relies on the connection user holding only the read role on this one database.";
const RELIES_ON_PG =
  "This script has no write call, runs inside BEGIN TRANSACTION READ ONLY, and relies on the Postgres user holding only SELECT on posthog_person_deletions.";

export async function main(
  argv,
  env = process.env,
  // Resolves when the text has left the process, so a piped run is not cut
  // short by the exit that follows.
  out = (text) => new Promise((resolve) => process.stdout.write(text, resolve)),
  note = (text) => process.stderr.write(text),
) {
  const args = parseArgs(argv);
  const dataStore = resolveDataStore(env);
  if (dataStore === "postgres") {
    requireConfirmedPgTarget(env.POSTGRES_URL ?? "", args.confirm);
    note(`${RELIES_ON_PG}\n`);
    const pgClient = new PgClient({
      connectionString: env.POSTGRES_URL,
      statement_timeout: args.maxTimeMs,
      query_timeout: args.maxTimeMs + 30_000,
      connectionTimeoutMillis: 15_000,
      application_name: "posthog-deletion-queue-state",
    });
    try {
      await pgClient.connect();
      await out(await runQueueState(readOnlyPgDb(pgClient, args.maxTimeMs)));
    } finally {
      await pgClient.end().catch(() => {});
    }
    return;
  }
  const target = requireConfirmedTarget(env.MONGO_URI ?? "", args.confirm);
  note(`${RELIES_ON}\n`);
  const client = new MongoClient(env.MONGO_URI, {
    readPreference: "secondaryPreferred",
    serverSelectionTimeoutMS: 15_000,
    // Backstop above the server-side limit, so a stuck socket still ends.
    socketTimeoutMS: args.maxTimeMs + 30_000,
    appName: "posthog-deletion-queue-state",
  });
  try {
    await client.connect();
    await out(
      await runQueueState(
        readOnlyDb(client.db(target.database), args.maxTimeMs),
      ),
    );
  } finally {
    await client.close().catch(() => {});
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  // An error that escapes every catch would be printed by Node with its
  // message and stack, which can carry the host or the user name. Print the
  // fixed sentence and stop.
  const stray = () => {
    console.error("posthog-deletion-queue-state failed (unexpected).");
    process.exit(1);
  };
  process.on("uncaughtException", stray);
  process.on("unhandledRejection", stray);
  let code = 0;
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    // Never the message: a driver error can carry the host or the user name.
    console.error(
      error instanceof UsageError
        ? error.message
        : `posthog-deletion-queue-state failed (${error?.codeName ?? error?.code ?? error?.name ?? "error"}).`,
    );
    code = error instanceof UsageError ? 2 : 1;
  }
  // Exit at once: nothing may keep a failed run alive.
  process.exit(code);
}
