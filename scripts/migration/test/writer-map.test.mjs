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
    // Its boot hook builds indexes only (index-ddl), so it is no seeder.
    boot_seeders: [],
    r2_delete_jobs: [],
    side_effect_jobs: [],
    scheduler_sites: [],
  });
});

// The freeze manifest (#3157) joined to the collections: a row reaches a
// collection when its file is one of the collection's code-ref files, or
// value-imports the collection's schema file (how an injected model reaches
// it). Pinned against known collections.

const manifest = JSON.parse(
  readFileSync(new URL("../../../docs/migration/freeze-manifest.json", import.meta.url), "utf8"),
);
const row = (key) => {
  const found = section.manifest_rows.find((r) => r.key === key);
  assert.ok(found, `no manifest row ${key}`);
  return found;
};

test("a boot seeder is joined to the collection it seeds", () => {
  const key = "withdraw/stablecoin-withdraw-fee.seed.ts#StablecoinWithdrawFeeSeed.onApplicationBootstrap";
  assert.ok(
    manifest.lifecycle_hooks.some((h) => h.key === key && h.classification === "data-write"),
    "the pin must stay a data-write boot hook in the manifest",
  );
  assert.deepEqual(row(key), {
    key,
    roles: ["boot_seeder"],
    side_effects: [],
    collections_by_code_ref: [],
    collections_by_schema_import: ["feerates"],
  });
  assert.ok(collection("feerates").boot_seeders.includes(key));
  // countries.service.ts injects two models, so its seeder reaches both.
  const countries = "countries/countries.service.ts#CountriesService.onApplicationBootstrap";
  assert.deepEqual(row(countries).collections_by_schema_import, ["admin_regions", "countries"]);
  assert.ok(collection("countries").boot_seeders.includes(countries));
  // An index-ddl or cache-only boot hook is not a seeder.
  for (const hook of manifest.lifecycle_hooks.filter((h) => h.classification !== "data-write")) {
    assert.equal(
      section.manifest_rows.some((r) => r.key === hook.key && r.roles.includes("boot_seeder")),
      false,
      hook.key,
    );
  }
});

test("an R2-deleting job is joined to its collections and carries its side effects", () => {
  const key = "policy/policy-media-write.service.ts#PolicyMediaWriteService.recoverExpiredCommandsOnSchedule";
  assert.ok(manifest.r2_delete_jobs.includes(key));
  assert.deepEqual(row(key), {
    key,
    roles: ["r2_delete_job", "scheduler_site"],
    // From its scheduler_sites row: every role's side effects are merged.
    side_effects: ["r2_delete"],
    collections_by_code_ref: [],
    collections_by_schema_import: ["policy_media_write_commands"],
  });
  assert.ok(collection("policy_media_write_commands").r2_delete_jobs.includes(key));
  assert.ok(collection("policy_media_write_commands").scheduler_sites.includes(key));
  const purge = "user/user.service.ts#UserService.purgeDueAccountDeletionsCron";
  assert.deepEqual(row(purge).roles, ["r2_delete_job", "scheduler_site", "side_effect_job"]);
  assert.deepEqual(row(purge).side_effects, ["email", "partner_api", "r2_delete"]);
  assert.ok(collection("users").r2_delete_jobs.includes(purge));
});

test("a side-effect job is joined through a code ref and through a schema import", () => {
  const push = "notification/push-outbox-consumer.service.ts#PushOutboxConsumerService.scheduledDrain";
  assert.deepEqual(row(push), {
    key: push,
    roles: ["scheduler_site", "side_effect_job"],
    side_effects: ["push"],
    collections_by_code_ref: [],
    collections_by_schema_import: ["push_outbox", "pushdevices"],
  });
  assert.ok(collection("push_outbox").side_effect_jobs.includes(push));
  // involve.service.ts opens affiliate_mint_reservations raw (a code ref).
  const involve = "involve/involve.service.ts#InvolveService.onModuleInit";
  assert.deepEqual(row(involve).roles, ["side_effect_job"]);
  assert.deepEqual(row(involve).side_effects, ["partner_api"]);
  assert.ok(row(involve).collections_by_code_ref.includes("affiliate_mint_reservations"));
  assert.ok(collection("affiliate_mint_reservations").side_effect_jobs.includes(involve));
});

