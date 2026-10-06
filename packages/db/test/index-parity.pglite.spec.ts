import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Contract } from "../src/contract.ts";
import { parseDomains, type Domains } from "../src/ddl/domains.ts";
import { emitContract } from "../src/ddl/emit.ts";
import { keyFunctions } from "../src/ddl/mongo-key.ts";
import {
  codeBaseline,
  compareIndexParity,
  fromBaselineV2,
  type BaselineIndex,
  type ParityReport,
} from "../src/parity/index-parity.ts";
import {
  readIndexCatalog,
  type CatalogIndex,
} from "../src/parity/pg-catalog.ts";
import { contract, index, OBJECT_ID, path } from "./fixtures.ts";

// Index parity (#3026): Mongo index definitions, from the code contracts or a
// definitions-only live baseline, against the indexes Postgres actually holds
// once the DDL is applied to PGlite 0.3.16 (PostgreSQL 17.5).

const ROOT = resolve(import.meta.dirname, "..");
const DRAFT = join(ROOT, "ddl/draft");
const NO_WAIVERS = { version: 1, waivers: [] };

/** One synthetic collection with every index shape the comparator derives. */
function orders(): Contract {
  return contract(
    "parity_orders",
    [
      OBJECT_ID,
      path(["user_id"], ["objectId"]),
      path(["email"], ["string", "null"]),
      path(["status"], ["string"]),
      path(["createdAt"], ["date"]),
      path(["tags"], ["array"]),
      path(["tags", "*"], ["string"]),
      path(["title"], ["string"]),
      path(["amount_minor"], ["string"], {
        money: { scale: 0, scale_kind: "fixed" },
      }),
      path(["profile"], ["object"]),
      path(["profile", "city"], ["string"]),
      path(["attrs"], ["mixed"]),
    ],
    [
      index("user_id_1_createdAt_-1", [
        ["user_id", 1],
        ["createdAt", -1],
      ]),
      index("uniq_email", [["email", 1]], {
        unique: true,
        sparse: true,
        source: "live",
      }),
      index("status_open", [["status", 1]], {
        partialFilterExpression: { status: { $in: ["open", "held"] } },
      }),
      index("tags_1", [["tags", 1]]),
      index("email_ci", [["email", 1]], {
        collation: { locale: "en", strength: 2 },
      }),
      index("amount_minor_1", [["amount_minor", 1]]),
      index("title_text", [["title", "text"]]),
      index("uniq_title", [["title", 1]], { unique: true }),
      index("profile.city_1_createdAt_-1", [
        ["profile.city", 1],
        ["createdAt", -1],
      ]),
      index("uniq_attrs_ref", [["attrs.ref.id", 1]], {
        unique: true,
        source: "live",
      }),
      index("attrs_oid", [["attrs", 1]], {
        partialFilterExpression: { attrs: { $type: "objectId" } },
      }),
    ],
  );
}

function domainsFor(schema: string): Domains {
  return parseDomains({
    version: 1,
    schemas: { [schema]: "W0" },
    modules: {},
    collections: { parity_orders: schema },
  });
}

/** PGlite with pg_trgm, the extension a text index needs (§4). */
const trgmDb = () => new PGlite({ extensions: { pg_trgm } });
const db = trgmDb();
beforeAll(async () => {
  await db.exec(`CREATE EXTENSION IF NOT EXISTS "pg_trgm";`);
});
afterAll(async () => {
  await db.close();
});

/** Applies the emitted DDL in its own schema, then `change`, and reads the catalog. */
async function applied(schema: string, change = ""): Promise<CatalogIndex[]> {
  const { sql, keyIndexes, keyFunctions: needed } = emitContract(orders(), {
    schema,
  });
  await db.exec(
    [
      `CREATE SCHEMA "${schema}";`,
      ...keyFunctions(schema, needed),
      sql,
      keyIndexes,
      change,
    ].join("\n"),
  );
  return readIndexCatalog(db);
}

