// census.mjs over the synthetic preview seed (#3029): the archive that
// lib/synthetic-seed.mjs builds from every committed code contract, under
// several seeds. The hand-built fixture holds a few namespaces; this run
// covers all of them, end to end through the CLI, with the W0 canary fed in.
//
// What it proves, per seed:
// - the input is synthetic: findNonSyntheticValues finds nothing in the
//   documents read back from the archive, so the run can never have read a
//   real value;
// - every namespace yields a contract that validateContract accepts, with
//   `source: preview`, one per code contract;
// - the writer map reconciles every code collection as `observed` and no
//   namespace as `unknown`;
// - no blocker trips, and the index section differs from code only by the
//   one index the seed deliberately leaves out;
// - the outputs hold none of the seed's values (they are value-free) and the
//   W0 canary-token scan of every sink passes.
// Across seeds only values change, so the contracts are byte-identical.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test from "node:test";

import { validateContract } from "../../../packages/db/src/validate-contract.ts";
import { archiveSource, readArchive } from "../../../packages/data-model/src/archive/index.ts";

import { CANARY_NAMESPACE, main } from "../census.mjs";
import { CANARY_FILE, plantCanary, readCanaryToken, scanSinks } from "../lib/canary-scan.mjs";
import {
  SYNTHETIC_EMAIL_DOMAIN,
  SYNTHETIC_PHONE_PREFIX,
  SYNTHETIC_STRING_PREFIX,
  buildSeedArchive,
  findNonSyntheticValues,
} from "../lib/synthetic-seed.mjs";
import { loadCodeContracts } from "../lib/writer-map.mjs";

const contracts = loadCodeContracts();
const COLLECTIONS = contracts.map((c) => c.namespace.collection).sort();
/** Several seeds, the extremes of the uint32 range among them. */
const SEEDS = [0, 7, 4_294_967_295];
const DB = "test";
const DOCS = 3;
/** A final backup key; each run gets an empty ledger, so any key passes. */
const ARCHIVE_KEY = "mongo/railway-2026-10-01T044029Z.archive.gz";
/** The one committed index the seed leaves out (its `$ne` partial filter). */
const LEFT_OUT = { ns: `${DB}.mycashbackclaimotps`, name: "uniq_live_mycashback_claim_contact" };
const ZERO_BLOCKERS = {
  malformed_documents: 0,
  namespaces_without_metadata: 0,
  type_index_checks_not_evaluated: 0,
  unexpected_nonempty_databases: 0,
  unique_checks_not_evaluated: 0,
  unique_checks_with_parallel_arrays: 0,
  unknown_namespace_types: 0,
};
const HMAC_IDS = /hmac:[0-9a-f]{64}/g;
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The value shapes the seed writes (lib/synthetic-seed.mjs header). */
const SEED_VALUES = [
  new RegExp(`${escape(SYNTHETIC_STRING_PREFIX)}[A-Za-z0-9_.-]+-\\d{1,2}-\\d{1,5}`),
  new RegExp(escape(SYNTHETIC_EMAIL_DOMAIN)),
  new RegExp(escape(SYNTHETIC_PHONE_PREFIX)),
];

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "census-seed-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function* once(bytes) {
  yield bytes;
}

/** Every document of the archive, as the census reader yields it. */
async function documentsOf(archive) {
  const entries = [];
  for await (const event of readArchive(archiveSource(once(archive)))) {
    if (event.kind === "document") entries.push({ ns: `${event.db}.${event.collection}`, raw: event.bytes });
  }
  return entries;
}

/** Every file under `dir`, relative and sorted. */
function filesUnder(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .sort();
}

/** No seed value, and no 24-hex run (an ObjectId) outside an HMAC id. */
function assertNoSeedValue(label, text) {
  for (const shape of SEED_VALUES) assert.doesNotMatch(text, shape, `${label} holds a seed value`);
  assert.doesNotMatch(text.replace(HMAC_IDS, "hmac"), /[0-9a-f]{24}/i, `${label} holds a 24-hex run outside an HMAC id`);
}

