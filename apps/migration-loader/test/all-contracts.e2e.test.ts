// Every committed code contract end to end (#3025, #3022): the DDL, the D2
// codec and the loader must agree on every namespace, not only on the small
// #3029 fixture load.e2e.test.ts runs.
//
// For each of a few seeds, buildSeedArchive (scripts/migration/lib/
// synthetic-seed.mjs) writes documents for every committed code contract. The
// first seed's archive is rewritten with the archive-writer fixture to carry
// the D2 property sweep's edge documents too (packages/data-model/test/
// property/generators.ts edgeDocuments, 18 classes in two variants) for
// every contract and for one namespace no contract names. Each archive is
// then:
//   1. loaded with scope all into PGlite: PASS, every post-load step built;
//   2. verified: I1, I2 (every row set rebuilt from PG with toMongo), I3, I6
//      and I7 PASS with 0 failures, every document compared and equal;
//   3. checked by `test:roundtrip --snapshot <archive> --relation v1`, run as
//      a child process: exit 0, 0 failures, key_check_rejects 0.
// The seed half must pass findNonSyntheticValues, and no report or CLI output
// may hold a synthetic value (the seed's and the edge documents' prefixes,
// their ObjectId prefixes) or a #3029 fixture canary.
//
// Two adjustments keep the archive loadable without weakening a check:
//   - the seed writes every declared path, so the paths the register marks
//     purge-before-migrate are left out of the contracts it builds from (the
//     load fails purged-path-present on any of them, as it must);
//   - the edge documents give ordinary, per-document values to the fields a
//     built unique or the link-owner key holds, to the fields a unique's
//     partial filter reads and to the user keys I3 groups money by, and keep
//     money and currency values in their columns (EdgeOptions): two edge
//     documents with one value in a unique field fail its build with 23505;
//     a filter field held twice (duplicate-key) is read by mongod from its
//     first occurrence but sits only in the fidelity columns in Postgres,
//     where the translated predicate cannot see it, so I6 rightly counts a
//     document the partial index leaves out; and I3 fails a document closed
//     when a money value, its currency or its user sits only in the fidelity
//     columns. The property sweep (all-contracts.property.spec.ts) still runs
//     every class in those slots through the codec.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

import type { Contract } from "../../../packages/db/src/contract.ts";
import { archiveSource, readArchive } from "../../../packages/data-model/src/archive/index.ts";
import { modelFor, rawOnlyModel, type TransformModel } from "../../../packages/data-model/src/transform/model.ts";
import { archiveBytes, type ArchiveBlock } from "../../../packages/data-model/test/fixtures/archive-writer.ts";
import { EDGE_CLASSES, EDGE_TEXT_PREFIX, edgeDocuments } from "../../../packages/data-model/test/property/generators.ts";
import {
  buildSeedArchive,
  findNonSyntheticValues,
  SYNTHETIC_EMAIL_DOMAIN,
  SYNTHETIC_PHONE_PREFIX,
  SYNTHETIC_STRING_PREFIX,
} from "../../../scripts/migration/lib/synthetic-seed.mjs";
import { loadInputs } from "../src/inputs.ts";
import { loadArchive, type LoadReport } from "../src/load.ts";
import { pglitePort } from "../src/ports/pglite.ts";
import { verifyLoad, type VerifyReport } from "../src/verify.ts";
import { assertNoCanary, chunks, REPO_ROOT } from "./support/loader-archive.ts";

const DB = "gogocash";
const SEEDS = [0x3025, 0x5eed, 0xd2] as const;
const DOCS_PER_COLLECTION = 3;
/** A namespace in the application database that no code contract names: raw-only. */
const NO_CONTRACT = "d2_no_contract";
/** I3's user keys (verify-money.ts USER_KEY_FIELDS and support_threads' member). */
const MONEY_USER_KEYS = [
  "user_id",
  "assigned_user_id",
  "referrer_id",
  "converted_user_id",
  "referred_by",
  "gogocash_user_id",
];
/** Checks that must PASS with 0 failures; the rest need mongod or the census (SKIPPED). */
const REQUIRED = ["I1", "I2", "I3", "I6", "I7"];
// One archive with the edge documents takes about 10 s on a loaded laptop,
// one without about 4 s; the CLI adds a few seconds each.
const TIMEOUT = 100_000;

const inputs = loadInputs({ registerStatus: "any" });
const scratch = mkdtempSync(join(tmpdir(), "loader-all-contracts-"));
test.after(() => rmSync(scratch, { recursive: true, force: true }));