function compare(
  schema: string,
  catalog: readonly CatalogIndex[],
  waivers: unknown = NO_WAIVERS,
  baseline: readonly BaselineIndex[] = codeBaseline([orders()]),
): ParityReport {
  return compareIndexParity(baseline, catalog, {
    contracts: [orders()],
    domains: domainsFor(schema),
    waivers,
  });
}

const table = (schema: string) => `"${schema}"."parity_orders"`;
const pgIndex = (schema: string, name: string) =>
  `"${schema}"."parity_orders__${name}"`;
const rowFor = (report: ParityReport, name: string) =>
  report.rows.find((row) => row.index === name);
const outcome = (report: ParityReport) =>
  Object.fromEntries(
    report.rows.map((row) => [
      row.index,
      row.waiver === null
        ? row.class
        : `${row.class} (${row.waiver.by}: ${row.waiver.reason})`,
    ]),
  );

describe("index parity on PostgreSQL 18", () => {
  it("passes when Postgres holds every index the baseline implies; emitter-deferred indexes are waived and non-contract objects are out of scope", async () => {
    const schema = "parity_match";
    const catalog = await applied(
      schema,
      [
        // Objects slice A adds beside the contract tables: no contract
        // derives them, so the comparator must not count them as extra.
        `CREATE TABLE "${schema}".mycashback_link_owner (link_id text PRIMARY KEY, owner_id text NOT NULL);`,
        `CREATE INDEX mycashback_link_owner_owner ON "${schema}".mycashback_link_owner (owner_id);`,
        "CREATE SCHEMA sync;",
        "CREATE TABLE sync.parity_cursor (id text PRIMARY KEY, at bigint);",
        "CREATE INDEX parity_cursor_at ON sync.parity_cursor (at);",
        `CREATE FUNCTION "${schema}".parity_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;`,
        `CREATE TRIGGER parity_guard BEFORE UPDATE ON ${table(schema)} FOR EACH ROW EXECUTE FUNCTION "${schema}".parity_guard();`,
      ].join("\n"),
    );
    const report = compare(schema, catalog);
    expect(report.failures).toEqual([]);
    expect(report.staleWaivers).toEqual([]);
    expect(report.ok).toBe(true);
    expect(outcome(report)).toEqual({
      _id_: "match",
      amount_minor_1: "match",
      email_ci: "match",
      attrs_oid: "match",
      "profile.city_1_createdAt_-1": "match",
      status_open: "match",
      tags_1: "match",
      title_text: "match",
      uniq_email: "match",
      uniq_attrs_ref: "match",
      uniq_title: "missing (emitter: unique-not-live)",
      "user_id_1_createdAt_-1": "match",
    });
    expect(rowFor(report, "_id_")?.pgIndex).toBe(
      `${schema}.parity_orders_pkey`,
    );
    expect(rowFor(report, "uniq_email")?.predicate).toMatch(/_null_present/);
    expect(rowFor(report, "status_open")?.predicate).toMatch(/open/);
  });

  it("classes a dropped index as missing", async () => {
    const schema = "parity_dropped";
    const report = compare(
      schema,
      await applied(schema, `DROP INDEX ${pgIndex(schema, "status_open")};`),
    );
    expect(report.ok).toBe(false);
    expect(
      report.failures.map((row) => [row.index, row.class, row.pgIndex]),
    ).toEqual([["status_open", "missing", null]]);
  });

  it("classes a unique without NULLS NOT DISTINCT as a definition mismatch", async () => {
    const schema = "parity_nulls";
    const report = compare(
      schema,
      await applied(
        schema,
        [
          `DROP INDEX ${pgIndex(schema, "uniq_email")};`,
          `CREATE UNIQUE INDEX "parity_orders__uniq_email" ON ${table(schema)} ("email") WHERE ("email" IS NOT NULL OR 'email' = ANY(_null_present));`,
        ].join("\n"),
      ),
    );
    expect(report.ok).toBe(false);
    expect(report.failures).toMatchObject([
      {
        index: "uniq_email",
        class: "definition-mismatch",
        differences: ["nulls not distinct: expected true, found false"],
      },
    ]);
  });

  it("classes a wrong sort direction as a definition mismatch", async () => {
    const schema = "parity_desc";
    const report = compare(
      schema,
      await applied(
        schema,
        [
          `DROP INDEX ${pgIndex(schema, "user_id_1_createdAt_-1")};`,
          `CREATE INDEX "parity_orders__user_id_1_createdAt_-1" ON ${table(schema)} ("user_id", "createdAt");`,
        ].join("\n"),
      ),
    );
    expect(report.ok).toBe(false);
    expect(report.failures).toMatchObject([
      {
        index: "user_id_1_createdAt_-1",
        class: "definition-mismatch",
        differences: ["key 2 (createdAt): expected DESC, found ASC"],
      },
    ]);
  });

  it("classes a missing predicate as a definition mismatch", async () => {
    const schema = "parity_predicate";
    const report = compare(
      schema,
      await applied(
        schema,
        [
          `DROP INDEX ${pgIndex(schema, "status_open")};`,
          `CREATE INDEX "parity_orders__status_open" ON ${table(schema)} ("status");`,
        ].join("\n"),
      ),
    );
    expect(report.ok).toBe(false);
    expect(report.failures).toMatchObject([
      {
        index: "status_open",
        class: "definition-mismatch",
        differences: ["predicate: expected one (partial filter), found none"],
      },
    ]);
  });

  it("classes a wrong method, key and uniqueness as definition mismatches, listing each difference", async () => {
    const schema = "parity_shape";
    const report = compare(
      schema,
      await applied(
        schema,
        [
          `DROP INDEX ${pgIndex(schema, "tags_1")};`,
          `CREATE INDEX "parity_orders__tags_1" ON ${table(schema)} ("tags_state");`,
          `DROP INDEX ${pgIndex(schema, "email_ci")};`,
          `CREATE UNIQUE INDEX "parity_orders__email_ci" ON ${table(schema)} ("email");`,
        ].join("\n"),
      ),
    );
    expect(
      report.failures.map((row) => [row.index, row.class, row.differences]),
    ).toEqual([
      [
        "email_ci",
        "definition-mismatch",
        [
          "key 1: expected lower(email), found column email",
          "unique: expected false, found true",
        ],
      ],
      [
        "tags_1",
        "definition-mismatch",
        [
          "method: expected gin, found btree",
          "key 1: expected column tags, found column tags_state",
          "key 1 (tags) operator class: expected jsonb_path_ops, found text_ops",
        ],
      ],
    ]);
  });

  it("classes a text index without gin_trgm_ops and a nested key on the wrong path as definition mismatches", async () => {
    const schema = "parity_nested";
    const report = compare(
      schema,
      await applied(
        schema,
        [
          `DROP INDEX ${pgIndex(schema, "title_text")};`,
          `CREATE INDEX "parity_orders__title_text" ON ${table(schema)} USING gin ("profile" jsonb_path_ops);`,
          `DROP INDEX ${pgIndex(schema, "profile.city_1_createdAt_-1")};`,
          `CREATE INDEX "parity_orders__profile.city_1_createdAt_-1" ON ${table(schema)} (("profile" -> 'town'), "createdAt" DESC);`,
          `DROP INDEX ${pgIndex(schema, "uniq_attrs_ref")};`,
          `CREATE UNIQUE INDEX "parity_orders__uniq_attrs_ref" ON ${table(schema)} ((("attrs" -> 'ref') -> 'id')) NULLS NOT DISTINCT;`,
        ].join("\n"),
      ),
    );
    expect(
      report.failures.map((row) => [row.index, row.class, row.differences]),
    ).toEqual([
      [
        "profile.city_1_createdAt_-1",
        "definition-mismatch",
        ["key 1: expected path(profile, city), found path(profile, town)"],
      ],
      [
        "title_text",
        "definition-mismatch",
        [
          "key 1: expected column title, found column profile",
          "key 1 (title) operator class: expected gin_trgm_ops, found jsonb_path_ops",
        ],
      ],
      [
        "uniq_attrs_ref",
        "definition-mismatch",
        [
          "key 1: expected mongo_key(attrs_ejson, attrs_state, 'ref.id'::text, false), found path(attrs, ref, id)",
        ],
      ],
    ]);
  });

  it("classes an index no baseline index explains as extra, and finds a renamed index by its definition", async () => {
    const schema = "parity_extra";
    const report = compare(
      schema,
      await applied(
        schema,
        [
          `CREATE INDEX "parity_orders__rogue" ON ${table(schema)} ("title");`,
          `ALTER INDEX ${pgIndex(schema, "status_open")} RENAME TO "parity_orders__status_open_v2";`,
        ].join("\n"),
      ),
    );
    expect(report.failures.map((row) => [row.index, row.class])).toEqual([
      ["parity_orders__rogue", "extra"],
    ]);
    expect(rowFor(report, "status_open")).toMatchObject({
      class: "match",
      pgIndex: `${schema}.parity_orders__status_open_v2`,
    });
  });

  it("waives an emitter-deferred index only while it is missing, not when a wrong one exists under its name", async () => {
    const schema = "parity_deferred";
    const report = compare(
      schema,
      await applied(
        schema,
        `CREATE INDEX "parity_orders__uniq_title" ON ${table(schema)} ("title");`,
      ),
    );
    expect(report.failures).toMatchObject([
      {
        index: "uniq_title",
        class: "definition-mismatch",
        differences: [
          "unique: expected true, found false",
          "nulls not distinct: expected true, found false",
        ],
        waiver: null,
      },
    ]);
  });
});

