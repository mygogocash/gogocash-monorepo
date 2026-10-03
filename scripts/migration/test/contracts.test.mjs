// Live contracts (#3029, plan §3 "Output"): one contract per archive
// namespace, built only from the value-free census result and the committed
// code contracts, and validated with @gogocash/db's validateContract. Types
// and presence counts come from the census; every disposition is left
// `unknown` for D0 to decide; mongo_enforced is filled only where the census
// knows it.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { validateContract } from "../../../packages/db/src/validate-contract.ts";
import {
  doc,
  objectId,
  str,
} from "../../../packages/data-model/test/fixtures/raw-bson-writer.ts";

import { SCANS, censusFromArchive } from "../census.mjs";
import { ContractEmitError, emitContracts } from "../lib/contracts.mjs";
import { createCensus } from "../lib/engine.mjs";
import { keyCensusScan } from "../lib/key-census.mjs";
import { namespacesScan } from "../lib/namespaces.mjs";
import { pointerOf } from "../lib/walker.mjs";
import {
  CANARIES,
  FIXTURE_DB,
  fixtureArchive,
} from "./fixtures/synthetic-archive-writer.mjs";

const CODE_DIR = new URL(
  "../../../packages/db/contracts/code/",
  import.meta.url,
);
const code = Object.fromEntries(
  readdirSync(CODE_DIR)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(new URL(name, CODE_DIR), "utf8")))
    .map((c) => [c.namespace.collection, c]),
);

async function* once(bytes) {
  yield bytes;
}

const result = await censusFromArchive(once(fixtureArchive()), {
  runKey: new Uint8Array(32).fill(4),
  expectedDatabases: [FIXTURE_DB],
  scans: SCANS,
});
const live = emitContracts(result, { source: "live" });
const contractOf = (ns, list = live) => {
  const found = list.find((c) => c.ns === ns);
  assert.ok(found, `no contract for ${ns}`);
  return found.contract;
};
const keysOf = (ns) => result.sections.keys.namespaces.find((n) => n.ns === ns);
const pathOf = (contract, pointer) =>
  contract.paths.find((p) => pointerOf(p.segments) === pointer);
const SCHEMA_ONLY_KINDS = new Set(["required", "enum", "min", "max", "match"]);

test("one contract per data namespace: no system database, no view", () => {
  assert.deepEqual(
    live.map((c) => [c.ns, c.file]),
    [
      [`${FIXTURE_DB}.census_edges`, `${FIXTURE_DB}.census_edges.json`],
      [`${FIXTURE_DB}.rate_limit_hits`, `${FIXTURE_DB}.rate_limit_hits.json`],
      [`${FIXTURE_DB}.usermycashbacks`, `${FIXTURE_DB}.usermycashbacks.json`],
      [`${FIXTURE_DB}.users`, `${FIXTURE_DB}.users.json`],
      [`${FIXTURE_DB}.withdraws`, `${FIXTURE_DB}.withdraws.json`],
      ["scratch.tmp", "scratch.tmp.json"],
    ],
  );
});

test("every emitted contract passes validateContract and names its database", () => {
  assert.ok(live.length > 0, "no contract was emitted");
  for (const { ns, contract, json } of live) {
    const checked = validateContract(contract);
    assert.ok(checked.ok, `${ns}: ${JSON.stringify(checked.errors)}`);
    assert.deepEqual(JSON.parse(json), contract);
    assert.equal(
      `${contract.namespace.db}.${contract.namespace.collection}`,
      ns,
    );
    assert.equal(contract.source, "live");
    assert.equal(contract.relation, "v1");
  }
});

test("dispositions are left unknown for D0 to decide", () => {
  assert.ok(live.length > 0, "no contract was emitted");
  for (const { contract } of live) {
    assert.equal(contract.collection_disposition, "unknown");
    for (const path of contract.paths)
      assert.equal(path.disposition, "unknown");
  }
});

test("observed types and presence counts are the key census's, path by path", () => {
  for (const { ns, contract } of live) {
    const keys = keysOf(ns);
    assert.ok(keys, `no key census for ${ns}`);
    for (const observed of keys.paths) {
      const path = pathOf(contract, pointerOf(observed.path));
      assert.ok(
        path,
        `${ns}: ${pointerOf(observed.path)} has no contract path`,
      );
      assert.deepEqual(path.observed_types, observed.types);
      assert.deepEqual(path.presence, observed.presence);
      assert.equal(path.source, "live");
    }
  }
  // nickname and the other names the users code contract does not declare
  // are one census path, <key:undeclared>, with no declared facts.
  const undeclared = pathOf(contractOf(`${FIXTURE_DB}.users`), "/<key:undeclared>");
  assert.deepEqual(undeclared.observed_types, { array: 2, long: 1, null: 1, object: 7, string: 10 });
  assert.deepEqual(undeclared.declared_types, []);
  assert.deepEqual(undeclared.constraints, []);
});

test("a code-known collection keeps its code refs, options, indexes and declared facts", () => {
  const users = contractOf(`${FIXTURE_DB}.users`);
  assert.deepEqual(users.code_refs, code.users.code_refs);
  assert.deepEqual(users.options, code.users.options);
  assert.deepEqual(users.indexes, code.users.indexes);
  assert.equal(users.contract_version, code.users.contract_version);
  assert.equal(users.transform_version, code.users.transform_version);
  const email = pathOf(users, "/email");
  assert.deepEqual(email.declared_types, ["string"]);
  assert.equal(email.source, "live");

  const amount = pathOf(
    contractOf(`${FIXTURE_DB}.usermycashbacks`),
    "/balance/*/amount",
  );
  const declared = code.usermycashbacks.paths.find(
    (p) => pointerOf(p.segments) === "/balance/*/amount",
  );
  assert.deepEqual(amount.money, declared.money);
  assert.deepEqual(amount.declared_types, declared.declared_types);
  assert.equal(amount.type_tag, declared.type_tag);
  assert.equal(amount.fidelity, declared.fidelity);
  assert.deepEqual(amount.observed_types, { double: 2, int: 1 });
});

