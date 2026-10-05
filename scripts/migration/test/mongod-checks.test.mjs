// The census mongod-side checks (#3029): the committed mongosh script, its
// strict parser and the `mongod` section, without a mongod. The script runs
// unchanged (runMongoshScript) against a model of the census fixture as a
// restored mongod would answer it; each test changes the model the way a
// negative control changes a real restore. The real mongod tier is
// test/rs0/census-mongod.rs0.test.mjs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test from "node:test";

import { BSON } from "mongodb";

import { parseNamespaceMetadata } from "../../../packages/data-model/src/archive/index.ts";

import { censusFromArchive, main } from "../census.mjs";
import { createCensus } from "../lib/engine.mjs";
import { createRunKey } from "../lib/hmac-ids.mjs";
import {
  MONGOD_BLOCKERS,
  MONGOD_CHECKS_SCRIPT,
  MongodChecksError,
  createMongodChecksScan,
  crossCheckIndexedDocuments,
  mongodChecksPlan,
  parseMongodChecks,
} from "../lib/mongod-checks.mjs";
import { createUniquenessScan, loadCodeUniques } from "../lib/uniqueness.mjs";
import { CANARIES, FIXTURE_DB, INDEX_CANARIES, fixtureArchive, fixtureNamespaces } from "./fixtures/synthetic-archive-writer.mjs";
import { runMongoshScript } from "./rs0/census-mongod-harness.mjs";

const SCRIPT = readFileSync(MONGOD_CHECKS_SCRIPT, "utf8");
const CODE_UNIQUES = loadCodeUniques();
const TEMPORARY = /^census_mongod_code_(\d+)$/;
const PLAN = JSON.stringify(mongodChecksPlan({ expectedDatabases: [FIXTURE_DB] }));
const HMAC_IDS = /hmac:[0-9a-f]{64}/g;
const SECRET_MESSAGE = "canary-server-message dup key: { phone: \"+66800000001\" }";
const ID_INDEX = Object.freeze({ v: 2, key: { _id: 1 }, name: "_id_" });

async function* chunks(bytes) {
  yield bytes;
}

const clone = (value) => structuredClone(value);
const md5Of = (ns) => createHash("md5").update(`synthetic:${ns}`).digest("hex");
const failure = (code) => Object.assign(new Error(SECRET_MESSAGE), { code, errmsg: SECRET_MESSAGE });

let baseline;
/** The census of the fixture alone: its counts and scan 6's indexed_documents. */
async function baselineCensus() {
  baseline ??= await censusFromArchive(chunks(fixtureArchive()), {
    runKey: createRunKey(),
    expectedDatabases: [FIXTURE_DB],
  });
  return baseline;
}

const VALID = Object.freeze({
  valid: true,
  nInvalidDocuments: 0,
  nNonCompliantDocuments: 0,
  corruptRecords: [],
  warnings: [],
  errors: [],
  extraIndexEntries: [],
  missingIndexEntries: [],
});

/**
 * A restored mongod holding `spaces` ({ db, collection, type, indexes,
 * documents }), valid throughout. `refuseBuild` maps a code unique's name to
 * the server code its temporary twin's build fails with.
 */
function modelOf(spaces) {
  const namespaces = new Map();
  for (const space of spaces) {
    namespaces.set(`${space.db}.${space.collection}`, { ...space, validate: clone(VALID), indexed: new Map() });
  }
  return { namespaces, fail: new Map(), refuseBuild: new Map() };
}

/**
 * The fixture as a faithful restore answers the script: the archive's
 * namespaces, documents and index specs, valid collections, and every hinted
 * count equal to the evaluator's.
 */
async function fixtureModel() {
  const result = await baselineCensus();
  const model = modelOf(
    fixtureNamespaces().map((entry) => ({
      db: entry.db,
      collection: entry.collection,
      type: entry.type,
      // As mongosh hands a reply over: numbers promoted, other types kept.
      indexes: BSON.EJSON.parse(entry.metadata, { relaxed: true }).indexes,
      documents: result.namespaces.find((n) => n.ns === `${entry.db}.${entry.collection}`)?.documents ?? 0,
    })),
  );
  for (const space of result.sections.uniqueness.namespaces) {
    for (const check of space.checks) {
      if (check.status !== "evaluated") continue;
      const name = check.index.segments[0];
      const target = model.namespaces.get(space.ns);
      if (check.source !== "code") target.indexed.set(`live:${name}`, check.indexed_documents);
      if (check.source !== "live") target.indexed.set(`code:${name}`, check.indexed_documents);
    }
  }
  return model;
}

/**
 * runCommand for the script over `model`, whose plan holds `uniques`;
 * `model.fail` maps "command:ns" to a server code (the fsync's ns is
 * "admin.1"). A hint to a temporary twin counts `code:<unique>`, any other
 * hint `live:<index>`.
 */