describe("waivers/index-parity.json rules", () => {
  const schema = "parity_waivers";
  let catalog: CatalogIndex[] = [];
  beforeAll(async () => {
    catalog = await applied(
      schema,
      `DROP INDEX ${pgIndex(schema, "status_open")};`,
    );
  });
  const waiver = {
    collection: "parity_orders",
    index: "status_open",
    reason: "replaced by a partial index on the status column",
    issue: "#3026",
  };

  it("accepts a missing index under a waiver with a reason", () => {
    const report = compare(schema, catalog, {
      version: 1,
      waivers: [waiver],
    });
    expect(report.failures).toEqual([]);
    expect(report.ok).toBe(true);
    expect(rowFor(report, "status_open")?.waiver).toEqual({
      by: "waiver",
      reason: waiver.reason,
    });
  });

  it("rejects a waiver without a reason", () => {
    const { reason: _reason, ...withoutReason } = waiver;
    expect(() =>
      compare(schema, catalog, { version: 1, waivers: [withoutReason] }),
    ).toThrow(/INDEX_WAIVERS_INVALID waivers\[0\]\.reason/);
  });

  it("rejects a waiver with an unknown key", () => {
    expect(() =>
      compare(schema, catalog, {
        version: 1,
        waivers: [{ ...waiver, owner: "someone" }],
      }),
    ).toThrow(/INDEX_WAIVERS_INVALID waivers\[0\] unknown key owner/);
  });

  it("fails a stale waiver: one that matches nothing, one whose index now matches and one the emitter already defers", () => {
    const report = compare(schema, catalog, {
      version: 1,
      waivers: [
        waiver,
        { ...waiver, index: "no_such_index" },
        { ...waiver, index: "uniq_email" },
        { ...waiver, index: "uniq_title" },
      ],
    });
    expect(report.failures).toEqual([]);
    expect(report.ok).toBe(false);
    expect(report.staleWaivers).toEqual([
      "parity_orders.no_such_index: matches no index",
      "parity_orders.uniq_email: the index now matches",
      "parity_orders.uniq_title: the emitter already defers it (unique-not-live)",
    ]);
  });
});