test("every manifest row is listed once, and a row that reaches nothing says so", () => {
  const keys = new Set([
    ...manifest.lifecycle_hooks.filter((h) => h.classification === "data-write").map((h) => h.key),
    ...manifest.r2_delete_jobs,
    ...manifest.side_effect_jobs.map((j) => j.key),
    ...manifest.scheduler_sites.map((s) => s.key),
  ]);
  assert.deepEqual(section.manifest_rows.map((r) => r.key), [...keys].sort());
  // A cron wrapper that delegates to a service imports no schema: listed,
  // reaching nothing, and counted, never dropped.
  const wrapper = "pdpa/pdpa-export-retention.cron.ts#PdpaExportRetentionCron.run";
  assert.deepEqual(row(wrapper).collections_by_code_ref, []);
  assert.deepEqual(row(wrapper).collections_by_schema_import, []);
  assert.equal(
    section.manifest_rows_unjoined,
    section.manifest_rows.filter(
      (r) => r.collections_by_code_ref.length === 0 && r.collections_by_schema_import.length === 0,
    ).length,
  );
  assert.ok(section.manifest_rows_unjoined > 0);
  // Every boot seeder reaches at least one collection.
  for (const r of section.manifest_rows.filter((m) => m.roles.includes("boot_seeder"))) {
    assert.ok(r.collections_by_code_ref.length + r.collections_by_schema_import.length > 0, r.key);
  }
});

test("users refs are split by field group, using the domains.json split", () => {
  const domains = JSON.parse(
    readFileSync(new URL("../../../packages/db/ddl/domains.json", import.meta.url), "utf8"),
  );
  const groups = section.field_groups.filter((g) => g.collection === "users");
  assert.deepEqual(groups.map((g) => g.group), ["identity", "money_core"]);
  const [identity, money] = groups;
  assert.deepEqual(money.fields, [...domains.splits.users.money_core].sort());
  assert.ok(identity.fields.includes("email"));
  assert.equal(identity.fields.some((f) => money.fields.includes(f)), false);
  const schema = "apps/api/src/user/schemas/user.schema.ts";
  // The schema declares every field, so it reaches both groups.
  assert.ok(identity.files_naming_a_field.includes(schema));
  assert.ok(money.files_naming_a_field.includes(schema));
  // The provisional-score operator reads the wallet-freeze fields.
  assert.ok(
    money.files_naming_a_field.includes(
      "apps/api/src/quest-provisional-score/quest-provisional-score.operator-runtime.ts",
    ),
  );
  // The referred_by index migration names fields of both groups: since #3268
  // referred_by itself is money_core (an identity-to-money field that decides
  // a referral payout, approved program §5), and the migration also names an
  // identity field.
  const referredBy = "apps/api/src/user/referred-by-index.migration.ts";
  assert.ok(domains.splits.users.money_core.includes("referred_by"));
  assert.ok(identity.files_naming_a_field.includes(referredBy));
  assert.ok(money.files_naming_a_field.includes(referredBy));
  // A file that names the collection but no field of it may touch any group:
  // listed on every group's row, never assigned to one.
  assert.ok(identity.files_naming_no_field.includes("apps/api/src/migration/read-only-source.ts"));
  assert.deepEqual(identity.files_naming_no_field, money.files_naming_no_field);
  // Every reaching file lands in a group or in files_naming_no_field.
  const users = collection("users");
  const reaching = new Set([...users.reachable_from_schema_files, ...users.reachable_from_raw_files]);
  const placed = new Set([
    ...identity.files_naming_a_field,
    ...money.files_naming_a_field,
    ...identity.files_naming_no_field,
  ]);
  assert.deepEqual([...placed].sort(), [...reaching].sort());
  // offers splits extra_point out to money_core the same way.
  assert.deepEqual(
    section.field_groups.filter((g) => g.collection === "offers").map((g) => [g.group, g.group === "money_core" ? g.fields : null]),
    [
      ["catalog", null],
      ["money_core", ["extra_point"]],
    ],
  );
  assert.equal(section.field_split, "file-names-a-field");
  assert.equal(section.manifest_join, "code-ref-or-schema-import");
});