const purged = new Set(
  inputs.register.rows.filter((row) => row.decision === "purge-before-migrate").map((row) => row.path),
);
/** migrate|unknown contracts only — exclude-ephemeral has no D1 table (#3026). */
const migrateContracts = inputs.contracts.filter(
  (contract) => contract.collection_disposition !== "exclude-ephemeral",
);
/** The code contracts without their purge-before-migrate paths, for the seed and the edge documents. */
const seedContracts: Contract[] = migrateContracts.map((contract) => ({
  ...contract,
  paths: contract.paths.filter(
    (path) => !purged.has(`${contract.namespace.collection}.${path.segments.join(".")}`),
  ),
}));

/** The top-level fields a partial filter reads, through $and and $or. */
function filterFields(filter: Record<string, unknown> | undefined): string[] {
  return Object.entries(filter ?? {}).flatMap(([field, condition]) =>
    field === "$and" || field === "$or"
      ? (condition as Record<string, unknown>[]).flatMap(filterFields)
      : [field.split(".")[0]!],
  );
}

/** The edge documents for one contract (or the raw-only model), loadable as EdgeOptions says. */
function loadableEdges(contract: Contract | null): Uint8Array[] {
  const model: TransformModel =
    contract === null ? rawOnlyModel({ db: DB, collection: NO_CONTRACT }) : modelFor(contract);
  const distinct = new Set(MONEY_USER_KEYS);
  for (const index of contract?.indexes ?? []) {
    if (!index.unique) continue;
    for (const [field] of index.key) distinct.add(field.split(".")[0]!);
    for (const field of filterFields(index.partialFilterExpression)) distinct.add(field);
  }
  if (model.linkField !== null) distinct.add(model.linkField);
  distinct.delete("_id");
  return edgeDocuments(model, { distinct, moneyInColumn: true }).map((item) => item.raw);
}

interface SeededArchive {
  readonly bytes: Uint8Array;
  readonly documents: number;
  /** The seed's own documents, read back from its archive. */
  readonly seedDocs: readonly { readonly ns: string; readonly raw: Uint8Array }[];
}

/** The seed's archive, read back and rewritten, with the edge documents when asked. */
async function seededArchive(seed: number, withEdges: boolean): Promise<SeededArchive> {
  const { archive, summary } = buildSeedArchive(seedContracts, {
    seed,
    docsPerCollection: DOCS_PER_COLLECTION,
    db: DB,
  });
  assert.equal(summary.namespaces, migrateContracts.length);
  const prelude: { db: string; collection: string; type: string; metadata: string }[] = [];
  let serverVersion = "";
  const docs = new Map<string, Uint8Array[]>();
  const seedDocs: { ns: string; raw: Uint8Array }[] = [];
  for await (const event of readArchive(archiveSource(chunks(archive)))) {
    if (event.kind === "prelude") {
      prelude.push(...event.prelude.namespaces);
      serverVersion = event.prelude.serverVersion;
    } else if (event.kind === "document") {
      docs.set(event.collection, [...(docs.get(event.collection) ?? []), event.bytes]);
      seedDocs.push({ ns: `${event.db}.${event.collection}`, raw: event.bytes });
    }
  }
  if (withEdges) {
    const byCollection = new Map(seedContracts.map((contract) => [contract.namespace.collection, contract]));
    for (const { collection } of prelude) {
      docs.set(collection, [...(docs.get(collection) ?? []), ...loadableEdges(byCollection.get(collection)!)]);
    }
    prelude.push({ db: DB, collection: NO_CONTRACT, type: "collection", metadata: '{"options":{},"indexes":[]}' });
    docs.set(NO_CONTRACT, loadableEdges(null));
  }
  const blocks: ArchiveBlock[] = [
    ...prelude.map(({ db, collection }) => ({ db, collection, docs: docs.get(collection) ?? [] })),
    ...prelude.map(({ db, collection }) => ({ db, collection, eof: true as const })),
  ];
  let documents = 0;
  for (const body of docs.values()) documents += body.length;
  return { bytes: archiveBytes({ serverVersion, namespaces: prelude, blocks }), documents, seedDocs };
}

/** The value prefixes the archive's documents carry; none may reach an output. */
const SYNTHETIC_TEXT = [EDGE_TEXT_PREFIX, `@${SYNTHETIC_EMAIL_DOMAIN}`, SYNTHETIC_PHONE_PREFIX];
const SYNTHETIC_STRING = new RegExp(`${SYNTHETIC_STRING_PREFIX}[A-Za-z0-9_.-]+-\\d{1,2}-\\d{1,5}`);
/** The seed's ObjectId prefix ('SYN\0') and the edge documents' ('d2ed'), as hex. */
const SYNTHETIC_HEX = ["53594e00", "64326564"];

function assertNoSyntheticValue(text: string, where: string): void {
  assertNoCanary(text, where);
  for (const prefix of SYNTHETIC_TEXT) assert.ok(!text.includes(prefix), `${where} holds an edge or seed value`);
  assert.doesNotMatch(text, SYNTHETIC_STRING, `${where} holds a seed string`);
  // HMAC ids are 64 hex digits that may hold any 8; they are not values.
  const hex = text.replace(/hmac:[0-9a-f]{64}/g, "hmac:");
  for (const prefix of SYNTHETIC_HEX) assert.ok(!hex.includes(prefix), `${where} holds a synthetic ObjectId`);
}