function fakeMongod(model, uniques = CODE_UNIQUES) {
  return (dbName, command) => {
    const verb = Object.keys(command)[0];
    const ns = `${dbName}.${verb === "dbHash" ? command.collections[0] : command[verb]}`;
    const space = model.namespaces.get(ns);
    const code = model.fail.get(`${verb}:${ns}`);
    if (code !== undefined) throw failure(code);
    const batch = (firstBatch) => ({ cursor: { id: BSON.Long.fromNumber(0), firstBatch }, ok: 1 });
    switch (verb) {
      case "fsync":
        return { ok: 1 };
      case "listDatabases":
        return { databases: [...new Set([...model.namespaces.values()].map((s) => s.db))].map((name) => ({ name })), ok: 1 };
      case "listCollections":
        return batch(
          [...model.namespaces.values()].filter((s) => s.db === dbName).map((s) => ({ name: s.collection, type: s.type })),
        );
      case "validate":
        return { ...clone(space.validate), ok: 1 };
      case "dbHash":
        return { collections: { [space.collection]: md5Of(ns) }, ok: 1 };
      case "aggregate": {
        let n = space.documents;
        if (command.hint !== undefined) {
          const temporary = TEMPORARY.exec(command.hint);
          const key = temporary ? `code:${uniques[Number(temporary[1])].name}` : `live:${command.hint}`;
          if (model.fail.has(`hint:${ns}:${command.hint}`)) throw failure(model.fail.get(`hint:${ns}:${command.hint}`));
          n = space.indexed.get(key) ?? 0;
        }
        return batch(n === 0 ? [] : [{ n }]);
      }
      case "collStats":
        // A Long and a fractional average, as mongod may send them.
        return { count: BSON.Long.fromNumber(space.documents), size: 1000, storageSize: 4096, totalIndexSize: 8192, avgObjSize: 37.5, ok: 1 };
      case "listIndexes":
        // As is: a structured clone would drop the BSON wrappers' types.
        return batch(space.indexes);
      case "dbStats":
        return { collections: 4, objects: 10, dataSize: 1000, storageSize: 4096, indexSize: 8192, totalSize: 12288, ok: 1 };
      case "createIndexes": {
        const i = Number(TEMPORARY.exec(command.indexes[0].name)[1]);
        if (model.refuseBuild.has(uniques[i].name)) throw failure(model.refuseBuild.get(uniques[i].name));
        return { ok: 1 };
      }
      case "dropIndexes":
        return { ok: 1 };
      default:
        throw failure(59);
    }
  };
}

function checksLine(model, env = { CENSUS_MONGOD_PLAN: PLAN }) {
  return runMongoshScript(SCRIPT, { runCommand: fakeMongod(model), env });
}

/** Index specs as the census parses an archive's metadata (canonical EJSON). */
const archiveSpecs = (indexes) => parseNamespaceMetadata(JSON.stringify({ indexes })).indexes;

/**
 * The `mongod` section, cross-checked, for one collection (profiles) that
 * holds `indexes` and `documents` on both sides: scan 6 with `uniques` as
 * the code contracts, and the script over a model of the restore with the
 * plan of those uniques, changed by `change` first.
 */
function crossChecked({ uniques = [], indexes = [ID_INDEX], documents, change = () => {} }) {
  const model = modelOf([
    { db: FIXTURE_DB, collection: "profiles", type: "collection", indexes: clone(indexes), documents: documents.length },
  ]);
  change(model);
  const plan = JSON.stringify(mongodChecksPlan({ expectedDatabases: [FIXTURE_DB], codeUniques: uniques }));
  const line = runMongoshScript(SCRIPT, { runCommand: fakeMongod(model, uniques), env: { CENSUS_MONGOD_PLAN: plan } });
  const checks = parseMongodChecks(line, { codeUniques: uniques, expectedDatabases: [FIXTURE_DB] });
  const census = createCensus({
    runKey: createRunKey(),
    scans: [createUniquenessScan({ intended: uniques }), createMongodChecksScan(checks)],
  });
  census.namespace(`${FIXTURE_DB}.profiles`, { type: "collection", options: {}, indexes: archiveSpecs(indexes) });
  for (const document of documents) census.push(`${FIXTURE_DB}.profiles`, BSON.serialize(document));
  return crossCheckIndexedDocuments(census.finish()).sections.mongod;
}

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "census-mongod-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The census CLI over the fixture with the line as --mongod-checks, in this process. */
async function censusWith(t, line, extra = []) {
  const dir = scratch(t);
  const file = join(dir, "mongod-checks.json");
  writeFileSync(file, line);
  const out = join(dir, "out");
  let stdout = "";
  let stderr = "";
  const status = await main(["--fixture", "--source", "preview", "--out", out, "--mongod-checks", file, ...extra], {
    stdout: (text) => (stdout += text),
    stderr: (text) => (stderr += text),
  });
  const json = existsSync(join(out, "census.json")) ? JSON.parse(readFileSync(join(out, "census.json"), "utf8")) : null;
  return { status, stdout, stderr, out, json, mongod: json?.sections?.mongod };
}

const nonzero = (blockers) => Object.fromEntries(Object.entries(blockers).filter(([, n]) => n > 0));
const row = (mongod, ns) => mongod.namespaces.find((r) => r.ns === ns);
const hinted = (mongod, ns, name) => mongod.hinted.filter((r) => r.ns === ns && r.index.segments[0] === name);