test("a declared path the census never saw stays, marked as code with nothing observed", () => {
  const users = contractOf(`${FIXTURE_DB}.users`);
  const observed = new Set(
    keysOf(`${FIXTURE_DB}.users`).paths.map((p) => pointerOf(p.path)),
  );
  const unseen = code.users.paths.filter(
    (p) => !observed.has(pointerOf(p.segments)),
  );
  assert.ok(unseen.length > 0);
  for (const declared of unseen) {
    const path = pathOf(users, pointerOf(declared.segments));
    assert.ok(path, `${pointerOf(declared.segments)} was dropped`);
    assert.equal(path.source, "code");
    assert.deepEqual(path.observed_types, {});
    assert.equal(path.presence, null);
    assert.deepEqual(path.constraints, declared.constraints);
  }
  const pointers = users.paths.map((p) => pointerOf(p.segments));
  assert.deepEqual(pointers, [...pointers].sort());
});

test("without a validator Mongo enforces none of the schema constraints: all yes or no", () => {
  for (const { contract } of live) {
    for (const path of contract.paths) {
      for (const constraint of path.constraints) {
        assert.ok(["yes", "no"].includes(constraint.mongo_enforced));
      }
    }
  }
  const locale = pathOf(contractOf(`${FIXTURE_DB}.users`), "/locale");
  assert.deepEqual(
    locale.constraints.map((c) => [c.kind, c.mongo_enforced]),
    [["enum", "no"]],
  );
});

test("a namespace no code names gets an empty, no-model contract", () => {
  const edges = contractOf(`${FIXTURE_DB}.census_edges`);
  assert.deepEqual(edges.code_refs, []);
  assert.deepEqual(edges.indexes, []);
  assert.deepEqual(edges.options, {
    timestamps: false,
    autoIndex: false,
    versionKey: false,
    strict: false,
    collection_resolution: "explicit",
  });
  assert.equal(edges.contract_version, 1);
  assert.ok(edges.paths.length > 0);
  assert.ok(edges.paths.every((p) => p.source === "live"));
});

test("--source preview marks the contract and its observed paths as preview", () => {
  const preview = emitContracts(result, { source: "preview" });
  const users = contractOf(`${FIXTURE_DB}.users`, preview);
  assert.equal(users.source, "preview");
  assert.equal(pathOf(users, "/email").source, "preview");
  assert.ok(validateContract(users).ok);
});

test("the source is required and is preview or live", () => {
  for (const source of [undefined, "code", "prod", ""]) {
    assert.throws(
      () => emitContracts(result, { source }),
      (error) =>
        error instanceof ContractEmitError && error.code === "SOURCE_INVALID",
    );
  }
});

test("a result without the namespaces and keys sections is refused", () => {
  const { keys: _keys, ...rest } = result.sections;
  assert.throws(
    () => emitContracts({ ...result, sections: rest }, { source: "live" }),
    (error) =>
      error instanceof ContractEmitError && error.code === "SECTION_MISSING",
  );
});

test("a validator makes schema constraints unknown: live fails closed, preview records it", () => {
  const census = createCensus({
    runKey: new Uint8Array(32).fill(4),
    scans: [namespacesScan, keyCensusScan],
  });
  census.namespace(`${FIXTURE_DB}.users`, {
    type: "collection",
    options: {
      validator: { $jsonSchema: { required: ["canary-validator-field"] } },
    },
    indexes: [],
  });
  census.push(
    `${FIXTURE_DB}.users`,
    doc(
      objectId("_id", new Uint8Array(12).fill(1)),
      str("email", "canary.validator@example.invalid"),
    ),
  );
  const guarded = census.finish();

  let failure = null;
  try {
    emitContracts(guarded, { source: "live" });
  } catch (error) {
    failure = error;
  }
  assert.ok(
    failure instanceof ContractEmitError,
    "live must refuse an unevaluated validator",
  );
  assert.equal(failure.code, "CONTRACT_INVALID");
  // Ajv reports each refused mongo_enforced, plus the live-source `if` at the
  // root that selected the rule; nothing else may fail.
  const enforced = failure.failures.filter((f) =>
    /^\/paths\/\d+\/constraints\/\d+\/mongo_enforced$/.test(f.at),
  );
  assert.ok(enforced.length > 0);
  assert.ok(enforced.every((f) => f.rule === "enum"));
  for (const f of failure.failures) {
    assert.equal(f.ns, `${FIXTURE_DB}.users`);
    assert.ok(
      enforced.includes(f) || (f.at === "/" && f.rule === "if"),
      `${f.at} ${f.rule}`,
    );
  }
  assert.ok(!failure.message.includes("canary"));

  const [preview] = emitContracts(guarded, { source: "preview" });
  assert.ok(validateContract(preview.contract).ok);
  let unknown = 0;
  for (const path of preview.contract.paths) {
    for (const constraint of path.constraints) {
      const expected = SCHEMA_ONLY_KINDS.has(constraint.kind)
        ? "unknown"
        : "no";
      assert.equal(constraint.mongo_enforced, expected, `${constraint.kind}`);
      if (expected === "unknown") unknown += 1;
    }
  }
  assert.ok(unknown > 0);
  assert.ok(!preview.json.includes("canary"));
});

test("no contract carries a fixture value", () => {
  assert.equal(live.length, 6);
  for (const { json } of live) {
    for (const canary of CANARIES) {
      assert.ok(!json.includes(canary), `a contract leaked ${canary}`);
    }
  }
});