describe("the (type_class, canonical_value) key (plan §4)", () => {
  // A multi-typed _id and uniques over a Mixed and a multi-typed path: the
  // emitter keys them on mongo_key(...), and parity derives the same.
  const keyed = () =>
    contract(
      "parity_keys",
      [
        path(["_id"], ["objectId", "string"]),
        path(["user_id"], ["mixed"]),
        path(["offer_id"], ["string", "int"]),
        path(["source"], ["string"]),
      ],
      [
        index("uniq_user", [["user_id", 1]], {
          unique: true,
          sparse: true,
          source: "live",
        }),
        index(
          "uniq_offer",
          [
            ["source", 1],
            ["offer_id", 1],
          ],
          { unique: true, source: "live" },
        ),
      ],
    );

  async function keyedReport(
    schema: string,
    change = "",
  ): Promise<ParityReport> {
    const { sql, keyIndexes } = emitContract(keyed(), { schema });
    await db.exec(
      [
        `CREATE SCHEMA "${schema}";`,
        ...keyFunctions(schema),
        sql,
        keyIndexes,
        change,
      ].join("\n"),
    );
    return compareIndexParity(
      codeBaseline([keyed()]),
      await readIndexCatalog(db),
      {
        contracts: [keyed()],
        domains: parseDomains({
          version: 1,
          schemas: { [schema]: "W0" },
          modules: {},
          collections: { parity_keys: schema },
        }),
        waivers: NO_WAIVERS,
      },
    );
  }

  it("matches the class-key uniques and the multi-typed _id's key index, which is not extra", async () => {
    const report = await keyedReport("parity_keys_match");
    expect(report.failures).toEqual([]);
    expect(report.ok).toBe(true);
    expect(outcome(report)).toEqual({
      _id_: "match",
      uniq_offer: "match",
      uniq_user: "match",
    });
  });

  it("classes a class-key unique rebuilt on its columns as a definition mismatch", async () => {
    const schema = "parity_keys_column";
    const report = await keyedReport(
      schema,
      `DROP INDEX "${schema}"."parity_keys__uniq_offer";
       CREATE UNIQUE INDEX "parity_keys__uniq_offer" ON "${schema}"."parity_keys" ("source", "offer_id") NULLS NOT DISTINCT;`,
    );
    expect(report.failures.map((row) => [row.index, row.differences])).toEqual([
      [
        "uniq_offer",
        [
          "key 2: expected mongo_key(offer_id__t, offer_id, false), found column offer_id",
        ],
      ],
    ]);
  });

  it("fails _id_ when the (id__t, id) primary key has no class-key index, or one on the wrong key", async () => {
    const dropped = "parity_keys_dropped";
    const missing = await keyedReport(
      dropped,
      `DROP INDEX "${dropped}"."parity_keys___id_";`,
    );
    expect(missing.failures.map((row) => [row.index, row.differences])).toEqual(
      [
        [
          "_id_",
          [
            `primary key (id__t, id): expected the (type_class, canonical_value) unique index ${dropped}.parity_keys___id_, found none`,
          ],
        ],
      ],
    );
    const plain = "parity_keys_plain";
    const wrong = await keyedReport(
      plain,
      `DROP INDEX "${plain}"."parity_keys___id_";
       CREATE UNIQUE INDEX "parity_keys___id_" ON "${plain}"."parity_keys" (id) NULLS NOT DISTINCT;`,
    );
    expect(wrong.failures.map((row) => [row.index, row.differences])).toEqual([
      [
        "_id_",
        [
          `${plain}.parity_keys___id_ key 1: expected mongo_key(id__t, id, false), found column id`,
        ],
      ],
    ]);
  });
});

