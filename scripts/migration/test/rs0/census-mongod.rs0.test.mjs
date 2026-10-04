// The census mongod-side checks on a real mongod 8.0.28 (#3029). The
// synthetic seed archive (lib/synthetic-seed.mjs buildSeedArchive, every code
// contract with its committed indexes) is restored, the committed mongosh
// script runs on the restore with the plan `census.mjs --mongod-plan` prints,
// and the census CLI reads the same archive with that line as
// --mongod-checks, a planted W0 canary and an empty ledger.
//
// The untouched restore must give no mongod blocker and, for every unique
// check scan 6 evaluated, a hinted count equal to its indexed_documents (the
// #3022 I6 acceptance line). Then each negative control changes the restore
// the way drift would, raises its own blocker and is undone before the next.
// Last, a variant seed whose live index for one partial code unique stayed
// non-unique (the Mongoose `index: true` that code made `unique: true`) is
// restored in its place: mongod refuses that unique's twin, and the count
// goes through the live index, still blocking on a drift.
// Every run's outputs and captured output pass the canary scan and hold no
// dbHash md5 and no synthetic value.
//
// Outside the CI glob: it needs a mongod (test/rs0/census-mongod-harness.mjs).
//   CENSUS_MONGOD_BIN=<path to mongod 8.0.28> CENSUS_REQUIRE_MONGO=1 npm run test:census-rs0
// Add CENSUS_MONGORESTORE_BIN=<path to mongorestore> to restore with it.
// .depot/workflows/census-mongod-rs0.yml runs it on the pinned image, with the
// image's own mongorestore and mongosh. Everything here is synthetic.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BSON } from "mongodb";

import {
  archiveSource,
  parseNamespaceMetadata,
  readArchive,
} from "../../../../packages/data-model/src/archive/index.ts";

import { main } from "../../census.mjs";
import { plantCanary, readCanaryToken, scanSinks } from "../../lib/canary-scan.mjs";
import { MONGOD_BLOCKERS, MONGOD_CHECKS_SCRIPT, mongodChecksPlan } from "../../lib/mongod-checks.mjs";
import {
  SYNTHETIC_EMAIL_DOMAIN,
  SYNTHETIC_PHONE_PREFIX,
  SYNTHETIC_STRING_PREFIX,
  buildSeedArchive,
} from "../../lib/synthetic-seed.mjs";
import { loadCodeUniques } from "../../lib/uniqueness.mjs";
import { normalizeSegment } from "../../lib/walker.mjs";
import { loadCodeContracts } from "../../lib/writer-map.mjs";
import { censusMongodTest, startCensusMongod } from "./census-mongod-harness.mjs";

const DB = "gogocash";
const SEED = 3029;
const ARCHIVE_KEY = "mongo/railway-2026-10-01T044029Z.archive.gz";
const SCRIPT = readFileSync(MONGOD_CHECKS_SCRIPT, "utf8");
const PLAN = JSON.stringify(mongodChecksPlan({ expectedDatabases: [DB] }));
const MD5 = /"[0-9a-f]{32}"/g;
const CONTROL_VALUE = `${SYNTHETIC_STRING_PREFIX}census-mongod-control-${SEED}`;

async function* chunks(bytes) {
  yield bytes;
}

