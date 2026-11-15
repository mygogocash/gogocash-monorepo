#!/usr/bin/env node
/**
 * usage-census: READ-ONLY count of how much each MongoDB collection is used,
 * joined to the module folders of docs/migration/stage-1-modules.json (#6539,
 * feeding the re-plan on #6529). A module that production does not use should
 * be retired, not moved behind the data-access layer.
 *
 * SAFETY
 *  - It issues reads only: listCollections, listIndexes, an estimated count,
 *    one indexed count per window and one indexed single-row read. It has no
 *    write call. A test scans this file's source for the driver's write
 *    methods and runs it as a user that holds only the `read` role.
 *  - It prints counts, collection names, module folder names and dates
 *    rounded to the day. It never prints a document, an id, a field value, the
 *    connection string, its user or its password.
 *  - The connection string comes from MONGO_URI, never argv. The run refuses
 *    to start unless --confirm-target=<hosts>/<database> matches it.
 *  - Every query has maxTimeMS, the loop is sequential, and a question no
 *    index answers is not asked: it prints "not counted (no index)".
 *
 * An agent never runs this against production. A person does (the gate
 * machine or the founder), on the founder's go, with a read-only user. See
 * docs/runbooks/usage-census.md.
 *
 * USAGE
 *   MONGO_URI='<read-only uri naming its database>' \
 *     node scripts/ops/usage-census.mjs --confirm-target=<hosts>/<database>
 *   Add --dry-run to list what would be queried. --max-time-ms=<n> changes
 *   the per-query limit (default 20000).
 */
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { MongoClient, ObjectId } from "mongodb";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const FLAG = "--confirm-target=";
const DAY_MS = 86_400_000;
const WINDOWS = [30, 90];
const DEFAULT_MAX_TIME_MS = 20_000;
const ROUTE_NOTE =
  "Requests per route per month cannot be had from the database: no collection holds request logs. The API writes none to MongoDB (admin_activity_events holds admin actions only). They would have to come from the Railway HTTP logs of gogocash-api or from PostHog.";

export class UsageError extends Error {}

/** Hosts and database of a MongoDB URI, without its user or password. */
export function describeTarget(uri) {
  const match = /^mongodb(?:\+srv)?:\/\/(?:[^@/]*@)?([^/?]+)\/?([^?]*)/.exec(
    String(uri ?? ""),
  );
  if (!match) return null;
  return { hosts: match[1].split(","), database: decodeURIComponent(match[2]) };
}

export function parseArgs(argv) {
  const out = { dryRun: false, maxTimeMs: DEFAULT_MAX_TIME_MS, confirm: null };
  for (const arg of argv) {
    if (arg === "--dry-run") out.dryRun = true;
    else if (arg.startsWith(FLAG)) out.confirm = arg.slice(FLAG.length).trim();
    else if (arg.startsWith("--max-time-ms=")) {
      const n = Number(arg.slice("--max-time-ms=".length));
      if (!Number.isInteger(n) || n < 1)
        throw new UsageError(
          "--max-time-ms needs a whole number of at least 1.",
        );
      out.maxTimeMs = n;
    } else
      throw new UsageError(
        `Unknown argument ${arg.split("=")[0]}. Allowed: ${FLAG}<hosts>/<database>, --dry-run, --max-time-ms=<n>.`,
      );
  }
  return out;
}