/** census.mjs in this process, its stdout and stderr captured. */
async function census(args, deps) {
  let stdout = "";
  let stderr = "";
  const status = await main(args, {
    ...deps,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { status, stdout, stderr };
}

/** The contracts of each seed's run, compared across seeds at the end. */
const contractsBySeed = new Map();

for (const seed of SEEDS) {
  test(`seed ${seed}: every code contract round-trips through the census, value-free`, async (t) => {
    const dir = scratch(t);
    const { archive, summary } = buildSeedArchive(contracts, { seed, docsPerCollection: DOCS, db: DB });
    assert.equal(summary.namespaces, COLLECTIONS.length);
    assert.deepEqual(summary.indexes_left_out, [`mycashbackclaimotps.${LEFT_OUT.name}`]);

    // The input is synthetic before the census sees a byte of it.
    const documents = await documentsOf(archive);
    assert.equal(documents.length, COLLECTIONS.length * DOCS);
    assert.deepEqual(findNonSyntheticValues(documents), []);

    const archivePath = join(dir, "seed.archive.gz");
    writeFileSync(archivePath, archive);
    const ledger = join(dir, "entries");
    mkdirSync(ledger);
    const canary = join(dir, "canary");
    assert.deepEqual(plantCanary(canary), { documents: 3 });
    const out = join(dir, "out");
    const run = await census(
      [
        "--archive",
        archivePath,
        "--archive-key",
        ARCHIVE_KEY,
        "--expect-db",
        DB,
        "--source",
        "preview",
        "--out",
        out,
        "--canary-file",
        join(canary, CANARY_FILE),
      ],
      { ledgerEntriesDir: ledger },
    );
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr, "");
    assert.match(
      run.stdout,
      new RegExp(
        `${COLLECTIONS.length} contracts .*\\(${COLLECTIONS.length + 1} namespaces, ${COLLECTIONS.length * DOCS + 3} documents, 0 blockers, 3 canary documents\\)`,
      ),
    );

    // One valid preview contract per code collection, and nothing else.
    const files = filesUnder(out);
    assert.deepEqual(files, [
      "census.json",
      "census.md",
      ...COLLECTIONS.map((c) => join("contracts", `${DB}.${c}.json`)).sort(),
    ]);
    const emitted = new Map();
    for (const collection of COLLECTIONS) {
      const file = join(out, "contracts", `${DB}.${collection}.json`);
      const text = readFileSync(file, "utf8");
      const contract = JSON.parse(text);
      const checked = validateContract(contract);
      assert.ok(checked.ok, `${collection}: ${JSON.stringify(checked.errors)}`);
      assert.equal(contract.source, "preview", collection);
      assert.deepEqual(contract.namespace, { db: DB, collection });
      emitted.set(collection, text);
    }
    contractsBySeed.set(seed, emitted);

    const result = JSON.parse(readFileSync(join(out, "census.json"), "utf8"));
    // Only the expected blockers: none, here and in the sections that count them.
    assert.deepEqual(result.blockers, ZERO_BLOCKERS);
    assert.deepEqual(result.sections.namespaces.blockers, {
      unexpected_nonempty_databases: 0,
      namespaces_without_metadata: 0,
      unknown_namespace_types: 0,
    });
    assert.deepEqual(result.sections.uniqueness.blockers, {
      unique_checks_not_evaluated: 0,
      unique_checks_with_parallel_arrays: 0,
    });
    assert.deepEqual(
      result.sections.namespaces.databases.map((d) => [d.db, d.status]),
      [
        ["sync_canary", "canary"],
        [DB, "expected"],
      ].sort(),
    );
    assert.deepEqual(result.sections.namespaces.canary, [{ ns: CANARY_NAMESPACE, documents: 3 }]);

    // The writer map: 190 of 190 code collections observed, 0 unknown.
    const map = result.sections.writer_map;
    assert.equal(map.code_collections, COLLECTIONS.length);
    assert.equal(map.code_known_namespaces, COLLECTIONS.length);
    assert.equal(map.unknown_namespaces, 0);
    assert.equal(map.code_only_collections, 0);
    assert.equal(map.views, 0);
    assert.equal(map.canary_namespaces, 1);
    assert.deepEqual(
      map.collections.map((c) => [c.collection, c.status, c.namespaces, c.documents]),
      COLLECTIONS.map((c) => [c, "observed", 1, DOCS]),
    );
    assert.deepEqual(
      map.namespaces.filter((n) => n.status !== "code-known"),
      [{ ns: CANARY_NAMESPACE, status: "canary", documents: 3 }],
    );

    // Indexes: every committed index is live except the one left out. The
    // canary namespace has no index metadata and is listed as such.
    const indexes = result.sections.indexes;
    const committedIndexes = contracts.reduce((n, c) => n + c.indexes.length, 0);
    assert.deepEqual(indexes.status_counts, {
      match: committedIndexes - 1,
      "name-mismatch": 0,
      "definition-mismatch": 0,
      "live-only": 0,
      "code-only": 1,
    });
    const codeOnly = indexes.namespaces.flatMap((n) =>
      (n.indexes ?? []).filter((row) => row.status === "code-only").map((row) => ({ ns: n.ns, name: row.code_index })),
    );
    assert.deepEqual(codeOnly, [LEFT_OUT]);
    assert.deepEqual(
      indexes.namespaces.filter((n) => n.metadata !== "present"),
      [{ ns: CANARY_NAMESPACE, metadata: "missing" }],
    );

    // Value-free: no seed value in any output, stdout or stderr, and the W0
    // canary-token scan of every sink is clean.
    const sinks = join(dir, "sinks");
    mkdirSync(sinks, { mode: 0o700 });
    writeFileSync(join(sinks, "census-output.log"), run.stdout + run.stderr, { mode: 0o600 });
    for (const file of files) assertNoSeedValue(file, readFileSync(join(out, file), "utf8"));
    assertNoSeedValue("stdout", run.stdout);
    const scan = scanSinks(readCanaryToken(canary), [out, sinks]);
    assert.deepEqual(scan.hits, []);
    assert.equal(scan.files, files.length + 1);
  });
}

test("the seed changes values only: every contract is identical across seeds", () => {
  assert.deepEqual([...contractsBySeed.keys()], SEEDS);
  const [first, ...rest] = [...contractsBySeed.values()];
  for (const other of rest) {
    for (const collection of COLLECTIONS) assert.equal(other.get(collection), first.get(collection), collection);
  }
});