describe("fromBaselineV2", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(ROOT, "test/parity-fixtures/baseline-v2.definitions.json"),
      "utf8",
    ),
  ) as Record<string, unknown>;

  it("keeps definitions only: no target, counts, build metadata or multikey probes", () => {
    const baseline = fromBaselineV2(fixture);
    const text = JSON.stringify(baseline);
    for (const dropped of [
      "target",
      "fixture.invalid",
      "estimatedDocumentCount",
      "meta",
      "collationVersion",
      "multikey",
      "pgTraits",
      "uniqueNulls",
      "summary",
      "hidden",
      "otherOptions",
    ]) {
      expect(text).not.toContain(dropped);
    }
    expect(baseline).toHaveLength(12);
    expect(baseline.find((entry) => entry.name === "email_ci")).toEqual({
      collection: "parity_orders",
      name: "email_ci",
      key: [["email", 1]],
      unique: false,
      sparse: false,
      collation: {
        locale: "en",
        strength: 2,
        alternate: "non-ignorable",
        backwards: false,
        caseFirst: "off",
        caseLevel: false,
        maxVariable: "punct",
        normalization: false,
        numericOrdering: false,
      },
    });
  });

  it("rejects any baselineVersion but 2", () => {
    expect(() => fromBaselineV2({ ...fixture, baselineVersion: 1 })).toThrow(
      /BASELINE_VERSION_UNSUPPORTED baselineVersion 1/,
    );
    expect(() => fromBaselineV2({ collections: [] })).toThrow(
      /BASELINE_VERSION_UNSUPPORTED/,
    );
  });

  it("compares a live-shaped baseline like the code baseline", async () => {
    const schema = "parity_live";
    const report = compare(
      schema,
      await applied(schema),
      NO_WAIVERS,
      fromBaselineV2(fixture),
    );
    expect(report.failures).toEqual([]);
    expect(report.ok).toBe(true);
  });
});