test("the join reads value imports only and resolves relative and src/ specifiers", () => {
  const schemaFile = "apps/api/src/things/schemas/thing.schema.ts";
  const contract = {
    namespace: { db: null, collection: "things" },
    code_refs: [{ file: schemaFile, symbol: "ThingSchema", kind: "createForClass" }],
    options: { collection_resolution: "explicit" },
    paths: [],
  };
  const sources = {
    "apps/api/src/things/a.cron.ts": "import { Thing } from './schemas/thing.schema';\n",
    "apps/api/src/other/b.service.ts": "import {\n  Thing,\n  type ThingDocument,\n} from 'src/things/schemas/thing.schema';\n",
    "apps/api/src/things/c.service.ts": "import type { ThingDocument } from './schemas/thing.schema';\nimport { type ThingDocument as D } from './schemas/thing.schema';\n",
    "apps/api/src/things/d.service.ts": "import { Model } from 'mongoose';\n",
  };
  const scan = writerMapScanFor([contract], {
    manifest: {
      lifecycle_hooks: [],
      r2_delete_jobs: [],
      side_effect_jobs: [],
      scheduler_sites: ["a.cron.ts#A.run", "b.service.ts#B.run", "c.service.ts#C.run", "d.service.ts#D.run"].map(
        (key, i) => ({ key: `${i === 1 ? "other" : "things"}/${key}`, side_effects: ["none"] }),
      ),
    },
    domains: { version: 1, schemas: {}, modules: {}, collections: {} },
    readSource: (file) => {
      if (!(file in sources)) throw new Error("ENOENT");
      return sources[file];
    },
  });
  const out = scan.create({ options: {}, namespaceNames: () => [], totals: () => null }).finish();
  const reached = Object.fromEntries(out.manifest_rows.map((r) => [r.key, r.collections_by_schema_import]));
  assert.deepEqual(reached, {
    "other/b.service.ts#B.run": ["things"],
    "things/a.cron.ts#A.run": ["things"],
    "things/c.service.ts#C.run": [],
    "things/d.service.ts#D.run": [],
  });
  assert.deepEqual(out.collections[0].scheduler_sites, ["other/b.service.ts#B.run", "things/a.cron.ts#A.run"]);
});

test("the join follows a value re-export and a directory import that resolves to index.ts", () => {
  const contracts = [
    ["things", "apps/api/src/things/schemas/thing.schema.ts", "ThingSchema"],
    ["widgets", "apps/api/src/widgets/schemas/index.ts", "WidgetSchema"],
  ].map(([collection, file, symbol]) => ({
    namespace: { db: null, collection },
    code_refs: [{ file, symbol, kind: "createForClass" }],
    options: { collection_resolution: "explicit" },
    paths: [],
  }));
  const sources = {
    "apps/api/src/things/a.barrel.ts": "export { Thing, ThingSchema } from './schemas/thing.schema';\n",
    "apps/api/src/things/b.barrel.ts": "export type { ThingDocument } from './schemas/thing.schema';\n",
    "apps/api/src/widgets/c.service.ts": "import { Widget } from './schemas';\n",
    "apps/api/src/other/d.service.ts": "import { Widget } from 'src/widgets/schemas';\n",
  };
  const scan = writerMapScanFor(contracts, {
    manifest: {
      lifecycle_hooks: [],
      r2_delete_jobs: [],
      side_effect_jobs: [],
      scheduler_sites: ["things/a.barrel.ts#A.run", "things/b.barrel.ts#B.run", "widgets/c.service.ts#C.run", "other/d.service.ts#D.run"].map(
        (key) => ({ key, side_effects: ["none"] }),
      ),
    },
    domains: { version: 1, schemas: {}, modules: {}, collections: {} },
    readSource: (file) => {
      if (!(file in sources)) throw new Error("ENOENT");
      return sources[file];
    },
  });
  const out = scan.create({ options: {}, namespaceNames: () => [], totals: () => null }).finish();
  assert.deepEqual(Object.fromEntries(out.manifest_rows.map((r) => [r.key, r.collections_by_schema_import])), {
    "other/d.service.ts#D.run": ["widgets"],
    "things/a.barrel.ts#A.run": ["things"],
    // A type-only re-export is erased by TypeScript, so it reaches nothing.
    "things/b.barrel.ts#B.run": [],
    "widgets/c.service.ts#C.run": ["widgets"],
  });
});

