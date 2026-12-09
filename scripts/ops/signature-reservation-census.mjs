#!/usr/bin/env node
/**
 * Read-only census of MongoDB `withdraws` signature reservations (#6485 Part 1).
 *
 * SAFETY
 *  - All database access passes through ONE wrapper (`readOnlyDb`) exposing
 *    ONLY `aggregate` and `countDocuments` on `withdraws`, with `maxTimeMS` on
 *    every call and `readPreference: "secondaryPreferred"` on the client.
 *  - Requires `--confirm-target=<hosts>/<database>` matching `MONGO_URI` from
 *    env (refuses `mongodb+srv://`, URIs without a database, or URIs on argv).
 *  - Outputs only grouped counts, `amount_total` sums per state/chain,
 *    `openCount`, `oldestOpenAgeMinutes`, `newestReservationCreatedAt` (UTC
 *    day), and `everUsed` — never member/withdraw IDs, `0x` addresses, or
 *    per-member amounts.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { MongoClient } from "mongodb";

import {
  formatScaledDecimal,
  parseExactDecimal,
} from "../migration/mongo-to-pg-copy.mjs";
import { UsageError, requireConfirmedTarget } from "./usage-census.mjs";

export { UsageError, requireConfirmedTarget };

const OPEN_AUTH_STATES = ["issued", "expired_unverified", "executed_unclaimed"];
const DEFAULT_MAX_TIME_MS = 20_000;
const RUNBOOK = "See docs/runbooks/usage-census.md.";

export function parseArgs(argv) {
  const out = {
    dryRun: false,
    maxTimeMs: DEFAULT_MAX_TIME_MS,
    confirm: null,
  };
  for (const arg of argv) {
    if (typeof arg !== "string") {
      throw new UsageError(`Invalid CLI argument. ${RUNBOOK}`);
    }
    if (/mongodb(?:\+srv)?:\/\//i.test(arg)) {
      throw new UsageError(
        `Connection strings must come from MONGO_URI, never CLI arguments. ${RUNBOOK}`,
      );
    }
    if (arg === "--dry-run") {
      out.dryRun = true;
    } else if (arg.startsWith("--confirm-target=")) {
      out.confirm = arg.slice("--confirm-target=".length).trim();
    } else if (arg.startsWith("--max-time-ms=")) {
      const n = Number(arg.slice("--max-time-ms=".length));
      if (!Number.isInteger(n) || n < 1) {
        throw new UsageError(
          `--max-time-ms needs a whole number of at least 1. ${RUNBOOK}`,
        );
      }
      out.maxTimeMs = n;
    } else {
      throw new UsageError(
        `Unknown argument. Allowed: --confirm-target=<hosts>/<database>, --dry-run, --max-time-ms=<n>. ${RUNBOOK}`,
      );
    }
  }
  return out;
}

/**
 * The ONLY code touching the MongoDB database handle. Exposes ONLY
 * `aggregate` and `countDocuments` on `withdraws`, with `maxTimeMS` forced on
 * every operation.
 */
export function readOnlyDb(rawDb, maxTimeMs) {
  const rawColl = rawDb.collection("withdraws");
  return {
    aggregate(pipeline) {
      return rawColl.aggregate(pipeline, { maxTimeMS: maxTimeMs }).toArray();
    },
    countDocuments(filter) {
      return rawColl.countDocuments(filter, { maxTimeMS: maxTimeMs });
    },
  };
}

function formatDecimalValue(raw) {
  if (raw === null || raw === undefined) return "0";
  return formatScaledDecimal(parseExactDecimal(String(raw), "amount_total"), {
    trimTrailingZeros: true,
  });
}

function compareBuckets(a, b) {
  return (
    a.status.localeCompare(b.status) ||
    a.authorization_state.localeCompare(b.authorization_state) ||
    a.chain.localeCompare(b.chain)
  );
}

/**
 * Runs the read-only signature reservation census against `readOnlyDb`.
 */
