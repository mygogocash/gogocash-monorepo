// The census mongod-side checks (#3029, plan §3 and scan 9), run on the
// restored copy of the census archive:
//
//   docker exec --env CENSUS_MONGOD_PLAN <container> \
//     mongosh --quiet --file /census/mongod-checks/checks.mongosh.js
//
// The container stays off the network: mongosh reaches mongod over the
// container's own loopback. CENSUS_MONGOD_PLAN is the code-derived plan that
// `census.mjs --mongod-plan` prints (the expected databases and the unique
// indexes the committed code contracts declare); it holds no data.
//
// First an fsync, so WiredTiger has checkpointed the restore: right after a
// write, validate can skip a table it finds in use and say so only in a
// warning. Then, for every collection outside admin, config and local (names
// starting with "system." are left out), in this order:
//   - validate({ full: true, checkBSONConformance: true }): the valid flag
//     and counts (invalid and non-compliant documents, corrupt records,
//     warnings, errors, extra and missing index entries), never a message;
//   - dbHash of the collection;
//   - the exact document count (an aggregate $count, not the metadata count);
//   - collStats sizes (scan 9): count, size, storageSize, totalIndexSize,
//     avgObjSize;
//   - listIndexes, every spec as the server returns it;
//   - a count hinted to each unique index other than _id_: the documents
//     that index holds.
// Then dbStats per database, and, last, for each code unique of the plan in
// each expected database that has its collection, a temporary NON-unique
// index with the code definition (so a duplicate cannot stop the build and
// no build error can quote a value), a count hinted to it, and its drop. The
// temporary indexes come after listIndexes, so they never reach the
// restored-index comparison. This is the only write, and it goes to the
// throwaway restored copy. When the build fails, the count goes through an
// index listIndexes returned with the same membership instead, if there is
// one: the same key in order, sparseness, partial filter and collation, any
// name, unique or not. mongod refuses the twin (85, IndexOptionsConflict)
// exactly when such an index exists, which is the usual Mongoose case of an
// `index: true` that code has since made `unique: true`.
//
// OUTPUT. One line of canonical Extended JSON (schema
// census-mongod-checks/v1) on stdout. It holds counts, flags, server error
// codes, namespaces, the index specs and the dbHash md5s, so it is as
// sensitive as the archive: the workflow writes it into the archive's work
// directory, never into a log. The census parses it strictly
// (lib/mongod-checks.mjs), turns each md5 into an HMAC under the run key and
// compares the rest with what it read from the archive; only counts, labels,
// normalised names and HMAC ids reach its outputs. A code unique's `build` is
// "ok" (counted through its twin), "existing" (the build failed and the count
// went through an index with its membership) or the build's failure. A failed
// command is recorded as { error: <server code> } (0 when there is none),
// never with its message: a duplicate-key or validate message can quote a
// value.
//
// PORTABILITY. The script uses only db.getSiblingDB(name).runCommand(command),
// print, EJSON.stringify, JSON.parse and process.env, and calls no shell
// method inside a callback, so the rs0 harness
// (scripts/migration/test/rs0/census-mongod-harness.mjs) runs this file
// unchanged against a real mongod through the Node driver.

const SCHEMA = "census-mongod-checks/v1";
const PLAN_SCHEMA = "census-mongod-plan/v1";
const SYSTEM_DATABASES = ["admin", "config", "local"];
const TEMPORARY_INDEX_PREFIX = "census_mongod_code_";
// Large enough that every first batch holds the whole answer; a cursor that
// is not exhausted is recorded as an error rather than read partly.
const CURSOR = { batchSize: 100000 };
const INTEGER_LIKE = /^(0|[1-9][0-9]*)$/;

/** The server error code of a failed command, never its message. */
function codeOf(error) {
  const code = error !== null && typeof error === "object" ? error.code : undefined;
  return typeof code === "number" && Number.isSafeInteger(code) && code > 0 ? code : 0;
}

function run(dbName, command) {
  return db.getSiblingDB(dbName).runCommand(command);
}

/** The whole answer of a cursor command, or throws when it would need getMore. */
function batchOf(reply) {
  if (String(reply.cursor.id) !== "0") throw { code: 0 };
  return reply.cursor.firstBatch;
}

function lengthOf(value) {
  return Array.isArray(value) ? value.length : 0;
}

/** The plan from CENSUS_MONGOD_PLAN, or null when it is missing or unusable. */
function readPlan() {
  const text =
    typeof process === "object" && process !== null && process.env ? process.env.CENSUS_MONGOD_PLAN : undefined;
  if (typeof text !== "string" || text === "") return { status: "missing", plan: null };
  let plan;
  try {
    plan = JSON.parse(text);
  } catch (error) {
    return { status: "invalid", plan: null };
  }
  if (
    plan === null ||
    typeof plan !== "object" ||
    plan.schema !== PLAN_SCHEMA ||
    !Array.isArray(plan.databases) ||
    !Array.isArray(plan.code_uniques)
  ) {
    return { status: "invalid", plan: null };
  }
  return { status: "ok", plan };
}