test("a domains.json split that names a field the contract lacks is refused", () => {
  const contract = {
    namespace: { db: null, collection: "things" },
    code_refs: [{ file: "apps/api/src/things/schemas/thing.schema.ts", symbol: "ThingSchema", kind: "createForClass" }],
    options: { collection_resolution: "explicit" },
    paths: [{ segments: ["email"] }, { segments: ["wallet"] }, { segments: ["wallet", "balance"] }],
  };
  const options = (split) => ({
    manifest: { lifecycle_hooks: [], r2_delete_jobs: [], side_effect_jobs: [], scheduler_sites: [] },
    domains: { version: 1, schemas: {}, modules: {}, collections: { things: "identity" }, splits: { things: split } },
    readSource: () => "",
  });
  // A field the contract does not have, and one it has only below the top level.
  for (const field of ["balance", "wallet.balance"]) {
    assert.throws(
      () => writerMapScanFor([contract], options({ money_core: [field] })),
      /WRITER_MAP_SPLIT_FIELD_UNKNOWN: a things split names no top-level field/,
      field,
    );
  }
  assert.doesNotThrow(() => writerMapScanFor([contract], options({ money_core: ["wallet"] })));
});

test("a file lands in a field group only when it names one of its fields as a whole identifier or string", () => {
  const dir = "apps/api/src/things";
  const contract = {
    namespace: { db: null, collection: "things" },
    code_refs: [
      { file: `${dir}/schemas/thing.schema.ts`, symbol: "ThingSchema", kind: "createForClass" },
      ...["near", "quoted", "whole"].map((name) => ({
        file: `${dir}/${name}.service.ts`,
        symbol: "THINGS_COLLECTION",
        kind: "raw-collection",
      })),
    ],
    options: { collection_resolution: "explicit" },
    paths: ["address", "email", "withdraw_lock_seq"].map((field) => ({ segments: [field] })),
  };
  const sources = {
    [`${dir}/schemas/thing.schema.ts`]: "@Prop() email: string;\n",
    // Each field only inside a longer identifier: no group.
    [`${dir}/near.service.ts`]:
      "const email_address = row.ipAddress;\nconst addresses = [];\nrow.withdraw_lock_seq_x += 1;\nrow.$address = 1;\n",
    [`${dir}/quoted.service.ts`]: "update({ $set: { \"withdraw_lock_seq\": 1 } }, row.email);\n",
    [`${dir}/whole.service.ts`]: "const update = { address: dto.address };\n",
  };
  const scan = writerMapScanFor([contract], {
    manifest: { lifecycle_hooks: [], r2_delete_jobs: [], side_effect_jobs: [], scheduler_sites: [] },
    domains: {
      version: 1,
      schemas: {},
      modules: {},
      collections: { things: "identity" },
      splits: { things: { money_core: ["address", "withdraw_lock_seq"] } },
    },
    readSource: (file) => {
      if (!(file in sources)) throw new Error("ENOENT");
      return sources[file];
    },
  });
  const out = scan.create({ options: {}, namespaceNames: () => [], totals: () => null }).finish();
  assert.deepEqual(
    out.field_groups.map((g) => [g.group, g.fields, g.files_naming_a_field, g.files_naming_no_field]),
    [
      [
        "identity",
        ["email"],
        [`${dir}/quoted.service.ts`, `${dir}/schemas/thing.schema.ts`],
        [`${dir}/near.service.ts`],
      ],
      [
        "money_core",
        ["address", "withdraw_lock_seq"],
        [`${dir}/quoted.service.ts`, `${dir}/whole.service.ts`],
        [`${dir}/near.service.ts`],
      ],
    ],
  );
});

test("a manifest row whose source cannot be read, or whose key could break the report, is refused", () => {
  const options = (key, readSource = () => "") => ({
    manifest: { lifecycle_hooks: [], r2_delete_jobs: [key], side_effect_jobs: [], scheduler_sites: [] },
    domains: { version: 1, schemas: {}, modules: {}, collections: {} },
    readSource,
  });
  assert.throws(
    () =>
      writerMapScanFor([], options("gone/missing.ts#Gone.run", () => {
        throw new Error("ENOENT");
      })),
    /WRITER_MAP_SOURCE_UNREADABLE/,
  );
  for (const key of ["a/b.ts#C.d|e", "a/b`c.ts#D.e", "../escape.ts#A.b", "a/b.ts", "a/b.ts#"]) {
    assert.throws(() => writerMapScanFor([], options(key)), /WRITER_MAP_MANIFEST_ROW_UNSAFE/, key);
  }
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
