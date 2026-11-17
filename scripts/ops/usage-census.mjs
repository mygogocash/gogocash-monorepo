#!/usr/bin/env node
/**
 * usage-census: READ-ONLY count of how much each MongoDB collection is used,
 * joined to the module folders of docs/migration/stage-1-modules.rows.jsonl (#6539,
 * feeding the re-plan on #6529). A module that production does not use should
 * be retired, not moved behind the data-access layer.
 *
 * SAFETY
 *  - All database access goes through ONE wrapper, readOnlyDb, that exposes
 *    five reads and nothing else. A test parses this file and checks that the
 *    raw handles are used only inside it, with only those read methods. The
 *    real proof is the run as a user that holds only the `read` role, and the
 *    runbook requires such a user.
 *  - It prints counts, collection names, module folder names and dates
 *    rounded to the day (UTC). It never prints a document, an id, a field
 *    value, the connection string, its user or its password, and no message
 *    is built from the connection string.
 *  - The connection string comes from MONGO_URI, never argv. The run refuses
 *    to start unless --confirm-target=<hosts>/<database> matches it. A
 *    mongodb+srv:// string is refused: its hosts come from DNS.
 *  - Every query has maxTimeMS, the loop is sequential, a total time budget
 *    stops it between collections, and a question no index answers is not
 *    asked: it prints "not counted (no index)".
 *
 * An agent never runs this against production. A person does (the gate
 * machine or the founder), on the founder's go, with a read-only user. See
 * docs/runbooks/usage-census.md.
 *
 * USAGE
 *   read -rs MONGO_URI && export MONGO_URI   (bash or zsh; nothing is echoed)
 *   node scripts/ops/usage-census.mjs --confirm-target=<hosts>/<database>
 *   unset MONGO_URI
 *   Never type the connection string on a command line: it would stay in the
 *   shell history and show in the process list.
 *   Add --dry-run to list what would be queried. --max-time-ms=<n> changes
 *   the per-query limit (default 20000); --max-total-ms=<n> the total budget
 *   (default 900000).
 */
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { MongoClient, ObjectId } from "mongodb";

// The driver's own connection string parser (a dependency of the driver).
const { ConnectionString } = createRequire(import.meta.url)(
  "mongodb-connection-string-url",
);

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const FLAG = "--confirm-target=";
const DAY_MS = 86_400_000;
const WINDOWS = [30, 90];
const DEFAULT_MAX_TIME_MS = 20_000;
const DEFAULT_MAX_TOTAL_MS = 15 * 60_000;
const RUNBOOK = "See docs/runbooks/usage-census.md.";
const ROUTE_NOTE =
  "Requests per route per month cannot be had from the database: no collection holds request logs. The API writes none to MongoDB (admin_activity_events holds admin actions only). They would have to come from the Railway HTTP logs of gogocash-api or from PostHog.";

export class UsageError extends Error {}

/**
 * Canonical hosts: lower case, no trailing dot, port 27017 made explicit, as a
 * sorted set (order and repeats do not matter). Returns null on a bad host.
 */
export function canonicalHosts(list) {
  const out = new Set();
  for (const entry of list) {
    const m = /^(\[[^\]]+\]|[^:[\]]+)(?::(\d{1,5}))?$/.exec(entry.trim());
    if (!m) return null;
    if (m[2] !== undefined && (Number(m[2]) < 1 || Number(m[2]) > 65535))
      return null;
    const host = m[1].toLowerCase().replace(/\.$/, "");
    if (!host) return null;
    out.add(`${host}:${m[2] ?? "27017"}`);
  }
  return out.size ? [...out].sort() : null;
}

/**
 * Seed hosts and database of the connection string, by the driver's parser.
 * Every refusal is a fixed sentence: nothing of the input is ever echoed.
 */
