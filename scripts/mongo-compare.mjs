#!/usr/bin/env node
/**
 * READ-ONLY MongoDB comparison — Atlas vs Railway.
 *
 * Answers "what is actually different between these two databases?" before any
 * data is moved: which collections exist on each side, how many documents each
 * holds, and which indexes differ.
 *
 * SAFETY
 *  - Read-only by construction: only listCollections / countDocuments /
 *    indexes / dbStats are issued. There is no write, drop, or restore path.
 *  - No document CONTENT is ever read or printed — counts and names only, so no
 *    customer PII passes through this tool or its output.
 *  - Connection strings come from the environment, never argv, so credentials
 *    stay out of shell history and out of the process list.
 *  - URIs are redacted in all output.
 *
 * USAGE
 *   export SOURCE_MONGO_URI='mongodb+srv://…'   # Atlas (reference)
 *   export TARGET_MONGO_URI='mongodb://…'       # Railway (the one to align)
 *   node scripts/mongo-compare.mjs
 *
 * Optional:
 *   MONGO_COMPARE_INDEXES=1   also diff index names per shared collection
 *   MONGO_COMPARE_EXACT=1     exact countDocuments instead of the fast estimate
 *                             (slow on large collections; the estimate is
 *                             metadata-based and can lag slightly)
 */
import { MongoClient } from "mongodb";

const SOURCE_LABEL = "SOURCE (Atlas)";
const TARGET_LABEL = "TARGET (Railway)";

/** Strip credentials + query string so a URI can be logged safely. */
export function redactUri(uri) {
  try {
    const parsed = new URL(uri);
    const auth = parsed.username ? "<user>:<redacted>@" : "";
    return `${parsed.protocol}//${auth}${parsed.host}${parsed.pathname}`;
  } catch {
    return "<unparseable uri>";
  }
}

/** Database name from the URI path, else the driver default. */
export function dbNameFromUri(uri) {
  try {
    const path = new URL(uri).pathname.replace(/^\//, "").trim();
    return path || null;
  } catch {
    return null;
  }
}

async function inspect(uri, label) {
  const client = new MongoClient(uri, {
    // Fail fast instead of hanging when the host is unreachable / IP-blocked.
    serverSelectionTimeoutMS: 15_000,
    appName: "gogocash-script-mongo-compare",
  });
  await client.connect();
  try {
    const dbName = dbNameFromUri(uri);
    const db = dbName ? client.db(dbName) : client.db();
    // Mongoose defaults to the `test` database when the URI has no path — a
    // documented footgun on staging, so surface the resolved name explicitly.
    const resolvedName = db.databaseName;

    const collections = await db.listCollections({}, { nameOnly: true }).toArray();
    const names = collections.map((c) => c.name).sort();

    const exact = process.env.MONGO_COMPARE_EXACT === "1";
    const wantIndexes = process.env.MONGO_COMPARE_INDEXES === "1";

    const stats = new Map();
    for (const name of names) {
      const coll = db.collection(name);
      const count = exact
        ? await coll.countDocuments()
        : await coll.estimatedDocumentCount();
      let indexes = null;
      if (wantIndexes) {
        indexes = (await coll.indexes()).map((i) => i.name).sort();
      }
      stats.set(name, { count, indexes });
    }

    console.log(`\n${label}`);
    console.log(`  uri:      ${redactUri(uri)}`);
    console.log(`  database: ${resolvedName}${dbName ? "" : "  (⚠ no db in URI — driver default)"}`);
    console.log(`  collections: ${names.length}`);

    return { resolvedName, stats };
  } finally {
    await client.close();
  }
}

function pad(value, width) {
  const text = String(value);
  return text.length >= width ? text : text + " ".repeat(width - text.length);
}

function padLeft(value, width) {
  const text = String(value);
  return text.length >= width ? text : " ".repeat(width - text.length) + text;
}

async function main() {
  const sourceUri = process.env.SOURCE_MONGO_URI?.trim();
  const targetUri = process.env.TARGET_MONGO_URI?.trim();

  if (!sourceUri || !targetUri) {
    console.error(
      "Set SOURCE_MONGO_URI (Atlas) and TARGET_MONGO_URI (Railway) in the environment.",
    );
    console.error("This tool is read-only and never prints document contents.");
    process.exit(2);
  }

  const source = await inspect(sourceUri, SOURCE_LABEL);
  const target = await inspect(targetUri, TARGET_LABEL);

  const allNames = [
    ...new Set([...source.stats.keys(), ...target.stats.keys()]),
  ].sort();

  const nameWidth = Math.max(10, ...allNames.map((n) => n.length));
  console.log(
    `\n${pad("COLLECTION", nameWidth)}  ${padLeft("SOURCE", 12)}  ${padLeft("TARGET", 12)}  STATUS`,
  );
  console.log("-".repeat(nameWidth + 44));

  const missingInTarget = [];
  const emptyInTarget = [];
  const differing = [];

  for (const name of allNames) {
    const s = source.stats.get(name);
    const t = target.stats.get(name);
    const sCount = s ? s.count : null;
    const tCount = t ? t.count : null;

    let status;
    if (!t) {
      status = "MISSING in target";
      missingInTarget.push(name);
    } else if (!s) {
      status = "target-only";
    } else if (sCount > 0 && tCount === 0) {
      status = "EMPTY in target";
      emptyInTarget.push(name);
    } else if (sCount !== tCount) {
      status = `differs (${tCount - sCount >= 0 ? "+" : ""}${tCount - sCount})`;
      differing.push(name);
    } else {
      status = "match";
    }

    console.log(
      `${pad(name, nameWidth)}  ${padLeft(sCount ?? "—", 12)}  ${padLeft(tCount ?? "—", 12)}  ${status}`,
    );
  }

  if (process.env.MONGO_COMPARE_INDEXES === "1") {
    console.log("\nINDEX DIFFERENCES (shared collections)");
    let anyIndexDiff = false;
    for (const name of allNames) {
      const s = source.stats.get(name);
      const t = target.stats.get(name);
      if (!s?.indexes || !t?.indexes) continue;
      const onlySource = s.indexes.filter((i) => !t.indexes.includes(i));
      const onlyTarget = t.indexes.filter((i) => !s.indexes.includes(i));
      if (onlySource.length === 0 && onlyTarget.length === 0) continue;
      anyIndexDiff = true;
      console.log(`  ${name}`);
      if (onlySource.length) console.log(`    only in source: ${onlySource.join(", ")}`);
      if (onlyTarget.length) console.log(`    only in target: ${onlyTarget.join(", ")}`);
    }
    if (!anyIndexDiff) console.log("  (none)");
  }

  console.log("\nSUMMARY");
  console.log(`  collections missing in target: ${missingInTarget.length}${missingInTarget.length ? " → " + missingInTarget.join(", ") : ""}`);
  console.log(`  populated in source but EMPTY in target: ${emptyInTarget.length}${emptyInTarget.length ? " → " + emptyInTarget.join(", ") : ""}`);
  console.log(`  count mismatches: ${differing.length}`);
  console.log("\nRead-only: nothing was modified.");
}

// Only run when executed directly — importing this file (e.g. from the test)
// must not open connections.
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    // Never surface a URI (it carries credentials) in an error path.
    console.error(`\nComparison failed: ${err?.message ?? err}`);
    process.exit(1);
  });
}