/** The target to type back, or a refusal. Never echoes the URI. */
export function requireConfirmedTarget(uri, confirm) {
  const target = describeTarget(uri);
  if (!target?.database)
    throw new UsageError(
      "MONGO_URI must be a mongodb URI that names its database.",
    );
  const expected = `${target.hosts.join(",")}/${target.database}`;
  if (confirm !== expected)
    throw new UsageError(`Run with ${FLAG}${expected}.`);
  return target;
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
 * Counts for one collection. `coll` needs estimatedDocumentCount, indexes,
 * countDocuments and find (the driver's collection or a fake). Each answer is
 * a number, a day, or a sentence that starts with "not counted".
 */
export async function censusCollection(coll, { maxTimeMs, now = new Date() }) {
  const row = {
    documents: null,
    created30: null,
    created90: null,
    newestCreated: null,
    lastWrite: null,
    basis: null,
  };
  try {
    row.documents = await coll.estimatedDocumentCount({ maxTimeMS: maxTimeMs });
  } catch (error) {
    row.documents = skipped(error);
  }
  if (row.documents === 0) {
    row.created30 = row.created90 = row.newestCreated = row.lastWrite = "empty";
    return row;
  }
  let indexes = [];
  try {
    indexes = await coll.indexes();
  } catch {
    // Without the index list only the _id plan below can be tried.
  }
  const createdAtIndex = indexOn(indexes, "createdAt");
  const updatedAtIndex = indexOn(indexes, "updatedAt");
  const newestBy = async (field, hint) => {
    const [first] = await coll
      .find(
        {},
        {
          projection: { _id: 0, [field]: 1 },
          sort: { [field]: -1 },
          limit: 1,
          hint,
          maxTimeMS: maxTimeMs,
        },
      )
      .toArray();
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
        row[`created${days}`] = await coll.countDocuments(
          { createdAt: { $gte: since } },
          { hint: createdAtIndex.name, maxTimeMS: maxTimeMs },
        );
      } catch (error) {
        row[`created${days}`] = skipped(error);
      }
    }
    try {
      row.newestCreated = await newestBy("createdAt", createdAtIndex.name);
    } catch (error) {
      row.newestCreated = skipped(error);
    }
  } else {
    row.basis = "ObjectId in _id";
    try {
      const [first] = await coll
        .find(
          {},
          {
            projection: { _id: 1 },
            sort: { _id: -1 },
            limit: 1,
            hint: { _id: 1 },
            maxTimeMS: maxTimeMs,
          },
        )
        .toArray();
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
            row[`created${days}`] = await coll.countDocuments(
              { _id: { $gte: from } },
              { hint: { _id: 1 }, maxTimeMS: maxTimeMs },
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
      row.lastWrite = await newestBy("updatedAt", updatedAtIndex.name);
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
 * model class that stage-1-modules.json names, whose @Schema either names its
 * collection with a literal or a constant, or names none (then Mongoose's own
 * pluralisation of the class name, which every forFeature call here uses).
 */
export function buildCollectionModules({
  repoRoot = REPO_ROOT,
  modulesFile,
} = {}) {
  const modules = JSON.parse(
    readFileSync(
      modulesFile ?? path.join(repoRoot, "docs/migration/stage-1-modules.json"),
      "utf8",
    ),
  ).modules;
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
      let collection = null;
      if (option) collection = option[1] ?? constants.get(option[2]) ?? null;
      else if (!/\bcollection\b/.test(m[1]) && pluralize)
        collection = pluralize(m[2]);
      // Two classes of one name that disagree are not certain.
      classes.set(
        m[2],
        classes.has(m[2]) && classes.get(m[2]) !== collection
          ? null
          : collection,
      );
    }
  }
  const byCollection = new Map();
  for (const [model, collection] of classes) {
    if (!collection || !foldersByModel.has(model)) continue;
    if (!byCollection.has(collection)) byCollection.set(collection, []);
    byCollection.get(collection).push(...foldersByModel.get(model));
  }
  return new Map(
    [...byCollection].map(([collection, list]) => {
      const merged = new Map();
      for (const { module, calls } of list)
        merged.set(module, (merged.get(module) ?? 0) + calls);
      return [
        collection,
        [...merged]
          .map(([module, calls]) => ({ module, calls }))
          .sort((a, b) => a.module.localeCompare(b.module)),
      ];
    }),
  );
}

const cell = (value) => String(value ?? "").replace(/\|/g, "/");

function renderReport({ database, rows, now, ROUTES = ROUTE_NOTE }) {
  const lines = [
    `# Usage census of ${database} on ${day(now)}`,
    "",
    "Counts only. Created counts come from the createdAt index, else from the ObjectId in _id (an id made by the driver carries its creation time). Dates are rounded to the day. Storage size is not collected.",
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
    routeCounts: { available: false, note: ROUTES },
  };
  return [
    ...lines,
    "",
    ROUTES,
    "",
    "```json",
    JSON.stringify(json, null, 2),
    "```",
    "",
  ].join("\n");
}

/** The whole run against an open client. Sequential, bounded, read only. */
export async function runCensus(
  client,
  {
    database,
    maxTimeMs,
    dryRun,
    now = new Date(),
    modulesByCollection = new Map(),
  },
) {
  const db = client.db(database);
  const listed = await db.listCollections({}, { nameOnly: true }).toArray();
  const names = listed
    .filter((c) => c.type === "collection" && !c.name.startsWith("system."))
    .map((c) => c.name)
    .sort();
  if (dryRun) {
    return [
      `Dry run on ${database}: ${names.length} collections, nothing counted. For each, up to ${maxTimeMs} ms per query:`,
      ...PLAN.map((p) => `- ${p}`),
      "",
      ...names.map((n) => `- ${n}`),
      "",
    ].join("\n");
  }
  const rows = [];
  for (const name of names) {
    rows.push({
      collection: name,
      ...(await censusCollection(db.collection(name), { maxTimeMs, now })),
      modules: modulesByCollection.get(name) ?? null,
    });
  }
  return renderReport({ database, rows, now });
}

export async function main(
  argv,
  env = process.env,
  out = (text) => process.stdout.write(text),
) {
  const args = parseArgs(argv);
  const uri = env.MONGO_URI ?? "";
  const target = requireConfirmedTarget(uri, args.confirm);
  const modulesByCollection = buildCollectionModules();
  const client = new MongoClient(uri, {
    readPreference: "secondaryPreferred",
    serverSelectionTimeoutMS: 15_000,
    appName: "usage-census",
  });
  try {
    await client.connect();
    out(
      await runCensus(client, {
        database: target.database,
        maxTimeMs: args.maxTimeMs,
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
  main(process.argv.slice(2)).catch((error) => {
    // Never the message: a driver error can carry the host or the user name.
    console.error(
      error instanceof UsageError
        ? error.message
        : `usage-census failed (${error?.codeName ?? error?.name ?? "error"}).`,
    );
    process.exitCode = error instanceof UsageError ? 2 : 1;
  });
}