export function describeTarget(uri) {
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
function describeConfirm(text) {
  const at = String(text ?? "").indexOf("/");
  if (at < 0) return null;
  const hosts = canonicalHosts(text.slice(0, at).split(","));
  return hosts ? { hosts, database: text.slice(at + 1) } : null;
}

export function parseArgs(argv) {
  const out = {
    dryRun: false,
    maxTimeMs: DEFAULT_MAX_TIME_MS,
    maxTotalMs: DEFAULT_MAX_TOTAL_MS,
    confirm: null,
  };
  const whole = (arg, name) => {
    const n = Number(arg.slice(name.length));
    if (!Number.isInteger(n) || n < 1)
      throw new UsageError(
        `${name.slice(0, -1)} needs a whole number of at least 1.`,
      );
    return n;
  };
  for (const arg of argv) {
    if (arg === "--dry-run") out.dryRun = true;
    else if (arg.startsWith(FLAG)) out.confirm = arg.slice(FLAG.length).trim();
    else if (arg.startsWith("--max-time-ms="))
      out.maxTimeMs = whole(arg, "--max-time-ms=");
    else if (arg.startsWith("--max-total-ms="))
      out.maxTotalMs = whole(arg, "--max-total-ms=");
    else
      throw new UsageError(
        `Unknown argument. Allowed: ${FLAG}<hosts>/<database>, --dry-run, --max-time-ms=<n>, --max-total-ms=<n>. ${RUNBOOK}`,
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

/**
 * The ONLY code that touches the database. It receives the raw database
 * handle and exposes five reads. Every call carries maxTimeMS, and every
 * ranged read or sort carries a hint, so no read can scan. The driver accepts
 * maxTimeMS on listCollections (CommandOperationOptions), on indexes()
 * (AbstractCursorOptions), find, countDocuments and estimatedDocumentCount.
 */
export function readOnlyDb(rawDb, maxTimeMs) {
  const need = (hint) => {
    if (!hint) throw new Error("a ranged read needs a hint");
    return hint;
  };
  return {
    async listCollectionNames() {
      const listed = await rawDb
        .listCollections({}, { nameOnly: true, maxTimeMS: maxTimeMs })
        .toArray();
      return listed
        .filter((c) => c.type === "collection" && !c.name.startsWith("system."))
        .map((c) => c.name)
        .sort();
    },
    collection(name) {
      const rawColl = rawDb.collection(name);
      return {
        estimatedCount: () =>
          rawColl.estimatedDocumentCount({ maxTimeMS: maxTimeMs }),
        listIndexes: () => rawColl.indexes({ maxTimeMS: maxTimeMs }),
        newestOne: async (field, hint) => {
          const [first] = await rawColl
            .find(
              {},
              {
                projection: { _id: field === "_id" ? 1 : 0, [field]: 1 },
                sort: { [field]: -1 },
                limit: 1,
                hint: need(hint),
                maxTimeMS: maxTimeMs,
              },
            )
            .toArray();
          return first ?? null;
        },
        countSince: async (filter, hint) =>
          rawColl.countDocuments(filter, {
            hint: need(hint),
            maxTimeMS: maxTimeMs,
          }),
      };
    },
  };
}

const day = (date) => date.toISOString().slice(0, 10);

/** A reason a count was not made, in words that carry no message text. */
function skipped(error) {
  return error?.codeName === "MaxTimeMSExpired"
    ? "not counted (time limit)"
    : `not counted (error ${error?.codeName ?? error?.name ?? "unknown"})`;
}

/** Index on `field` as its first key, or undefined. */
const indexOn = (indexes, field) =>
  indexes.find(
    (i) =>
      Object.keys(i.key)[0] === field &&
      !i.partialFilterExpression &&
      !i.sparse,
  );

/**
 * Counts for one collection. `c` is a collection of readOnlyDb. Each answer is
 * a number, a day (UTC), or a sentence that starts with "not counted".
 */
export async function censusCollection(c, { now = new Date() } = {}) {
  const row = {
    documents: null,
    created30: null,
    created90: null,
    newestCreated: null,
    lastWrite: null,
    basis: null,
  };
  try {
    row.documents = await c.estimatedCount();
  } catch (error) {
    row.documents = skipped(error);
  }
  if (row.documents === 0) {
    row.created30 = row.created90 = row.newestCreated = row.lastWrite = "empty";
    return row;
  }
  let indexes = [];
  try {
    indexes = await c.listIndexes();
  } catch {
    // Without the index list only the _id plan below can be tried.
  }
  const createdAtIndex = indexOn(indexes, "createdAt");
  const updatedAtIndex = indexOn(indexes, "updatedAt");
  const newestDay = async (field, hint) => {
    const first = await c.newestOne(field, hint);
    return first?.[field] instanceof Date
      ? day(first[field])
      : "not counted (not a date)";
  };

  // Creation: the createdAt index when there is one, else the _id index,
  // because an ObjectId carries its creation time.
  if (createdAtIndex) {
    row.basis = "createdAt index";
    for (const days of WINDOWS) {
      const since = new Date(now.getTime() - days * DAY_MS);
      try {
        row[`created${days}`] = await c.countSince(
          { createdAt: { $gte: since } },
          createdAtIndex.name,
        );
      } catch (error) {
        row[`created${days}`] = skipped(error);
      }
    }
    try {
      row.newestCreated = await newestDay("createdAt", createdAtIndex.name);
    } catch (error) {
      row.newestCreated = skipped(error);
    }
  } else {
    row.basis = "ObjectId in _id";
    try {
      const first = await c.newestOne("_id", { _id: 1 });
      if (!(first?._id instanceof ObjectId)) {
        row.basis = null;
        row.created30 =
          row.created90 =
          row.newestCreated =
            "not counted (no index)";
      } else {
        row.newestCreated = day(first._id.getTimestamp());
        for (const days of WINDOWS) {
          const from = ObjectId.createFromTime(
            Math.floor((now.getTime() - days * DAY_MS) / 1000),
          );
          try {
            row[`created${days}`] = await c.countSince(
              { _id: { $gte: from } },
              { _id: 1 },
            );
          } catch (error) {
            row[`created${days}`] = skipped(error);
          }
        }
      }
    } catch (error) {
      row.created30 = row.created90 = row.newestCreated = skipped(error);
    }
  }
  if (updatedAtIndex) {
    try {
      row.lastWrite = await newestDay("updatedAt", updatedAtIndex.name);
    } catch (error) {
      row.lastWrite = skipped(error);
    }
  } else {
    row.lastWrite = "not counted (no index)";
  }
  return row;
}

/** The queries a run would make, for --dry-run. */
const PLAN = [
  "estimated count (metadata, no scan)",
  "index list",
  "newest creation day: one row read through the createdAt or _id index",
  "documents created in 30 and 90 days: a range count on that same index",
  "last write day: one row read through an updatedAt index, only if one exists",
];

/**
 * collection name -> module folders. Only where the mapping is certain: a
 * model class that stage-1-modules.rows.jsonl names, whose @Schema either names its
 * collection with a literal or a constant, or names none (then Mongoose's own
 * pluralisation of the class name, which every forFeature call here uses).
 */
export function buildCollectionModules({
  repoRoot = REPO_ROOT,
  modulesFile,
} = {}) {
  // The rows file (#6667): one JSON object per line, empty lines between rows.
  const modules = readFileSync(
    modulesFile ??
      path.join(repoRoot, "docs/migration/stage-1-modules.rows.jsonl"),
    "utf8",
  )
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));
  const foldersByModel = new Map();
  for (const m of modules) {
    for (const { model, calls } of m.models) {
      if (!foldersByModel.has(model)) foldersByModel.set(model, []);
      foldersByModel.get(model).push({ module: m.module, calls });
    }
  }
  let pluralize = null;
  try {
    pluralize = createRequire(path.join(repoRoot, "apps/api/package.json"))(
      "mongoose",
    ).pluralize();
  } catch {
    // No driver of names: only schemas that name their collection are mapped.
  }
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (
        entry.name.endsWith(".ts") &&
        !/\.(spec|test)\.ts$/.test(entry.name)
      )
        files.push(readFileSync(full, "utf8"));
    }
  };
  walk(path.join(repoRoot, "apps/api/src"));
  const constants = new Map();
  for (const text of files) {
    for (const m of text.matchAll(/export const (\w+) *= *['"]([\w.-]+)['"]/g))
      constants.set(m[1], m[2]);
  }
  const classes = new Map();
  for (const text of files) {
    for (const m of text.matchAll(/@Schema\(([^)]*)\)\s*export class (\w+)/g)) {
      const option =
        /collection: *(?:['"]([\w.-]+)['"]|(\w+)\s*(?:[,}]|$))/.exec(m[1]);
      let collName = null;
      if (option) collName = option[1] ?? constants.get(option[2]) ?? null;
      else if (!/\bcollection\b/.test(m[1]) && pluralize)
        collName = pluralize(m[2]);
      // Two classes of one name that disagree are not certain.
      classes.set(
        m[2],
        classes.has(m[2]) && classes.get(m[2]) !== collName ? null : collName,
      );
    }
  }
  const byCollection = new Map();
  for (const [model, collName] of classes) {
    if (!collName || !foldersByModel.has(model)) continue;
    if (!byCollection.has(collName)) byCollection.set(collName, []);
    byCollection.get(collName).push(...foldersByModel.get(model));
  }
  return new Map(
    [...byCollection].map(([collName, list]) => {
      const merged = new Map();
      for (const { module, calls } of list)
        merged.set(module, (merged.get(module) ?? 0) + calls);
      return [
        collName,
        [...merged]
          .map(([module, calls]) => ({ module, calls }))
          .sort((a, b) => a.module.localeCompare(b.module)),
      ];
    }),
  );
}

const cell = (value) => String(value ?? "").replace(/\|/g, "/");

function renderReport({
  database,
  rows,
  now,
  notReached = [],
  ROUTES = ROUTE_NOTE,
}) {
  const lines = [
    `# Usage census of ${database} on ${day(now)}`,
    "",
    "Counts only. Created counts come from the createdAt index, else from the ObjectId in _id (an id made by the driver carries its creation time). Dates are rounded to the day, in UTC. Storage size is not collected.",
    "",
    "| Collection | Documents (estimate) | Created 30 days | Created 90 days | Newest created | Last write | Modules (calls) |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const r of rows) {
    const modules = r.modules
      ? r.modules.map((m) => `${m.module} (${m.calls})`).join(", ")
      : "unmapped";
    lines.push(
      `| ${cell(r.collection)} | ${r.documents} | ${r.created30} | ${r.created90} | ${r.newestCreated} | ${r.lastWrite} | ${cell(modules)} |`,
    );
  }
  const json = {
    database,
    date: day(now),
    collections: rows.map((r) => ({ ...r, modules: r.modules ?? "unmapped" })),
    notReached,
    routeCounts: { available: false, note: ROUTES },
  };
  const skippedLine = notReached.length
    ? [`Not reached (total time budget): ${notReached.join(", ")}`, ""]
    : [];
  return [
    ...lines,
    "",
    ...skippedLine,
    ROUTES,
    "",
    "```json",
    JSON.stringify(json, null, 2),
    "```",
    "",
  ].join("\n");
}

/** The whole run on a readOnlyDb. Sequential, bounded, read only. */
export async function runCensus(
  ro,
  {
    database,
    maxTimeMs = DEFAULT_MAX_TIME_MS,
    maxTotalMs = DEFAULT_MAX_TOTAL_MS,
    dryRun = false,
    now = new Date(),
    clock = Date.now,
    modulesByCollection = new Map(),
  },
) {
  const names = await ro.listCollectionNames();
  if (dryRun) {
    return [
      `Dry run on ${database}: ${names.length} collections, nothing counted. For each, up to ${maxTimeMs} ms per query:`,
      ...PLAN.map((p) => `- ${p}`),
      "",
      ...names.map((n) => `- ${n}`),
      "",
    ].join("\n");
  }
  const started = clock();
  const rows = [];
  const notReached = [];
  for (const name of names) {
    // Checked between collections only: one collection is bounded by maxTimeMs.
    if (clock() - started > maxTotalMs) {
      notReached.push(name);
      continue;
    }
    rows.push({
      collection: name,
      ...(await censusCollection(ro.collection(name), { now })),
      modules: modulesByCollection.get(name) ?? null,
    });
  }
  return renderReport({ database, rows, now, notReached });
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
  const modulesByCollection = buildCollectionModules();
  out(`${RELIES_ON}\n\n`);
  const client = new MongoClient(env.MONGO_URI, {
    readPreference: "secondaryPreferred",
    serverSelectionTimeoutMS: 15_000,
    // Backstop above the server-side limit, so a stuck socket still ends.
    socketTimeoutMS: args.maxTimeMs + 30_000,
    appName: "usage-census",
  });
  try {
    await client.connect();
    out(
      await runCensus(readOnlyDb(client.db(target.database), args.maxTimeMs), {
        database: target.database,
        maxTimeMs: args.maxTimeMs,
        maxTotalMs: args.maxTotalMs,
        dryRun: args.dryRun,
        modulesByCollection,
      }),
    );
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
    // Never the message: a driver error can carry the host or the user name.
    console.error(
      error instanceof UsageError
        ? error.message
        : `usage-census failed (${error?.codeName ?? error?.name ?? "error"}).`,
    );
    code = error instanceof UsageError ? 2 : 1;
  }
  // Exit at once: nothing may keep a failed run alive.
  process.exit(code);
}