/** `npm run test:roundtrip` on a file: the CLI as a child process. */
function roundtripCli(path: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["bin/roundtrip.ts", "--snapshot", path, "--relation", "v1"],
      { cwd: join(REPO_ROOT, "packages/data-model"), stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

async function loadAndVerify(archive: Uint8Array): Promise<{ load: LoadReport; verify: VerifyReport }> {
  // Scope 'all' plans the involve_shops text index, which needs pg_trgm.
  const db = new PGlite({ extensions: { pg_trgm } });
  const port = await pglitePort({ db });
  const loadSpool = mkdtempSync(join(scratch, "spool-"));
  const verifySpool = mkdtempSync(join(scratch, "verify-"));
  const common = {
    port,
    contracts: inputs.contracts,
    domains: inputs.domains,
    register: inputs.register,
    hmacKey: randomBytes(32),
    expectDb: DB,
    scope: "all" as const,
  };
  try {
    const load = await loadArchive({ ...common, archive: chunks(archive), spoolDir: loadSpool, runKey: randomBytes(32) });
    assert.deepEqual(load.failure, null);
    assert.equal(load.result, "PASS");
    const verify = await verifyLoad({
      ...common,
      archive: chunks(archive),
      spoolDir: verifySpool,
      runKey: randomBytes(32),
      loadReport: load,
    });
    // Every spool is disposed.
    assert.deepEqual(readdirSync(loadSpool), []);
    assert.deepEqual(readdirSync(verifySpool), []);
    return { load, verify };
  } finally {
    await port.close();
    await db.close();
  }
}

for (const [n, seed] of SEEDS.entries()) {
  const withEdges = n === 0;
  const what = withEdges ? "the seed and every contract's edge documents" : "the seed";
  const name = `seed ${seed}: ${what} load, verify and round-trip with 0 failures`;
  test(name, { timeout: TIMEOUT }, async () => {
    const archive = await seededArchive(seed, withEdges);
    const contracted = migrateContracts.length * DOCS_PER_COLLECTION;
    const edges = withEdges ? (migrateContracts.length + 1) * EDGE_CLASSES.length * 2 : 0;
    assert.equal(archive.documents, contracted + edges);
    // The seed half is the generator's own shapes and nothing else.
    assert.equal(archive.seedDocs.length, contracted);
    assert.deepEqual(findNonSyntheticValues(archive.seedDocs), []);

    const { load, verify } = await loadAndVerify(archive.bytes);
    assert.deepEqual(load.constraints.filter((step) => step.result === "FAIL"), []);
    const loaded = load.namespaces.reduce((sum, ns) => sum + ns.archive_documents, 0);
    assert.equal(loaded, archive.documents);
    const noContract = load.namespaces.find((ns) => ns.ns === `${DB}.${NO_CONTRACT}`);
    assert.equal(noContract?.kind, withEdges ? "raw-only" : undefined);

    const failing = verify.checks.filter((check) => check.result === "FAIL");
    assert.deepEqual(failing.map((check) => [check.id, check.failures, check.sample.slice(0, 5)]), []);
    for (const id of REQUIRED) {
      const check = verify.checks.find((found) => found.id === id);
      assert.equal(check?.result, "PASS", `${id} ran and passed`);
      assert.equal(check.failures, 0);
    }
    assert.equal(verify.result, "PASS");
    assert.equal(verify.documents, archive.documents);
    assert.equal(verify.checked, archive.documents);
    assert.equal(verify.equal, archive.documents);

    const file = join(scratch, `seed-${seed}.archive`);
    writeFileSync(file, archive.bytes, { mode: 0o600 });
    const cli = await roundtripCli(file);
    assert.equal(cli.code, 0, `roundtrip exits 0 (stderr: ${cli.stderr.length} bytes)`);
    assert.equal(cli.stderr, "");
    const report = JSON.parse(cli.stdout) as {
      schema: string;
      documents: number;
      checked: number;
      equal: number;
      failures: number;
      key_check_rejects: number;
    };
    assert.equal(report.schema, "roundtrip/v1");
    assert.equal(report.failures, 0);
    assert.equal(report.key_check_rejects, 0);
    assert.equal(report.documents, archive.documents);
    assert.equal(report.checked, archive.documents);
    assert.equal(report.equal, archive.documents);

    assertNoSyntheticValue(JSON.stringify(load), "the load report");
    assertNoSyntheticValue(JSON.stringify(verify), "the verify report");
    assertNoSyntheticValue(cli.stdout + cli.stderr, "the roundtrip output");
  });
}