function validateOf(dbName, name) {
  try {
    const reply = run(dbName, { validate: name, full: true, checkBSONConformance: true });
    return {
      valid: reply.valid === true,
      nInvalidDocuments: reply.nInvalidDocuments,
      nNonCompliantDocuments: reply.nNonCompliantDocuments,
      corruptRecords: lengthOf(reply.corruptRecords),
      warnings: lengthOf(reply.warnings),
      errors: lengthOf(reply.errors),
      extraIndexEntries: lengthOf(reply.extraIndexEntries),
      missingIndexEntries: lengthOf(reply.missingIndexEntries),
    };
  } catch (error) {
    return { error: codeOf(error) };
  }
}

function dbHashOf(dbName, name) {
  try {
    const md5 = run(dbName, { dbHash: 1, collections: [name] }).collections[name];
    return typeof md5 === "string" ? md5 : { error: 0 };
  } catch (error) {
    return { error: codeOf(error) };
  }
}

/** The documents an aggregate counts, with an optional index hint. */
function countOf(dbName, name, hint) {
  const command = { aggregate: name, pipeline: [{ $match: {} }, { $count: "n" }], cursor: CURSOR };
  if (hint !== undefined) command.hint = hint;
  try {
    const batch = batchOf(run(dbName, command));
    return batch.length === 0 ? 0 : batch[0].n;
  } catch (error) {
    return { error: codeOf(error) };
  }
}

function statsOf(dbName, name) {
  try {
    const reply = run(dbName, { collStats: name });
    return {
      count: reply.count,
      size: reply.size,
      storageSize: reply.storageSize,
      totalIndexSize: reply.totalIndexSize,
      avgObjSize: reply.avgObjSize,
    };
  } catch (error) {
    return { error: codeOf(error) };
  }
}

function indexesOf(dbName, name) {
  try {
    return batchOf(run(dbName, { listIndexes: name, cursor: CURSOR }));
  } catch (error) {
    return { error: codeOf(error) };
  }
}

function databaseStatsOf(dbName) {
  try {
    const reply = run(dbName, { dbStats: 1 });
    return {
      collections: reply.collections,
      objects: reply.objects,
      dataSize: reply.dataSize,
      storageSize: reply.storageSize,
      indexSize: reply.indexSize,
      totalSize: reply.totalSize,
    };
  } catch (error) {
    return { error: codeOf(error) };
  }
}

/** One collection: every check above except the temporary code indexes. */
function checkCollection(dbName, name, type) {
  const entry = { db: dbName, collection: name, type };
  if (type !== "collection") return entry;
  entry.validate = validateOf(dbName, name);
  entry.dbHash = dbHashOf(dbName, name);
  entry.count = countOf(dbName, name, undefined);
  entry.stats = statsOf(dbName, name);
  entry.indexes = indexesOf(dbName, name);
  const hinted = [];
  if (Array.isArray(entry.indexes)) {
    for (let i = 0; i < entry.indexes.length; i += 1) {
      const spec = entry.indexes[i];
      if (spec.unique !== true || spec.name === "_id_") continue;
      const count = countOf(dbName, name, spec.name);
      hinted.push(typeof count === "object" ? { name: spec.name, error: count.error } : { name: spec.name, count });
    }
  }
  entry.hinted = hinted;
  return entry;
}

/**
 * A spelling equal for equal values (numbers by value, objects in any key
 * order), or null for a value it does not compare (any other BSON type).
 */
function spellingOf(value) {
  if (value === undefined || value === null) return "null";
  if (typeof value === "number") return Number.isFinite(value) ? "n:" + String(value) : null;
  if (typeof value === "string") return "s:" + JSON.stringify(value);
  if (typeof value === "boolean") return String(value);
  if (typeof value !== "object") return null;
  if (value._bsontype === "Int32" || value._bsontype === "Double") return spellingOf(value.valueOf());
  if (value._bsontype === "Long") return "n:" + value.toString();
  if (value._bsontype !== undefined) return null;
  const parts = [];
  if (Array.isArray(value)) {
    for (let k = 0; k < value.length; k += 1) {
      const part = spellingOf(value[k]);
      if (part === null) return null;
      parts.push(part);
    }
    return "[" + parts.join(",") + "]";
  }
  const keys = Object.keys(value).sort();
  for (let k = 0; k < keys.length; k += 1) {
    const part = spellingOf(value[keys[k]]);
    if (part === null) return null;
    parts.push(JSON.stringify(keys[k]) + ":" + part);
  }
  return "{" + parts.join(",") + "}";
}

function sameValue(a, b) {
  const spelling = spellingOf(a);
  return spelling !== null && spelling === spellingOf(b);
}

/** No collation, or the simple locale, which mongod stores as none. */
function simpleCollation(collation) {
  return collation === undefined || collation === null || (typeof collation === "object" && collation.locale === "simple");
}

/**
 * Whether listIndexes spec `spec` holds the documents code unique `unique`
 * would: the same key in order, sparseness, partial filter and collation
 * (every collation field the code states; mongod fills in the locale's
 * defaults). Its name, unique flag, v and background do not matter; a hidden
 * index cannot be hinted.
 */
