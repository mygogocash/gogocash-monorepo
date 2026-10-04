// Live contracts (#3029, plan §3 "Output"): one contract per archive
// namespace, built only from the value-free census result and the committed
// code contracts, and validated with @gogocash/db's validateContract. Types
// and presence counts come from the census; every disposition is left
// `unknown` for D0 to decide; mongo_enforced is filled only where the census
// knows it. Indexes are the census's index section joined with the code
// indexes: the archive's own carry the run's source.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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
import { createIndexScan } from "../lib/index-reconcile.mjs";
import { keyCensusScan } from "../lib/key-census.mjs";
import { namespacesScan } from "../lib/namespaces.mjs";
import { pointerOf } from "../lib/walker.mjs";
import {
  CANARIES,
  FIXTURE_DB,
  INDEX_CANARIES,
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

test("a code-known collection keeps its code refs, options and declared facts", () => {
  const users = contractOf(`${FIXTURE_DB}.users`);
  assert.deepEqual(users.code_refs, code.users.code_refs);
  assert.deepEqual(users.options, code.users.options);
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

const indexOf = (contract, name) =>
  contract.indexes.find((index) => index.name === name);

test("a code index confirmed live, by name or by definition, takes the run's source; the rest of code stays code", () => {
  for (const collection of ["users", "withdraws", "usermycashbacks"]) {
    const contract = contractOf(`${FIXTURE_DB}.${collection}`);
    for (const declared of code[collection].indexes) {
      const emitted = indexOf(contract, declared.name);
      assert.ok(emitted, `${collection} lost ${declared.name}`);
      const { source: _live, ...definition } = emitted;
      const { source: _code, ...expected } = declared;
      assert.deepEqual(definition, expected, `${collection} ${declared.name}`);
    }
  }
  const sourceOf = (collection, name, list = live) =>
    indexOf(contractOf(`${FIXTURE_DB}.${collection}`, list), name).source;
  // Identical live: a match.
  assert.equal(sourceOf("users", "uniq_user_referral_code"), "live");
  // The same definition live as status_created_desc: code's name is kept.
  assert.equal(sourceOf("withdraws", "status_1_createdAt_-1"), "live");
  // Its name live with another filter: not confirmed, and the live filter
  // never enters the contract.
  assert.equal(sourceOf("withdraws", "withdraw_mode_1_status_1"), "code");
  // Code-only.
  assert.equal(sourceOf("users", "id_firebase_1"), "code");
  assert.equal(sourceOf("withdraws", "uniq_withdraw_tx_hash_ci"), "code");
  const confirmed = live.flatMap(({ contract }) =>
    contract.indexes
      .filter((index) => index.source === "live" && index.autoIndex_effective)
      .map((index) => `${contract.namespace.collection}.${index.name}`),
  );
  assert.deepEqual(confirmed, [
    "users.uniq_user_referral_code",
    "withdraws.status_1_createdAt_-1",
  ]);

  const preview = emitContracts(result, { source: "preview" });
  assert.equal(sourceOf("users", "uniq_user_referral_code", preview), "preview");
  assert.equal(sourceOf("users", "id_firebase_1", preview), "code");
});

test("a live-only index is emitted with the run's source, rebuilt from its value-free row; a withheld one is left out", () => {
  const users = contractOf(`${FIXTURE_DB}.users`);
  assert.deepEqual(indexOf(users, "email_1"), {
    name: "email_1",
    key: [["email", 1]],
    unique: true,
    sparse: true,
    source: "live",
    autoIndex_effective: false,
  });
  assert.deepEqual(indexOf(users, "phone_1"), {
    name: "phone_1",
    key: [["phone", 1]],
    unique: true,
    sparse: false,
    partialFilterExpression: { phone: { $type: "string" } },
    source: "live",
    autoIndex_effective: false,
  });
  // A filter literal: withheld.
  assert.equal(indexOf(users, "nickname_1"), undefined);
  const names = users.indexes.map((index) => index.name);
  assert.deepEqual(names, [...names].sort());

  const withdraws = contractOf(`${FIXTURE_DB}.withdraws`);
  assert.deepEqual(indexOf(withdraws, "user_id_1"), {
    name: "user_id_1",
    key: [["user_id", 1]],
    unique: false,
    sparse: false,
    partialFilterExpression: { user_id: { $type: "objectId" } },
    source: "live",
    autoIndex_effective: false,
  });
  // A collation and a filter literal: withheld. A live name for a code
  // definition: the code index stands for it.
  assert.equal(indexOf(withdraws, "tx_hash_1"), undefined);
  assert.equal(indexOf(withdraws, "status_created_desc"), undefined);

  assert.deepEqual(contractOf(`${FIXTURE_DB}.rate_limit_hits`).indexes, [
    {
      name: "expiresAt_1",
      key: [["expiresAt", 1]],
      unique: false,
      sparse: false,
      expireAfterSeconds: 0,
      source: "live",
      autoIndex_effective: false,
    },
  ]);
  assert.deepEqual(contractOf("scratch.tmp").indexes, []);

  const preview = emitContracts(result, { source: "preview" });
  assert.equal(
    indexOf(contractOf(`${FIXTURE_DB}.users`, preview), "email_1").source,
    "preview",
  );
});

const GENERATE_DDL = fileURLToPath(
  new URL("../../../packages/db/src/cli/generate-ddl.ts", import.meta.url),
);
const DRAFT_DEFERRED = new URL(
  "../../../packages/db/ddl/draft/deferred-constraints.md",
  import.meta.url,
);

test("the D1 DDL from a live users contract creates its live-confirmed unique instead of deferring it [unique-not-live]", (t) => {
  // From the code contracts alone, the draft defers it.
  assert.match(
    readFileSync(DRAFT_DEFERRED, "utf8"),
    /^- \[unique-not-live\] unique uniq_user_referral_code:/m,
  );

  const dir = mkdtempSync(join(tmpdir(), "contracts-ddl-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const contracts = join(dir, "contracts");
  const out = join(dir, "out");
  mkdirSync(contracts);
  for (const name of readdirSync(CODE_DIR).filter((n) => n.endsWith(".json"))) {
    copyFileSync(new URL(name, CODE_DIR), join(contracts, name));
  }
  const users = live.find((c) => c.ns === `${FIXTURE_DB}.users`);
  writeFileSync(join(contracts, "users.json"), users.json);

  const run = spawnSync(
    process.execPath,
    [GENERATE_DDL, "--contracts", contracts, "--out", out],
    { encoding: "utf8", timeout: 170_000 },
  );
  assert.equal(run.status, 0, run.stderr);
  const deferred = readFileSync(join(out, "deferred-constraints.md"), "utf8");
  assert.doesNotMatch(deferred, /\[unique-not-live\] unique uniq_user_referral_code:/);
  // Code-only uniques stay deferred.
  assert.match(deferred, /^- \[unique-not-live\] unique uniq_user_id_line:/m);
  const sql = readdirSync(out)
    .filter((name) => name.endsWith(".sql"))
    .map((name) => readFileSync(join(out, name), "utf8"))
    .join("\n");
  const created = sql
    .split("\n")
    .filter((line) => line.includes("uniq_user_referral_code"));
  assert.equal(created.length, 1, created.join("\n"));
  assert.match(created[0], /^CREATE UNIQUE INDEX "[^"]*users__uniq_user_referral_code" ON /);
  for (const canary of [...CANARIES, ...INDEX_CANARIES]) {
    assert.ok(!sql.includes(canary) && !deferred.includes(canary), `the DDL leaked ${canary}`);
  }
});

/** A code-contract path with one constraint, as the generator writes it. */
const constrained = (segments, declared, kind, ref) => ({
  segments,
  declared_types: [declared],
  observed_types: null,
  presence: null,
  disposition: "migrate",
  null_meaning_post_flip: "undecided",
  fidelity: "none",
  type_tag: false,
  money: null,
  constraints: [{ kind, mongo_enforced: "unknown", ref }],
  source: "code",
});
const codeIndex = (name, field, options = {}) => ({
  name,
  key: [[field, 1]],
  unique: false,
  sparse: false,
  ...options,
  source: "code",
  autoIndex_effective: true,
});
const THINGS = {
  contract_version: 1,
  transform_version: 0,
  relation: "v1",
  namespace: { db: null, collection: "things" },
  source: "code",
  code_refs: [],
  options: {
    timestamps: false,
    autoIndex: true,
    versionKey: false,
    strict: true,
    collection_resolution: "explicit",
  },
  paths: [
    constrained(["code"], "string", "unique", "code_1"),
    constrained(["expires"], "date", "ttl", "expires_1"),
    constrained(["handle"], "string", "unique", "handle_1"),
    constrained(["slug"], "string", "unique", "slug_1"),
  ],
  indexes: [
    codeIndex("code_1", "code", { unique: true }),
    codeIndex("expires_1", "expires", { expireAfterSeconds: 60 }),
    codeIndex("handle_1", "handle", { unique: true }),
  ],
  collection_disposition: "unknown",
};

/** The same collection in a database the prelude never listed. */
const UNLISTED = "archive.things";

/**
 * `unlisted` adds archive.things with documents and either no prelude entry
 * ("no-entry") or an entry that lists no index ("no-indexes"): either way
 * Mongo's indexes there are unknown.
 */
function thingsCensus({ unlisted = null } = {}) {
  const codeContracts = [THINGS];
  const census = createCensus({
    runKey: new Uint8Array(32).fill(4),
    scans: [namespacesScan, keyCensusScan, createIndexScan({ codeContracts })],
    options: { expectedDatabases: [FIXTURE_DB], codeContracts },
  });
  census.namespace(`${FIXTURE_DB}.things`, {
    type: "collection",
    options: {},
    indexes: [
      { v: 2, key: { _id: 1 }, name: "_id_" },
      { v: 2, key: { code: 1 }, name: "code_1", unique: true },
      { v: 2, key: { expires: 1 }, name: "expires_1", expireAfterSeconds: 60 },
      // The code unique's name and key, not unique live.
      { v: 2, key: { handle: 1 }, name: "handle_1" },
      // A live unique on the filtered documents only.
      {
        v: 2,
        key: { slug: 1 },
        name: "slug_1",
        unique: true,
        partialFilterExpression: { slug: { $type: "string" } },
      },
    ],
  });
  census.push(
    `${FIXTURE_DB}.things`,
    doc(objectId("_id", new Uint8Array(12).fill(2)), str("code", "canary-code")),
  );
  if (unlisted === "no-indexes") {
    census.namespace(UNLISTED, { type: "collection", options: {}, indexes: [] });
  }
  if (unlisted !== null) {
    census.push(UNLISTED, doc(objectId("_id", new Uint8Array(12).fill(3))));
  }
  return { census: census.finish(), codeContracts };
}

/** Each constrained path's constraints as kind:mongo_enforced (_id is undeclared). */
const enforcedOf = (contract) =>
  contract.paths
    .filter((p) => p.constraints.length > 0)
    .map((p) => [
      pointerOf(p.segments),
      ...p.constraints.map((c) => `${c.kind}:${c.mongo_enforced}`),
    ]);

test("mongo_enforced for unique and ttl constraints comes from the live indexes", () => {
  const { census, codeContracts } = thingsCensus();
  const [things] = emitContracts(census, { source: "live", codeContracts });
  assert.ok(validateContract(things.contract).ok);
  // handle_1 is not unique live; slug_1 is unique on the filtered documents only.
  assert.deepEqual(enforcedOf(things.contract), [
    ["/code", "unique:yes"],
    ["/expires", "ttl:yes"],
    ["/handle", "unique:no"],
    ["/slug", "unique:no"],
  ]);
  // A code unique whose live index is not unique stays code, so generate-ddl
  // defers it as [unique-not-live] (packages/db/src/ddl/emit.ts defers every
  // unique whose source is not live).
  assert.deepEqual(
    things.contract.indexes.map((index) => [index.name, index.source, index.unique]),
    [
      ["code_1", "live", true],
      ["expires_1", "live", false],
      ["handle_1", "code", true],
      ["slug_1", "live", true],
    ],
  );
  assert.ok(!things.json.includes("canary"));
});

test("without the namespace's index metadata, unique and ttl enforcement is unknown: live fails closed, preview records it", () => {
  for (const unlisted of ["no-entry", "no-indexes"]) {
    const { census, codeContracts } = thingsCensus({ unlisted });
    let failure = null;
    try {
      emitContracts(census, { source: "live", codeContracts });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure instanceof ContractEmitError, `${unlisted}: live must refuse unknown enforcement`);
    assert.equal(failure.code, "CONTRACT_INVALID");
    for (const f of failure.failures) {
      assert.equal(f.ns, UNLISTED);
      assert.ok(
        /^\/paths\/\d+\/constraints\/0\/mongo_enforced$/.test(f.at) ||
          (f.at === "/" && f.rule === "if"),
        `${unlisted}: ${f.at} ${f.rule}`,
      );
    }

    const preview = emitContracts(census, { source: "preview", codeContracts });
    assert.deepEqual(
      enforcedOf(contractOf(`${FIXTURE_DB}.things`, preview))[0],
      ["/code", "unique:yes"],
    );
    const contract = contractOf(UNLISTED, preview);
    assert.deepEqual(
      enforcedOf(contract),
      [
        ["/code", "unique:unknown"],
        ["/expires", "ttl:unknown"],
        ["/handle", "unique:unknown"],
        ["/slug", "unique:unknown"],
      ],
      unlisted,
    );
    assert.ok(contract.indexes.every((index) => index.source === "code"), unlisted);
  }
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

test("a result without the namespaces, keys and indexes sections is refused", () => {
  for (const section of ["namespaces", "keys", "indexes"]) {
    const { [section]: _dropped, ...rest } = result.sections;
    assert.throws(
      () => emitContracts({ ...result, sections: rest }, { source: "live" }),
      (error) =>
        error instanceof ContractEmitError && error.code === "SECTION_MISSING",
      section,
    );
  }
});

test("a validator makes schema constraints unknown: live fails closed, preview records it", () => {
  const census = createCensus({
    runKey: new Uint8Array(32).fill(4),
    scans: [namespacesScan, keyCensusScan, createIndexScan()],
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
    for (const canary of [...CANARIES, ...INDEX_CANARIES]) {
      assert.ok(!json.includes(canary), `a contract leaked ${canary}`);
    }
  }
});