/** Every file the run wrote, plus stdout and stderr, as text. */
function outputs(run) {
  const files = readdirSync(run.out, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  return [run.stdout, run.stderr, ...files.map((file) => readFileSync(file, "utf8"))];
}

test("an untouched restore of the fixture gives no mongod blocker and a match for every evaluated unique", async (t) => {
  const run = await censusWith(t, checksLine(await fixtureModel()));
  assert.equal(run.status, 3, run.stderr); // the fixture's two deliberate census blockers
  const { mongod } = run;
  assert.deepEqual(mongod.blockers, Object.fromEntries(MONGOD_BLOCKERS.map((name) => [name, 0])));
  for (const name of MONGOD_BLOCKERS) assert.equal(run.json.blockers[name], 0, name);
  assert.equal(mongod.plan, "ok");
  assert.equal(mongod.fsync, "ok");

  // The system database and the view are not compared; everything else is.
  assert.deepEqual(
    mongod.namespaces.map((r) => [r.ns, r.status]),
    [
      [`${FIXTURE_DB}.census_edges`, "compared"],
      [`${FIXTURE_DB}.rate_limit_hits`, "compared"],
      [`${FIXTURE_DB}.usermycashbacks`, "compared"],
      [`${FIXTURE_DB}.users`, "compared"],
      [`${FIXTURE_DB}.users_view`, "not_compared"],
      [`${FIXTURE_DB}.withdraws`, "compared"],
      ["scratch.tmp", "compared"],
    ],
  );
  const users = row(mongod, `${FIXTURE_DB}.users`);
  assert.equal(users.validate.status, "valid");
  assert.match(users.db_hash, /^hmac:[0-9a-f]{64}$/);
  assert.deepEqual(users.documents, { archive: 5, restored: 5, status: "match" });
  assert.deepEqual(users.sizes, { count: 5, size: 1000, storage_size: 4096, total_index_size: 8192, avg_obj_size: 37 });
  assert.deepEqual(users.indexes, { archive: 5, restored: 5, mismatches: [], status: "match" });
  assert.deepEqual(mongod.databases.map((d) => d.db), [FIXTURE_DB, "scratch"]);

  // Every unique check scan 6 evaluated has its hinted count, and it agrees:
  // live, live-and-code (also on its code twin) and code-only alike.
  const checks = run.json.sections.uniqueness.namespaces.flatMap((s) => s.checks.map((c) => ({ ns: s.ns, ...c })));
  const evaluated = checks.filter((c) => c.status === "evaluated");
  assert.ok(evaluated.length >= 4);
  for (const check of evaluated) {
    const [match] = hinted(mongod, check.ns, check.index.segments[0]).filter((r) => r.source === check.source);
    assert.equal(match?.status, "match", `${check.ns} ${check.index.segments[0]} (${check.source})`);
    assert.equal(match.hinted_documents, check.indexed_documents);
  }
  const sources = new Set(evaluated.map((c) => c.source));
  assert.deepEqual([...sources].sort(), ["code", "live", "live_and_code"]);
  const [referral] = hinted(mongod, `${FIXTURE_DB}.users`, "uniq_user_referral_code");
  assert.equal(referral.source, "live_and_code");
  assert.equal(referral.code_hinted_documents, referral.indexed_documents);
  // The case-insensitive code unique the live index does not match is counted
  // on its temporary twin.
  const [ci] = hinted(mongod, `${FIXTURE_DB}.withdraws`, "uniq_withdraw_tx_hash_ci");
  assert.deepEqual([ci.source, ci.status], ["code", "match"]);
  assert.ok(mongod.hinted.every((r) => ["match", "no_census_check"].includes(r.status)));
});

test("each negative control raises its own blocker, on its own namespace", async (t) => {
  const cases = [
    {
      name: "a count drift",
      change: (m) => (m.namespaces.get("scratch.tmp").documents += 1),
      blockers: { count_mismatch: 1 },
      check: (mongod) =>
        assert.deepEqual(row(mongod, "scratch.tmp").documents, { archive: 1, restored: 2, status: "mismatch" }),
    },
    {
      name: "an index dropped after the restore",
      change: (m) => {
        const withdraws = m.namespaces.get(`${FIXTURE_DB}.withdraws`);
        withdraws.indexes = withdraws.indexes.filter((spec) => spec.name !== "user_id_1");
      },
      blockers: { restored_index_mismatch: 1 },
      check: (mongod) =>
        assert.deepEqual(row(mongod, `${FIXTURE_DB}.withdraws`).indexes.mismatches, [
          { index: { segments: ["user_id_1"] }, status: "missing_on_restore" },
        ]),
    },
    {
      name: "a document in a partial unique's filter after the dump",
      change: (m) => {
        const users = m.namespaces.get(`${FIXTURE_DB}.users`);
        users.indexed.set("live:phone_1", users.indexed.get("live:phone_1") + 1);
      },
      blockers: { indexed_count_mismatch: 1 },
      check: (mongod) => {
        const [phone] = hinted(mongod, `${FIXTURE_DB}.users`, "phone_1");
        assert.equal(phone.status, "mismatch");
        assert.equal(phone.hinted_documents, phone.indexed_documents + 1);
      },
    },
    {
      name: "invalid documents",
      change: (m) => {
        const validate = m.namespaces.get(`${FIXTURE_DB}.usermycashbacks`).validate;
        validate.valid = false;
        validate.nInvalidDocuments = 2;
        validate.corruptRecords = [1];
      },
      blockers: { validate_invalid_documents: 3 },
      check: (mongod) => {
        const { validate } = row(mongod, `${FIXTURE_DB}.usermycashbacks`);
        assert.deepEqual([validate.status, validate.invalid_documents, validate.corrupt_records], ["invalid", 2, 1]);
      },
    },
    {
      name: "a validate that is not valid, every count 0",
      change: (m) => (m.namespaces.get(`${FIXTURE_DB}.usermycashbacks`).validate.valid = false),
      blockers: { validate_invalid_documents: 1 },
      check: (mongod) => assert.equal(row(mongod, `${FIXTURE_DB}.usermycashbacks`).validate.status, "invalid"),
    },
    {
      name: "an extra index entry",
      change: (m) => (m.namespaces.get(`${FIXTURE_DB}.usermycashbacks`).validate.extraIndexEntries = [1]),
      blockers: { validate_invalid_documents: 1 },
      check: (mongod) => {
        const { validate } = row(mongod, `${FIXTURE_DB}.usermycashbacks`);
        assert.deepEqual([validate.status, validate.extra_index_entries], ["invalid", 1]);
      },
    },
    {
      name: "a missing index entry",
      change: (m) => (m.namespaces.get(`${FIXTURE_DB}.usermycashbacks`).validate.missingIndexEntries = [1]),
      blockers: { validate_invalid_documents: 1 },
      check: (mongod) => {
        const { validate } = row(mongod, `${FIXTURE_DB}.usermycashbacks`);
        assert.deepEqual([validate.status, validate.missing_index_entries], ["invalid", 1]);
      },
    },
    {
      // validate can skip a table it finds in use and say so only in a
      // warning, so without the checkpoint no validate is proven.
      name: "a failed fsync",
      change: (m) => m.fail.set("fsync:admin.1", 13),
      blockers: { validate_invalid_documents: 1 },
      check: (mongod) => {
        assert.equal(mongod.fsync, "failed");
        assert.ok(mongod.namespaces.filter((r) => r.status === "compared").every((r) => r.validate.status === "valid"));
      },
    },
    {
      name: "a live-and-code unique whose code twin counts otherwise",
      change: (m) => {
        const users = m.namespaces.get(`${FIXTURE_DB}.users`);
        users.indexed.set("code:uniq_user_referral_code", users.indexed.get("code:uniq_user_referral_code") + 1);
      },
      blockers: { indexed_count_mismatch: 1 },
      check: (mongod) => {
        const [referral] = hinted(mongod, `${FIXTURE_DB}.users`, "uniq_user_referral_code");
        assert.deepEqual(
          [referral.source, referral.status, referral.hinted_documents, referral.code_hinted_documents],
          ["live_and_code", "mismatch", referral.indexed_documents, referral.indexed_documents + 1],
        );
      },
    },
    {
      name: "a collection only on the restore",
      change: (m) =>
        m.namespaces.set("scratch.extra", {
          db: "scratch",
          collection: "extra",
          type: "collection",
          indexes: [ID_INDEX],
          documents: 0,
          validate: clone(VALID),
          indexed: new Map(),
        }),
      blockers: { count_mismatch: 1 },
      check: (mongod) =>
        assert.deepEqual(row(mongod, "scratch.extra"), { ns: "scratch.extra", status: "restored_only", kind: "collection" }),
    },
    {
      name: "a collection in the archive that is a view on the restore",
      change: (m) => (m.namespaces.get("scratch.tmp").type = "view"),
      blockers: { count_mismatch: 1 },
      check: (mongod) => assert.deepEqual(row(mongod, "scratch.tmp"), { ns: "scratch.tmp", status: "type_mismatch", kind: "view" }),
    },
  ];
  for (const { name, change, blockers, check } of cases) {
    const model = await fixtureModel();
    change(model);
    const run = await censusWith(t, checksLine(model));
    assert.equal(run.status, 3, `${name}: ${run.stderr}`);
    assert.deepEqual(nonzero(run.mongod.blockers), blockers, name);
    for (const [blocker, n] of Object.entries(blockers)) assert.equal(run.json.blockers[blocker], n, name);
    check(run.mongod);
  }
});

test("index specs compare as mongod restores them, and a difference names the option only", async (t) => {
  const model = await fixtureModel();
  const users = model.namespaces.get(`${FIXTURE_DB}.users`);
  const withdraws = model.namespaces.get(`${FIXTURE_DB}.withdraws`);
  const rate = model.namespaces.get(`${FIXTURE_DB}.rate_limit_hits`);
  const tx = withdraws.indexes.find((spec) => spec.name === "tx_hash_1");
  // mongod fills a collation's defaults in; the archive's stated fields match.
  tx.collation = { ...tx.collation, caseLevel: false, caseFirst: "off", alternate: "non-ignorable", version: "57.1" };
  // A filter literal that differs from the archive's, and an index only the
  // restore has.
  users.indexes.find((spec) => spec.name === "nickname_1").partialFilterExpression = { nickname: { $gt: INDEX_CANARIES[0] } };
  users.indexes.push({ v: 2, key: { canary_extra: 1 }, name: "canary_extra_1" });
  // A TTL as a double, which is the same number.
  rate.indexes.find((spec) => spec.name === "expiresAt_1").expireAfterSeconds = new BSON.Double(0);
  const run = await censusWith(t, checksLine(model));
  assert.deepEqual(nonzero(run.mongod.blockers), { restored_index_mismatch: 2 });
  assert.deepEqual(row(run.mongod, `${FIXTURE_DB}.users`).indexes.mismatches, [
    { index: { segments: ["canary_extra_1"] }, status: "extra_on_restore" },
    { index: { segments: ["nickname_1"] }, status: "definition_differs", options: ["partialFilterExpression"] },
  ]);
  assert.equal(row(run.mongod, `${FIXTURE_DB}.withdraws`).indexes.status, "match");
  assert.equal(row(run.mongod, `${FIXTURE_DB}.rate_limit_hits`).indexes.status, "match");
  for (const text of outputs(run)) {
    for (const literal of INDEX_CANARIES) assert.ok(!text.includes(literal), "a partial filter literal reached an output");
  }
});

test("a spec matches what mongod stores for it; any other difference is named by its option", () => {
  const ID = ID_INDEX;
  // The archive side as the census parses metadata (canonical EJSON), the
  // restored side as listIndexes returns it.
  const archive = archiveSpecs;
  const text = { v: 2, key: { bio: "text", country: 1 }, name: "bio_text" };
  const storedText = {
    v: 2,
    key: { _fts: "text", _ftsx: 1, country: 1 },
    name: "bio_text",
    weights: { bio: 1 },
    default_language: "english",
    language_override: "language",
    textIndexVersion: 3,
  };
  const ci = { v: 2, key: { tx: 1 }, name: "tx_1", unique: true, collation: { locale: "en", strength: 2 } };
  const filledCi = { ...ci, collation: { ...ci.collation, caseLevel: false, caseFirst: "off", numericOrdering: false, version: "57.1" } };
  const compare = (archived, restored) => {
    const model = modelOf([{ db: FIXTURE_DB, collection: "profiles", type: "collection", indexes: restored, documents: 0 }]);
    const checks = parseMongodChecks(checksLine(model), { expectedDatabases: [FIXTURE_DB] });
    const census = createCensus({ runKey: createRunKey(), scans: [createMongodChecksScan(checks)] });
    census.namespace(`${FIXTURE_DB}.profiles`, { type: "collection", options: {}, indexes: archive(archived) });
    return census.finish().sections.mongod.namespaces[0].indexes;
  };
  assert.deepEqual(compare([ID, text, ci], [ID, storedText, filledCi]), { archive: 3, restored: 3, mismatches: [], status: "match" });
  // The simple locale is no collation: mongod stores none for it (seen on a
  // real 8.0.28 restore of the seed archive, whose specs come from code).
  const simple = { v: 2, key: { recipient: 1 }, name: "recipient_1", unique: true, collation: { locale: "simple" } };
  const { collation: _simple, ...storedSimple } = simple;
  assert.deepEqual(compare([ID, simple], [ID, storedSimple]), { archive: 2, restored: 2, mismatches: [], status: "match" });
  assert.deepEqual(
    compare([ID, { ...simple, collation: { locale: "en" } }], [ID, storedSimple]).mismatches.map((m) => m.options),
    [["collation"]],
  );
  const cases = [
    ["a weight", { ...storedText, weights: { bio: 2 } }, ci, ["weights"]],
    ["a collation the archive states", storedText, { ...filledCi, collation: { ...filledCi.collation, strength: 1 } }, ["collation"]],
    ["unique lost", storedText, { ...filledCi, unique: undefined }, ["unique"]],
    ["a key direction", storedText, { ...filledCi, key: { tx: -1 } }, ["key"]],
    ["an option the list does not name", storedText, { ...filledCi, canaryOption: true }, ["other"]],
  ];
  for (const [name, restoredText, restoredCi, options] of cases) {
    const restored = [ID, restoredText, JSON.parse(JSON.stringify(restoredCi))];
    const { mismatches, status } = compare([ID, text, ci], restored);
    assert.equal(status, "mismatch", name);
    assert.deepEqual(mismatches.map((m) => m.options), [options], name);
  }
});

test("a failed command is recorded by its server code, never by its message, and fails closed", async (t) => {
  const model = await fixtureModel();
  model.fail.set(`validate:${FIXTURE_DB}.users`, 26);
  model.fail.set(`aggregate:scratch.tmp`, 50);
  model.fail.set(`listIndexes:${FIXTURE_DB}.withdraws`, 13);
  model.fail.set(`dbHash:${FIXTURE_DB}.rate_limit_hits`, 72);
  model.fail.set(`hint:${FIXTURE_DB}.users:email_1`, 2);
  const line = checksLine(model);
  assert.ok(!line.includes("canary-server-message"), "the script must not record a server message");
  assert.ok(!line.includes(CANARIES[3]), "the script must not record a quoted value");
  const run = await censusWith(t, line);
  // Without listIndexes the script cannot name withdraws' live unique, so its
  // hinted count is missing too: both fail closed.
  assert.deepEqual(nonzero(run.mongod.blockers), {
    count_mismatch: 1,
    indexed_count_mismatch: 2,
    restored_index_mismatch: 1,
    validate_invalid_documents: 1,
  });
  assert.deepEqual(row(run.mongod, `${FIXTURE_DB}.withdraws`).indexes, { archive: 5, status: "failed", server_code: 13 });
  const [tx] = hinted(run.mongod, `${FIXTURE_DB}.withdraws`, "tx_hash_1");
  assert.equal(tx.status, "not_counted");
  assert.deepEqual(row(run.mongod, `${FIXTURE_DB}.users`).validate, { status: "failed", server_code: 26 });
  assert.deepEqual(row(run.mongod, "scratch.tmp").documents, { archive: 1, status: "failed", server_code: 50 });
  assert.deepEqual(row(run.mongod, `${FIXTURE_DB}.rate_limit_hits`).db_hash, { status: "failed", server_code: 72 });
  const [email] = hinted(run.mongod, `${FIXTURE_DB}.users`, "email_1");
  assert.deepEqual([email.status, email.server_code], ["not_counted", 2]);
});

test("a code twin that fails to build blocks, unless an index with its definition exists or mongod refuses its filter outright", async (t) => {
  // A buildable code-only unique whose twin fails (IndexOptionsConflict, the
  // index cap, no answer) and no index with its definition: not counted.
  for (const code of [85, 67, 0]) {
    const model = await fixtureModel();
    model.refuseBuild.set("uniq_withdraw_tx_hash_ci", code);
    const run = await censusWith(t, checksLine(model));
    assert.deepEqual(nonzero(run.mongod.blockers), { indexed_count_mismatch: 1 }, `code ${code}`);
    const [ci] = hinted(run.mongod, `${FIXTURE_DB}.withdraws`, "uniq_withdraw_tx_hash_ci");
    assert.deepEqual([ci.source, ci.status, ci.server_code], ["code", "not_counted", code]);
  }

  // The Mongoose shape: code made an index unique that the restore still
  // holds as a non-unique index with the same key, sparseness, filter and
  // collation, so mongod refuses the twin as its duplicate (85). The script
  // counts through that index instead, and a drift still blocks. The index
  // is not in the archive, so it is a restored-index mismatch as well.
  const unique = CODE_UNIQUES.find((u) => u.name === "uniq_withdraw_tx_hash_ci");
  const plain = {
    v: 2,
    key: { tx_hash: 1 },
    name: "tx_hash_ci_plain",
    // As mongod lists it: the locale's defaults filled in; the filter is
    // compared in any key order.
    collation: { ...unique.collation, caseLevel: false, caseFirst: "off", alternate: "non-ignorable", version: "57.1" },
    partialFilterExpression: { tx_hash: { $gt: "", $type: "string", $exists: true } },
  };
  const cases = [
    { name: "the same definition", spec: plain, drift: 0, status: "match" },
    { name: "the same definition, drifted", spec: plain, drift: 1, status: "mismatch" },
    // Sparseness changes what an index holds: such an index is not used.
    { name: "another sparseness", spec: { ...plain, sparse: true }, drift: 0, status: "not_counted" },
  ];
  for (const { name, spec, drift, status } of cases) {
    const model = await fixtureModel();
    model.refuseBuild.set(unique.name, 85);
    const withdraws = model.namespaces.get(`${FIXTURE_DB}.withdraws`);
    withdraws.indexes.push(spec);
    withdraws.indexed.set(`live:${spec.name}`, withdraws.indexed.get(`code:${unique.name}`) + drift);
    const run = await censusWith(t, checksLine(model));
    const blockers = status === "match" ? { restored_index_mismatch: 1 } : { indexed_count_mismatch: 1, restored_index_mismatch: 1 };
    assert.deepEqual(nonzero(run.mongod.blockers), blockers, name);
    const [ci] = hinted(run.mongod, `${FIXTURE_DB}.withdraws`, unique.name);
    assert.deepEqual([ci.source, ci.status], ["code", status], name);
    if (status !== "not_counted") assert.equal(ci.hinted_documents, ci.indexed_documents + drift, name);
  }

  // Only a filter mongod refuses for every partial index ($ne here) makes a
  // failed build "not_buildable", which does not block: mongod can hold no
  // such index, so there is no membership to compare.
  const uniques = [
    {
      collection: "profiles",
      name: "uniq_profile_contact",
      key: [["contact", 1]],
      unique: true,
      sparse: false,
      partialFilterExpression: { contact: { $type: "string" }, status: { $ne: "used" } },
    },
    {
      collection: "profiles",
      name: "uniq_profile_code",
      key: [["code", 1]],
      unique: true,
      sparse: false,
      partialFilterExpression: { $or: [{ code: { $type: "string" } }, { code: { $exists: true, $in: [1, 2] } }] },
    },
  ];
  const mongod = crossChecked({
    uniques,
    documents: [{ _id: 1, contact: "c", code: "d", status: "new" }],
    change: (m) => uniques.forEach((u) => m.refuseBuild.set(u.name, 67)),
  });
  const statusOf = (name) => {
    const [r] = mongod.hinted.filter((h) => h.index.segments[0] === name);
    return [r.source, r.status, r.server_code];
  };
  assert.deepEqual(statusOf("uniq_profile_contact"), ["code", "not_buildable", 67]);
  assert.deepEqual(statusOf("uniq_profile_code"), ["code", "not_counted", 67]);
  assert.equal(mongod.blockers.indexed_count_mismatch, 1);
});

test("without the plan every code-only check fails closed", async (t) => {
  const model = await fixtureModel();
  for (const env of [{}, { CENSUS_MONGOD_PLAN: "{not json" }, { CENSUS_MONGOD_PLAN: '{"schema":"other"}' }]) {
    const run = await censusWith(t, checksLine(model, env));
    assert.equal(run.mongod.plan, env.CENSUS_MONGOD_PLAN === undefined ? "missing" : "invalid");
    const codeOnly = run.mongod.hinted.filter((r) => r.source === "code");
    assert.ok(codeOnly.length > 0);
    assert.ok(codeOnly.every((r) => r.status === "not_counted"));
    assert.equal(run.mongod.blockers.indexed_count_mismatch, codeOnly.length);
  }
});

test("two live uniques whose names normalise alike cannot be told apart, and block", () => {
  const mongod = crossChecked({
    indexes: [
      ID_INDEX,
      { v: 2, key: { a: 1 }, name: "11111", unique: true },
      { v: 2, key: { b: 1 }, name: "22222", unique: true },
    ],
    documents: [
      { _id: 1, a: 1, b: 1 },
      { _id: 2, a: 2, b: 2 },
    ],
    // Each index's hinted count is right: only the names collide.
    change: (m) => {
      const profiles = m.namespaces.get(`${FIXTURE_DB}.profiles`);
      profiles.indexed.set("live:11111", 2);
      profiles.indexed.set("live:22222", 2);
    },
  });
  assert.deepEqual(
    mongod.hinted.map((r) => [r.index.segments[0], r.source, r.status]).sort(),
    [
      ["<key:digits>", "live", "ambiguous"],
      ["<key:digits>", "live", "not_counted"],
    ],
  );
  assert.equal(mongod.blockers.indexed_count_mismatch, 2);
});

test("the census outputs stay value-free with the mongod section: no md5, literal or canary, only HMAC ids", async (t) => {
  const model = await fixtureModel();
  const run = await censusWith(t, checksLine(model));
  const md5s = [...model.namespaces.keys()].map(md5Of);
  for (const text of outputs(run)) {
    for (const md5 of md5s) assert.ok(!text.includes(md5), "a dbHash md5 reached an output");
    for (const canary of [...CANARIES, ...INDEX_CANARIES]) assert.ok(!text.includes(canary), "a canary reached an output");
    // Outside HMAC ids, no run of 24 or more hex digits.
    assert.doesNotMatch(text.replace(HMAC_IDS, ""), /[0-9a-f]{24,}/);
  }
  const markdown = readFileSync(join(run.out, "census.md"), "utf8");
  assert.match(markdown, /^## sections$/m);
  assert.match(markdown, /^### mongod$/m);
});

test("the parser accepts only the script's shape, and its errors never quote the line", async () => {
  const line = checksLine(await fixtureModel());
  const parsed = parseMongodChecks(line, { expectedDatabases: [FIXTURE_DB] });
  assert.equal(parsed.namespaces.length, 7);
  // A mongosh notice before or after the line is ignored.
  assert.equal(parseMongodChecks(`Notice: something\n${line}warning\n`).namespaces.length, 7);

  const raw = BSON.EJSON.parse(line.trim(), { relaxed: false });
  const variant = (change) => {
    const copy = BSON.EJSON.parse(line.trim(), { relaxed: false });
    change(copy);
    return `${BSON.EJSON.stringify(copy, { relaxed: false })}\n`;
  };
  const users = raw.namespaces.findIndex((n) => n.collection === "users");
  const refusals = [
    ["no line", "", "MONGOD_CHECKS_LINE"],
    ["two lines", `${line}${line}`, "MONGOD_CHECKS_LINE"],
    ["not EJSON", `{"schema":"census-mongod-checks/v1",${SECRET_MESSAGE}\n`, "MONGOD_CHECKS_JSON"],
    ["an unknown key", variant((c) => (c.canary_secret = SECRET_MESSAGE)), "MONGOD_CHECKS_KEY"],
    ["a negative count", variant((c) => (c.namespaces[users].count = -1)), "MONGOD_CHECKS_NUMBER"],
    ["a fractional count", variant((c) => (c.namespaces[users].count = new BSON.Double(1.5))), "MONGOD_CHECKS_NUMBER"],
    ["a string count", variant((c) => (c.namespaces[users].count = SECRET_MESSAGE)), "MONGOD_CHECKS_NUMBER"],
    ["an md5 that is not one", variant((c) => (c.namespaces[users].dbHash = SECRET_MESSAGE)), "MONGOD_CHECKS_SHAPE"],
    ["a validate message", variant((c) => (c.namespaces[users].validate.warnings = [SECRET_MESSAGE])), "MONGOD_CHECKS_NUMBER"],
    ["an error message", variant((c) => (c.namespaces[users].count = { error: 26, errmsg: SECRET_MESSAGE })), "MONGOD_CHECKS_NUMBER"],
    ["a namespace that is not plain", variant((c) => (c.namespaces[users].collection = "canary users")), "MONGOD_CHECKS_NAMESPACE"],
    ["a system database", variant((c) => (c.namespaces[users].db = "admin")), "MONGOD_CHECKS_NAMESPACE"],
    ["a system collection", variant((c) => (c.namespaces[users].collection = "system.views")), "MONGOD_CHECKS_NAMESPACE"],
    ["a duplicate namespace", variant((c) => c.namespaces.push(c.namespaces[users])), "MONGOD_CHECKS_DUPLICATE"],
    ["an index without a name", variant((c) => delete c.namespaces[users].indexes[0].name), "MONGOD_CHECKS_INDEX"],
    ["an unknown plan status", variant((c) => (c.plan = SECRET_MESSAGE)), "MONGOD_CHECKS_LABEL"],
    ["a code unique out of its place", variant((c) => (c.code_uniques[0].i = c.code_uniques[0].i + 1)), "MONGOD_CHECKS_PLAN_MISMATCH"],
    ["a code unique in another database", variant((c) => (c.code_uniques[0].db = "scratch")), "MONGOD_CHECKS_NAMESPACE"],
    ["a built code unique without a count", variant((c) => delete c.code_uniques[0].count), "MONGOD_CHECKS_KEY"],
  ];
  for (const [name, text, code] of refusals) {
    assert.throws(
      () => parseMongodChecks(text, { expectedDatabases: [FIXTURE_DB] }),
      (error) => {
        assert.ok(error instanceof MongodChecksError, name);
        assert.equal(error.code, code, name);
        assert.ok(!error.message.includes("canary"), `${name}: the error quotes the line`);
        return true;
      },
    );
  }
  // An Int64 count above 2^53 cannot be read exactly, so it is refused.
  assert.throws(
    () => parseMongodChecks(variant((c) => (c.namespaces[users].count = BSON.Long.fromString("9007199254740993")))),
    { code: "MONGOD_CHECKS_NUMBER" },
  );
});

test("census.mjs --mongod-plan prints the code-derived plan; a malformed --mongod-checks file creates nothing", async (t) => {
  let stdout = "";
  let stderr = "";
  const io = { stdout: (text) => (stdout += text), stderr: (text) => (stderr += text) };
  assert.equal(await main(["--mongod-plan", "--expect-db", FIXTURE_DB], io), 0, stderr);
  assert.deepEqual(JSON.parse(stdout), mongodChecksPlan({ expectedDatabases: [FIXTURE_DB] }));
  assert.equal(JSON.parse(stdout).code_uniques.length, CODE_UNIQUES.length);
  for (const argv of [["--mongod-plan"], ["--mongod-plan", "--expect-db", "not a db"], ["--mongod-plan", "--out", "/tmp/x"]]) {
    stderr = "";
    assert.equal(await main(argv, io), 2, argv.join(" "));
    assert.match(stderr, /^usage:/);
  }

  const dir = scratch(t);
  const bad = join(dir, "bad.json");
  writeFileSync(bad, `{"schema":"census-mongod-checks/v1","canary":${JSON.stringify(SECRET_MESSAGE)}}\n`);
  const out = join(dir, "out");
  stderr = "";
  assert.equal(await main(["--fixture", "--source", "preview", "--out", out, "--mongod-checks", bad], io), 2);
  assert.match(stderr, /^census: MONGOD_CHECKS_KEY at \$\n$/);
  assert.equal(existsSync(out), false, "a refused --mongod-checks file creates no --out");
  stderr = "";
  assert.equal(await main(["--fixture", "--source", "preview", "--out", out, "--mongod-checks", join(dir, "missing.json")], io), 2);
  assert.match(stderr, /^census: MONGOD_CHECKS_UNREADABLE/);
  assert.ok(!stderr.includes(dir), "the error never names the file's path");

  // --check-args runs before the checks exist, so it does not read the file.
  stdout = "";
  assert.equal(
    await main(["--check-args", "--fixture", "--source", "preview", "--out", out, "--mongod-checks", join(dir, "later.json")], io),
    0,
  );
  assert.equal(stdout, "census: arguments ok\n");
  assert.equal(relative(dir, out), "out");
});