function sameMembership(spec, unique) {
  if (spec === null || typeof spec !== "object" || spec.hidden === true || typeof spec.name !== "string") return false;
  if (spec.key === null || typeof spec.key !== "object") return false;
  const fields = Object.keys(spec.key);
  if (fields.length !== unique.key.length) return false;
  for (let k = 0; k < fields.length; k += 1) {
    if (fields[k] !== unique.key[k][0] || !sameValue(spec.key[fields[k]], unique.key[k][1])) return false;
  }
  if ((spec.sparse === true || spec.sparse === 1) !== (unique.sparse === true)) return false;
  if (!sameValue(spec.partialFilterExpression, unique.partialFilterExpression)) return false;
  if (simpleCollation(unique.collation) || simpleCollation(spec.collation)) {
    return simpleCollation(unique.collation) && simpleCollation(spec.collation);
  }
  const stated = Object.keys(unique.collation);
  for (let k = 0; k < stated.length; k += 1) {
    if (!sameValue(spec.collation[stated[k]], unique.collation[stated[k]])) return false;
  }
  return true;
}

/** The name of an index in `indexes` with code unique `unique`'s membership, or null. */
function sameMembershipIndex(indexes, unique) {
  if (!Array.isArray(indexes)) return null;
  for (let k = 0; k < indexes.length; k += 1) {
    if (sameMembership(indexes[k], unique)) return indexes[k].name;
  }
  return null;
}

/**
 * The temporary, non-unique twin of code unique `i`, counted and dropped;
 * `indexes` is its collection's listIndexes (or the failure recorded for it).
 */
function checkCodeUnique(dbName, unique, i, indexes) {
  const entry = { i, db: dbName, collection: unique.collection, name: unique.name };
  const key = {};
  for (let k = 0; k < unique.key.length; k += 1) {
    const field = unique.key[k][0];
    // An integer-like name would be reordered by a JS object.
    if (INTEGER_LIKE.test(field)) {
      entry.build = { error: 0 };
      return entry;
    }
    key[field] = unique.key[k][1];
  }
  const spec = { key, name: TEMPORARY_INDEX_PREFIX + i };
  if (unique.sparse === true) spec.sparse = true;
  if (unique.partialFilterExpression !== undefined) spec.partialFilterExpression = unique.partialFilterExpression;
  if (unique.collation !== undefined) spec.collation = unique.collation;
  try {
    run(dbName, { createIndexes: unique.collection, indexes: [spec] });
  } catch (error) {
    const existing = sameMembershipIndex(indexes, unique);
    if (existing === null) {
      entry.build = { error: codeOf(error) };
      return entry;
    }
    entry.build = "existing";
    entry.count = countOf(dbName, unique.collection, existing);
    return entry;
  }
  entry.build = "ok";
  entry.count = countOf(dbName, unique.collection, spec.name);
  try {
    run(dbName, { dropIndexes: unique.collection, index: spec.name });
  } catch (error) {
    // The copy is thrown away after the run; a leftover index changes nothing.
  }
  return entry;
}

function fsyncOf() {
  try {
    run("admin", { fsync: 1 });
    return "ok";
  } catch (error) {
    return { error: codeOf(error) };
  }
}

function main() {
  const { status, plan } = readPlan();
  const out = { schema: SCHEMA, plan: status, fsync: fsyncOf(), databases: [], namespaces: [], code_uniques: [] };
  const names = run("admin", { listDatabases: 1, nameOnly: true })
    .databases.map((d) => d.name)
    .filter((name) => !SYSTEM_DATABASES.includes(name))
    .sort();
  // Per database, each collection's type and its listIndexes.
  const collectionsOf = {};
  for (let d = 0; d < names.length; d += 1) {
    const dbName = names[d];
    const infos = batchOf(run(dbName, { listCollections: 1, nameOnly: false, cursor: CURSOR }))
      .filter((info) => typeof info.name === "string" && !info.name.startsWith("system."))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    collectionsOf[dbName] = Object.create(null);
    for (let c = 0; c < infos.length; c += 1) {
      const type = typeof infos[c].type === "string" ? infos[c].type : "collection";
      const entry = checkCollection(dbName, infos[c].name, type);
      collectionsOf[dbName][infos[c].name] = { type, indexes: entry.indexes };
      out.namespaces.push(entry);
    }
    out.databases.push({ db: dbName, stats: databaseStatsOf(dbName) });
  }
  if (plan !== null) {
    for (let i = 0; i < plan.code_uniques.length; i += 1) {
      const unique = plan.code_uniques[i];
      for (let d = 0; d < plan.databases.length; d += 1) {
        const dbName = plan.databases[d];
        const collections = collectionsOf[dbName];
        if (collections === undefined || !Object.hasOwn(collections, unique.collection)) continue;
        const target = collections[unique.collection];
        if (target.type !== "collection") continue;
        out.code_uniques.push(checkCodeUnique(dbName, unique, i, target.indexes));
      }
    }
  }
  print(EJSON.stringify(out, { relaxed: false }));
}

main();
