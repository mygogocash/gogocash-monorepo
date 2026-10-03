// Scan 10, the writer map (#3029, plan §3): per collection, the files the
// committed code contracts (packages/db/contracts/code/*.json) say reach it,
// through its schema (createForClass) or a raw `.collection(...)` call, and a
// reconciliation of every archive namespace against those collections. The
// map is "reachable from", not "writes": a code ref proves a file names the
// collection, not that it writes to it.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { SCANS, censusFromArchive } from "../census.mjs";
import { renderReport } from "../lib/reporter.mjs";
import {
  loadCodeContracts,
  writerMapScanFor,
} from "../lib/writer-map.mjs";
import {
  CANARIES,
  FIXTURE_DB,
  fixtureArchive,
} from "./fixtures/synthetic-archive-writer.mjs";

const CODE_DIR = new URL(
  "../../../packages/db/contracts/code/",
  import.meta.url,
);

async function* once(bytes) {
  yield bytes;
}

const committed = readdirSync(CODE_DIR)
  .filter((name) => name.endsWith(".json"))
  .map((name) => JSON.parse(readFileSync(new URL(name, CODE_DIR), "utf8")));

const result = await censusFromArchive(once(fixtureArchive()), {
  runKey: new Uint8Array(32).fill(3),
  expectedDatabases: [FIXTURE_DB],
  scans: SCANS,
});
const section = result.sections.writer_map;
const collection = (name) => {
  const entry = section.collections.find((c) => c.collection === name);
  assert.ok(entry, `no writer-map entry for ${name}`);
  return entry;
};
const CONSTANT = /^[A-Z][A-Z0-9_]*$/;

test("loadCodeContracts reads every committed code contract, sorted by collection", () => {
  const loaded = loadCodeContracts();
  assert.equal(loaded.length, committed.length);
  assert.deepEqual(
    loaded.map((c) => c.namespace.collection),
    committed.map((c) => c.namespace.collection).sort(),
  );
});

test("the map says what it is: reachable from code refs, not writes", () => {
  assert.equal(section.basis, "reachable-from-code-refs");
});

test("every archive namespace of a code-known collection resolves: 0 unknown among them", () => {
  const status = Object.fromEntries(
    section.namespaces.map((n) => [n.ns, n.status]),
  );
  assert.deepEqual(status, {
    [`${FIXTURE_DB}.census_edges`]: "unknown",
    [`${FIXTURE_DB}.rate_limit_hits`]: "code-known",
    [`${FIXTURE_DB}.usermycashbacks`]: "code-known",
    [`${FIXTURE_DB}.users`]: "code-known",
    [`${FIXTURE_DB}.users_view`]: "view",
    [`${FIXTURE_DB}.withdraws`]: "code-known",
    "scratch.tmp": "unknown",
  });
  assert.equal(section.code_known_namespaces, 4);
  // census_edges and scratch.tmp are synthetic and named by no code.
  assert.equal(section.unknown_namespaces, 2);
  assert.equal(section.views, 1);
  // System databases are counted by the engine, never mapped.
  assert.equal(
    section.namespaces.some((n) => n.ns.startsWith("admin.")),
    false,
  );
});

test("rate_limit_hits is reachable through its constant-named raw collection", () => {
  assert.deepEqual(collection("rate_limit_hits"), {
    collection: "rate_limit_hits",
    status: "observed",
    namespaces: 1,
    documents: 2,
    resolution: "explicit",
    reachable_from_schema_files: [],
    reachable_from_raw_files: ["apps/api/src/auth/mongo-rate-limit.store.ts"],
    constant_symbols: ["RATE_LIMIT_HITS_COLLECTION"],
  });
});

test("users lists its schema file and every raw-collection file", () => {
  const users = collection("users");
  const code = committed.find((c) => c.namespace.collection === "users");
  assert.deepEqual(users.reachable_from_schema_files, [
    "apps/api/src/user/schemas/user.schema.ts",
  ]);
  const raw = [
    ...new Set(
      code.code_refs
        .filter((r) => r.kind === "raw-collection")
        .map((r) => r.file),
    ),
  ].sort();
  assert.deepEqual(users.reachable_from_raw_files, raw);
  assert.ok(
    users.reachable_from_raw_files.includes(
      "apps/api/src/user/blank-unique-contacts.cleanup.ts",
    ),
  );
  assert.deepEqual(users.constant_symbols, ["USERS_COLLECTION"]);
});

test("every committed collection is listed once, and every constant-named site is kept", () => {
  assert.equal(section.code_collections, committed.length);
  assert.equal(section.collections.length, committed.length);
  const names = section.collections.map((c) => c.collection);
  assert.deepEqual(names, [...names].sort());
  assert.equal(new Set(names).size, names.length);
  let sites = 0;
  for (const contract of committed) {
    const entry = collection(contract.namespace.collection);
    for (const ref of contract.code_refs) {
      if (ref.kind === "raw-collection" && CONSTANT.test(ref.symbol)) {
        sites += 1;
        assert.ok(
          entry.constant_symbols.includes(ref.symbol),
          `${ref.symbol} is missing`,
        );
        assert.ok(
          entry.reachable_from_raw_files.includes(ref.file),
          `${ref.file} is missing`,
        );
      }
    }
  }
  assert.ok(sites >= 13, `expected the constant-named sites, found ${sites}`);
  assert.equal(section.code_only_collections, committed.length - 4);
  assert.equal(collection("offers").status, "code-only");
  assert.equal(collection("offers").namespaces, 0);
});

test("a code ref that could break the report is refused when the scan is built", () => {
  const bad = (file, symbol) => [
    {
      namespace: { db: null, collection: "things" },
      code_refs: [{ file, symbol, kind: "raw-collection" }],
      options: { collection_resolution: "explicit" },
    },
  ];
  assert.throws(
    () => writerMapScanFor(bad("apps/api/src/a`b.ts", "X")),
    /WRITER_MAP_REF_UNSAFE/,
  );
  assert.throws(
    () => writerMapScanFor(bad("apps/api/src/a.ts", "X|Y")),
    /WRITER_MAP_REF_UNSAFE/,
  );
  assert.throws(
    () => writerMapScanFor(bad("apps/api/src/a.ts", "x\ny")),
    /WRITER_MAP_REF_UNSAFE/,
  );
});

test("the writer map passes the value-free reporter and leaks no fixture value", () => {
  const { json, markdown } = renderReport(result);
  for (const canary of CANARIES) {
    assert.ok(!json.includes(canary), `census.json leaked ${canary}`);
    assert.ok(!markdown.includes(canary), `census.md leaked ${canary}`);
  }
  assert.ok(markdown.includes("reachable-from-code-refs"));
});