/** The archive's index specs per collection, as the census reads them. */
async function archiveIndexes(archive) {
  const indexes = new Map();
  for await (const event of readArchive(archiveSource(chunks(archive)))) {
    if (event.kind !== "prelude") continue;
    for (const entry of event.prelude.namespaces) {
      const metadata = entry.metadata === "" ? {} : parseNamespaceMetadata(entry.metadata);
      indexes.set(entry.collection, metadata.indexes ?? []);
    }
  }
  return indexes;
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const fieldsOf = (unique) => unique.key.map(([field]) => field);

/** True when a document without `field` can never satisfy `condition`. */
function needsPresent(condition) {
  if (typeof condition === "string" || typeof condition === "number" || typeof condition === "boolean") return true;
  if (!isObject(condition)) return false;
  if (condition.$type !== undefined || condition.$exists === true) return true;
  if (["$gt", "$gte", "$lt", "$lte"].some((op) => condition[op] !== undefined && condition[op] !== null)) return true;
  return Array.isArray(condition.$in) && !condition.$in.some((item) => item === null);
}

/** Whether `unique` indexes a document that holds only _id and `present`. */
function indexesOnly(unique, present) {
  const filter = unique.partialFilterExpression;
  if (filter !== undefined) {
    return !Object.entries(filter).some(([field, condition]) => !present.includes(field) && needsPresent(condition));
  }
  // A sparse index skips a document with none of its fields; a full one holds it.
  return unique.sparse === true ? fieldsOf(unique).some((field) => present.includes(field)) : true;
}

/**
 * A partial unique on one string field whose filter only tests that field's
 * type, in a collection no other unique of which would index a document that
 * holds only _id and that field.
 */
function partialControl(uniques, collections) {
  for (const collection of [...collections].sort()) {
    const list = uniques.filter((unique) => unique.collection === collection);
    for (const unique of list) {
      const filter = unique.partialFilterExpression;
      if (unique.key.length !== 1 || unique.collation !== undefined || !isObject(filter)) continue;
      const [field] = fieldsOf(unique);
      const condition = filter[field];
      if (Object.keys(filter).length !== 1 || !isObject(condition) || condition.$type !== "string") continue;
      if (!Object.keys(condition).every((op) => op === "$type" || (op === "$gt" && condition.$gt === ""))) continue;
      if (list.every((other) => other === unique || !indexesOnly(other, [field]))) return { collection, unique, field };
    }
  }
  return null;
}

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "census-mongod-rs0-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const nonzero = (blockers) =>
  Object.fromEntries(MONGOD_BLOCKERS.filter((name) => blockers[name] > 0).map((name) => [name, blockers[name]]));

censusMongodTest("the census mongod checks on a restored synthetic seed archive, with their negative controls", async (t) => {
  const contracts = loadCodeContracts();
  const { archive, summary } = buildSeedArchive(contracts, { seed: SEED, docsPerCollection: 3, db: DB });
  const specs = await archiveIndexes(archive);
  const root = scratch(t);
  const archiveFile = join(root, "seed.archive.gz");
  writeFileSync(archiveFile, archive);
  const ledger = join(root, "entries");
  mkdirSync(ledger);
  const canaryDir = join(root, "canary");
  plantCanary(canaryDir);
  const token = readCanaryToken(canaryDir);

  const mongod = await startCensusMongod();
  t.after(() => mongod.stop());
  const database = mongod.client.db(DB);
  await database.dropDatabase();
  await mongod.restore(archive);

  let runs = 0;
  /** The checks script, then the census CLI with its line over `file`; the outputs are scanned. */
  async function census(file = archiveFile) {
    runs += 1;
    const run = join(root, `run-${runs}`);
    mkdirSync(run, { mode: 0o700 });
    const line = mongod.runChecks(SCRIPT, PLAN);
    const checksFile = join(run, "mongod-checks.json");
    writeFileSync(checksFile, line, { mode: 0o600 });
    const out = join(run, "out");
    const sinks = join(run, "sinks");
    mkdirSync(sinks, { mode: 0o700 });
    let captured = "";
    const status = await main(
      [
        "--archive",
        file,
        "--archive-key",
        ARCHIVE_KEY,
        "--expect-db",
        DB,
        "--source",
        "preview",
        "--out",
        out,
        "--canary-file",
        join(canaryDir, "canary.bson"),
        "--mongod-checks",
        checksFile,
      ],
      { ledgerEntriesDir: ledger, stdout: (text) => (captured += text), stderr: (text) => (captured += text) },
    );
    writeFileSync(join(sinks, "census-output.log"), captured, { mode: 0o600 });
    assert.ok(status === 0 || status === 3, `census exit ${status}`);

    // Every sink passes the W0 canary scan, and none holds an md5 of the line
    // or a synthetic value of the restore.
    const { files, hits } = scanSinks(token, [out, sinks]);
    assert.ok(files > 2);
    assert.equal(hits.length, 0, "a census sink holds the canary token");
    const md5s = [...line.matchAll(MD5)].map((match) => match[0].slice(1, -1));
    assert.ok(md5s.length >= summary.namespaces, "the line holds a dbHash md5 per collection");
    const texts = [captured, ...readdirSync(out, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"))];
    for (const text of texts) {
      for (const md5 of md5s) assert.ok(!text.includes(md5), "a dbHash md5 reached a census output");
      for (const literal of [SYNTHETIC_STRING_PREFIX, SYNTHETIC_EMAIL_DOMAIN, SYNTHETIC_PHONE_PREFIX, CONTROL_VALUE]) {
        assert.ok(!text.includes(literal), "a synthetic value reached a census output");
      }
    }
    const json = JSON.parse(readFileSync(join(out, "census.json"), "utf8"));
    return { json, mongod: json.sections.mongod, line };
  }
  const row = (mongod, collection) => mongod.namespaces.find((r) => r.ns === `${DB}.${collection}`);
  const hinted = (mongod, collection, name) =>
    mongod.hinted.filter((r) => r.ns === `${DB}.${collection}` && r.index.segments[0] === normalizeSegment(name, 0));

  await t.test("an untouched restore: no mongod blocker, and every evaluated unique's hinted count is its indexed_documents", async () => {
    const { json, mongod } = await census();
    assert.deepEqual(nonzero(json.blockers), {});
    assert.equal(mongod.plan, "ok");
    assert.equal(mongod.fsync, "ok");
    assert.equal(mongod.totals.compared, summary.namespaces);
    for (const r of mongod.namespaces) {
      assert.equal(r.status, "compared", r.ns);
      assert.equal(r.validate.status, "valid", r.ns);
      assert.match(r.db_hash, /^hmac:[0-9a-f]{64}$/, r.ns);
      assert.deepEqual(r.documents, { archive: 3, restored: 3, status: "match" }, r.ns);
      assert.equal(r.sizes.count, 3, r.ns);
      assert.equal(r.indexes.status, "match", r.ns);
    }
    assert.equal(mongod.databases.length, 1);
    assert.equal(mongod.databases[0].objects, summary.documents);

    // The I6 cross-check: every unique scan 6 evaluated, counted on mongod.
    // Only the code unique mongod refuses to build (its `$ne` filter, which the
    // seed leaves out of the archive for that reason) has no hinted count.
    const checks = json.sections.uniqueness.namespaces.flatMap((space) => space.checks.map((check) => ({ ns: space.ns, ...check })));
    assert.ok(checks.length >= loadCodeUniques().length - summary.indexes_left_out.length);
    const notBuildable = [];
    for (const check of checks) {
      const label = `${check.ns} ${check.index.segments[0]}`;
      assert.equal(check.status, "evaluated", label);
      const [match, ...rest] = mongod.hinted.filter(
        (r) => r.ns === check.ns && r.index.segments[0] === check.index.segments[0] && r.source === check.source,
      );
      assert.equal(rest.length, 0, label);
      assert.equal(match?.indexed_documents, check.indexed_documents, label);
      if (match.status === "not_buildable") {
        notBuildable.push(`${check.ns.slice(DB.length + 1)}.${check.index.segments[0]}`);
        continue;
      }
      assert.equal(match.status, "match", label);
      assert.equal(match.hinted_documents, check.indexed_documents, label);
      if (check.source === "live_and_code") assert.equal(match.code_hinted_documents, check.indexed_documents, label);
    }
    assert.deepEqual(notBuildable, summary.indexes_left_out);
    assert.ok(mongod.hinted.every((r) => r.status !== "no_census_check"));
  });

  await t.test("an index dropped after the restore gives restored_index_mismatch", async () => {
    const collection = [...specs.keys()].sort().find((name) => specs.get(name).some((s) => s.name !== "_id_" && s.unique !== true));
    assert.ok(collection, "the seed archive holds a non-unique index");
    const spec = specs.get(collection).find((s) => s.name !== "_id_" && s.unique !== true);
    await database.collection(collection).dropIndex(spec.name);
    try {
      const { json, mongod } = await census();
      assert.deepEqual(nonzero(json.blockers), { restored_index_mismatch: 1 });
      assert.deepEqual(row(mongod, collection).indexes.mismatches, [
        { index: { segments: [normalizeSegment(spec.name, 0)] }, status: "missing_on_restore" },
      ]);
    } finally {
      await database.command({ createIndexes: collection, indexes: [spec] });
    }
  });

  const control = partialControl(loadCodeUniques(), specs.keys());
  assert.ok(control, "the code contracts hold a partial unique the controls can enter");

  await t.test("a document inserted into a partial unique's filter after the dump gives indexed_count_mismatch", async () => {
    const _id = new BSON.ObjectId();
    await database.collection(control.collection).insertOne({ _id, [control.field]: CONTROL_VALUE });
    try {
      const { json, mongod } = await census();
      // The insert adds a document too, so the collection's count drifts with it.
      assert.deepEqual(nonzero(json.blockers), { count_mismatch: 1, indexed_count_mismatch: 1 });
      const [entered] = hinted(mongod, control.collection, control.unique.name);
      assert.equal(entered.status, "mismatch");
      assert.equal(entered.hinted_documents, entered.indexed_documents + 1);
      assert.deepEqual(row(mongod, control.collection).documents, { archive: 3, restored: 4, status: "mismatch" });
    } finally {
      await database.collection(control.collection).deleteOne({ _id });
    }
  });

  await t.test("a document moved out of a partial unique's filter, the count unchanged, gives indexed_count_mismatch alone", async () => {
    const target = database.collection(control.collection);
    const before = await target.findOne({ [control.field]: { $type: "string" } }, { projection: { [control.field]: 1 } });
    assert.ok(before, "a seeded document is in the partial unique");
    await target.updateOne({ _id: before._id }, { $set: { [control.field]: 1 } });
    try {
      const { json, mongod } = await census();
      assert.deepEqual(nonzero(json.blockers), { indexed_count_mismatch: 1 });
      const [left] = hinted(mongod, control.collection, control.unique.name);
      assert.equal(left.status, "mismatch");
      assert.equal(left.hinted_documents, left.indexed_documents - 1);
    } finally {
      await target.updateOne({ _id: before._id }, { $set: { [control.field]: before[control.field] } });
    }
  });

  await t.test("a count drift gives count_mismatch", async () => {
    // A collection none of whose uniques would hold a document with only _id.
    const uniques = loadCodeUniques();
    const collection = [...specs.keys()]
      .sort()
      .find((name) => uniques.filter((unique) => unique.collection === name).every((unique) => !indexesOnly(unique, ["_id"])));
    assert.ok(collection, "the seed archive holds a collection a bare document cannot reach a unique of");
    const _id = new BSON.ObjectId();
    await database.collection(collection).insertOne({ _id });
    try {
      const { json, mongod } = await census();
      assert.deepEqual(nonzero(json.blockers), { count_mismatch: 1 });
      assert.deepEqual(row(mongod, collection).documents, { archive: 3, restored: 4, status: "mismatch" });
    } finally {
      await database.collection(collection).deleteOne({ _id });
    }
  });

  await t.test("a code unique whose live index stayed non-unique is counted through that index, and a drift still blocks", async () => {
    const variant = structuredClone(contracts);
    const index = variant
      .find((contract) => contract.namespace.collection === control.collection)
      .indexes.find((candidate) => candidate.name === control.unique.name);
    index.unique = false;
    const { archive: plain } = buildSeedArchive(variant, { seed: SEED, docsPerCollection: 3, db: DB });
    const plainFile = join(root, "seed-non-unique.archive.gz");
    writeFileSync(plainFile, plain);
    await database.dropDatabase();
    await mongod.restore(plain);
    /** The script's entry for the control's code unique, and its cross-check row. */
    const counted = ({ mongod: section, line }) => {
      const entry = BSON.EJSON.parse(line.trim(), { relaxed: true }).code_uniques.find((u) => u.name === control.unique.name);
      const [row] = hinted(section, control.collection, control.unique.name);
      return { build: entry.build, source: row.source, status: row.status, hinted: row.hinted_documents, indexed: row.indexed_documents };
    };
    try {
      // Scan 6 sources the check "code"; mongod refuses the non-unique twin
      // as a duplicate of the live index, and the count goes through that.
      let run = await census(plainFile);
      assert.deepEqual(nonzero(run.json.blockers), {});
      let found = counted(run);
      assert.deepEqual([found.build, found.source, found.status, found.hinted], ["existing", "code", "match", found.indexed]);

      const target = database.collection(control.collection);
      const before = await target.findOne({ [control.field]: { $type: "string" } }, { projection: { _id: 1 } });
      assert.ok(before, "a seeded document is in the partial index");
      await target.updateOne({ _id: before._id }, { $set: { [control.field]: 1 } });
      run = await census(plainFile);
      assert.deepEqual(nonzero(run.json.blockers), { indexed_count_mismatch: 1 });
      found = counted(run);
      assert.deepEqual([found.build, found.source, found.status, found.hinted], ["existing", "code", "mismatch", found.indexed - 1]);
    } finally {
      await database.dropDatabase();
      await mongod.restore(archive);
    }
  });
});