export async function runSignatureReservationCensus(
  ro,
  { database, maxTimeMs = DEFAULT_MAX_TIME_MS, now = new Date() },
) {
  const baseMatch = { method: "on_chain_signature" };
  const openMatch = {
    method: "on_chain_signature",
    status: "pending",
    authorization_state: { $in: OPEN_AUTH_STATES },
  };

  const totalReservations = await ro.countDocuments(baseMatch);
  const openCount = await ro.countDocuments(openMatch);

  const grouped = await ro.aggregate([
    { $match: baseMatch },
    {
      $group: {
        _id: {
          status: { $ifNull: ["$status", "<null>"] },
          authorization_state: { $ifNull: ["$authorization_state", "<null>"] },
          chain: { $ifNull: ["$chain", "<null>"] },
        },
        count: { $sum: 1 },
        amount_total: {
          $sum: { $toDecimal: { $ifNull: ["$amount_total", 0] } },
        },
      },
    },
  ]);

  const createdExpr = { $ifNull: ["$createdAt", { $toDate: "$_id" }] };
  const [meta] = await ro.aggregate([
    { $match: baseMatch },
    {
      $group: {
        _id: null,
        newestCreatedAt: { $max: createdExpr },
        oldestOpenCreatedAt: {
          $min: {
            $cond: [
              {
                $and: [
                  { $eq: ["$status", "pending"] },
                  { $in: ["$authorization_state", OPEN_AUTH_STATES] },
                ],
              },
              createdExpr,
              null,
            ],
          },
        },
      },
    },
  ]);

  const buckets = grouped
    .map((entry) => ({
      status: String(entry._id?.status ?? "<null>"),
      authorization_state: String(entry._id?.authorization_state ?? "<null>"),
      chain: String(entry._id?.chain ?? "<null>"),
      count: Number(entry.count ?? 0),
      amount_total: formatDecimalValue(entry.amount_total),
    }))
    .sort(compareBuckets);

  const everUsed = totalReservations > 0;
  const newestReservationCreatedAt =
    everUsed && meta?.newestCreatedAt instanceof Date
      ? meta.newestCreatedAt.toISOString().slice(0, 10)
      : everUsed && meta?.newestCreatedAt
        ? new Date(meta.newestCreatedAt).toISOString().slice(0, 10)
        : null;

  const oldestOpenAgeMinutes =
    openCount > 0 && meta?.oldestOpenCreatedAt
      ? Math.max(
          0,
          Math.floor(
            (now.getTime() - new Date(meta.oldestOpenCreatedAt).getTime()) /
              60_000,
          ),
        )
      : null;

  const json = {
    database,
    date: now.toISOString().slice(0, 10),
    maxTimeMs,
    everUsed,
    totalReservations,
    openCount,
    oldestOpenAgeMinutes,
    newestReservationCreatedAt,
    buckets,
  };

  const lines = [
    `# Signature Reservation Census (${database})`,
    "",
    `- **Ever used:** ${everUsed}`,
    `- **Total reservations:** ${totalReservations}`,
    `- **Open reservations:** ${openCount}`,
    `- **Oldest open age (minutes):** ${oldestOpenAgeMinutes === null ? "none" : oldestOpenAgeMinutes}`,
    `- **Newest reservation UTC date:** ${newestReservationCreatedAt ?? "none"}`,
    "",
    "| Status | Authorization State | Chain | Count | Amount Total |",
    "| --- | --- | --- | ---: | ---: |",
    ...buckets.map(
      (b) =>
        `| ${b.status} | ${b.authorization_state} | ${b.chain} | ${b.count} | ${b.amount_total} |`,
    ),
    "",
    "```json",
    JSON.stringify(json, null, 2),
    "```",
    "",
  ];

  return { text: lines.join("\n"), json };
}

const RELIES_ON =
  "This script has no write call, and it relies on the connection user holding only the read role on this one database.";

export async function main(
  argv,
  env = process.env,
  out = (text) => process.stdout.write(text),
) {
  const args = parseArgs(argv);
  const target = requireConfirmedTarget(env.MONGO_URI ?? "", args.confirm);

  if (args.dryRun) {
    out(
      [
        `Dry run on ${target.database}: no DB connection opened (maxTimeMS=${args.maxTimeMs}).`,
        "- countDocuments withdraws { method: 'on_chain_signature' }",
        `- countDocuments withdraws { method: 'on_chain_signature', status: 'pending', authorization_state: { $in: ${JSON.stringify(OPEN_AUTH_STATES)} } }`,
        "- aggregate withdraws grouped by (status, authorization_state, chain) summing amount_total",
        "- aggregate withdraws min(open createdAt) & max(createdAt)",
        "",
      ].join("\n"),
    );
    return;
  }

  out(`${RELIES_ON}\n\n`);
  const client = new MongoClient(env.MONGO_URI, {
    readPreference: "secondaryPreferred",
    serverSelectionTimeoutMS: 15_000,
    socketTimeoutMS: args.maxTimeMs + 30_000,
    appName: "signature-reservation-census",
  });
  try {
    await client.connect();
    const ro = readOnlyDb(client.db(target.database), args.maxTimeMs);
    const { text } = await runSignatureReservationCensus(ro, {
      database: target.database,
      maxTimeMs: args.maxTimeMs,
    });
    out(text);
  } finally {
    await client.close().catch(() => {});
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  let code = 0;
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(
      error instanceof UsageError
        ? error.message
        : `signature-reservation-census failed (${error?.codeName ?? error?.name ?? "error"}).`,
    );
    code = error instanceof UsageError ? 2 : 1;
  }
  process.exit(code);
}