/** Schema files first, then sync.sql and write-rules.sql, then anything else. */
function draftFiles(domains: Domains): string[] {
  const present = readdirSync(DRAFT).filter((name) => name.endsWith(".sql"));
  const schemas = Object.keys(domains.schemas)
    .sort()
    .map((schema) => `${schema}.sql`)
    .filter((name) => present.includes(name));
  const after = ["sync.sql", "write-rules.sql"].filter((name) =>
    present.includes(name),
  );
  const rest = present
    .filter((name) => !schemas.includes(name) && !after.includes(name))
    .sort();
  return [...schemas, ...after, ...rest];
}

describe("committed D1 draft", () => {
  it("matches codeBaseline(contracts/code) with waivers/index-parity.json", async () => {
    const contracts = readdirSync(join(ROOT, "contracts/code"))
      .filter((name) => name.endsWith(".json"))
      .sort()
      .map(
        (name) =>
          JSON.parse(
            readFileSync(join(ROOT, "contracts/code", name), "utf8"),
          ) as Contract,
      );
    const domains = parseDomains(
      JSON.parse(readFileSync(join(ROOT, "ddl/domains.json"), "utf8")),
    );
    const waivers = JSON.parse(
      readFileSync(join(ROOT, "waivers/index-parity.json"), "utf8"),
    ) as unknown;
    const draft = trgmDb();
    try {
      for (const file of draftFiles(domains)) {
        await draft.exec(readFileSync(join(DRAFT, file), "utf8"));
      }
      const report = compareIndexParity(
        codeBaseline(contracts),
        await readIndexCatalog(draft),
        { contracts, domains, waivers },
      );
      expect(report.failures).toEqual([]);
      expect(report.staleWaivers).toEqual([]);
      expect(report.ok).toBe(true);
      expect(
        report.rows.filter((row) => row.class === "match").length,
      ).toBeGreaterThan(300);
    } finally {
      await draft.close();
    }
  });
});
