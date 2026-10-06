import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ContractIndex } from "../src/contract.ts";
import { emitContract } from "../src/ddl/emit.ts";
import { keyFunctions } from "../src/ddl/mongo-key.ts";
import {
  translatePartialFilter,
  UnsupportedFilterError,
} from "../src/ddl/partial-filter.ts";
import { contract, index, OBJECT_ID, path, rawOnly } from "./fixtures.ts";

// One test per census #3044 [2] fix. Each synthetic contract mirrors a real
// construct from the code base, and every emitted statement is applied to
// PGlite (PostgreSQL 17.5), so "the SQL is valid" is proven, not assumed.

// pg_trgm backs the text index (§4); PGlite ships it as a contrib extension.
const db = new PGlite({ extensions: { pg_trgm } });
beforeAll(async () => {
  await db.exec(`CREATE EXTENSION IF NOT EXISTS "pg_trgm";`);
});
afterAll(async () => {
  await db.close();
});

async function apply(schema: string, ...sql: string[]): Promise<void> {
  await db.exec(`CREATE SCHEMA "${schema}";\n${sql.join("\n")}`);
}

const MONEY = { scale: 2, scale_kind: "fixed" } as const;
const CODED = /^\[[a-z][a-z0-9-]*\] \S/;

describe("draft DDL fixes (census #3044 [2])", () => {
  it("uses _id inside a compound index key instead of throwing", async () => {
    const { sql } = emitContract(
      contract(
        "support_threads",
        [OBJECT_ID, path(["last_message_at"], ["date"])],
        [
          index("last_message_at_-1__id_-1", [
            ["last_message_at", -1],
            ["_id", -1],
          ]),
        ],
      ),
      { schema: "f_compound_id" },
    );
    expect(sql).toContain(
      `CREATE INDEX "support_threads__last_message_at_-1__id_-1" ON "f_compound_id"."support_threads" ("last_message_at" DESC, id DESC);`,
    );
    await apply("f_compound_id", sql);
  });

  it("derives the TTL column as _ttl_expires_at, so a field named expires_at keeps its own column", async () => {
    const { sql, deferred } = emitContract(
      contract(
        "play_integrity_challenges",
        [
          OBJECT_ID,
          path(["createdAt"], ["date"]),
          path(["expires_at"], ["date"]),
          path(["status"], ["string"]),
        ],
        [
          index("expires_at_1", [["expires_at", 1]], { expireAfterSeconds: 0 }),
          index("createdAt_1", [["createdAt", 1]], {
            expireAfterSeconds: 600,
            partialFilterExpression: { status: "pending" },
          }),
        ],
      ),
      { schema: "f_ttl" },
    );
    expect(sql).toContain(`  "expires_at" timestamptz(3),\n`);
    expect(sql).toContain(`  _ttl_expires_at timestamptz(3),\n`);
    expect(sql).not.toMatch(/^ {2}expires_at /m);
    expect(deferred).toContain(
      `[ttl] ttl expires_at_1: _ttl_expires_at = "expires_at" + 0s; purge enabled only at the flip, with a canary (§4)`,
    );
    expect(deferred).toContain(
      `[ttl] ttl createdAt_1: _ttl_expires_at = "createdAt" + 600s WHERE "status" = 'pending'; purge enabled only at the flip, with a canary (§4)`,
    );
    await apply("f_ttl", sql);
  });

  it("names every column in one table-wide pass, so Mongo fields never collide with the key or metadata", async () => {
    const { sql } = emitContract(
      contract("legacy_rows", [
        path(["_extra"], ["mixed"]),
        OBJECT_ID,
        path(["_src_ts"], ["string"]),
        path(["id"], ["string"]),
        path(["meta"], ["object"]),
        path(["meta", "a"], ["string"]),
        path(["meta_state"], ["string"]),
      ]),
      { schema: "f_names" },
    );
    expect(sql).toContain(`  "id__2" text,\n`);
    expect(sql).toContain(`  "_extra_ejson__2" json,\n  "_extra__2" jsonb,\n`);
    expect(sql).toContain(`  "_src_ts__2" text,\n`);
    expect(sql).toContain(`  "meta_state__2" text,\n`);
    expect(sql).toContain(
      `  _extra_ejson json,\n  _extra_bson bytea,\n  _extra jsonb,\n`,
    );
    await apply("f_names", sql);
  });

  it("keys a raw-only, mixed or numeric _id on (id__t, id) with its (type_class, canonical_value) unique, and keeps a string _id as a plain key", async () => {
    const raw = emitContract(
      rawOnly(
        "quest_conversion_score_operations",
        "apps/api/src/quest-provisional-score/quest-provisional-score.operator-runtime.ts",
      ),
      { schema: "f_ids" },
    );
    expect(raw.sql).toContain(
      `  id__t smallint NOT NULL,\n  id text COLLATE "C" NOT NULL,\n`,
    );
    expect(raw.sql).toContain(`  PRIMARY KEY (id__t, id)\n);`);
    // Mongo's _id index: Int32 5 and Double 5.0 are one _id there.
    expect(raw.keyIndexes).toBe(
      `CREATE UNIQUE INDEX "quest_conversion_score_operations___id_" ON "f_ids"."quest_conversion_score_operations" ("f_ids"."mongo_key"(id__t, id, false)) NULLS NOT DISTINCT;\n`,
    );
    // The key index is not plain DDL: it needs the schema's key function.
    expect(raw.sql).not.toContain("mongo_key");
    expect(raw.keyFunctions).toEqual(["text"]);
    expect(raw.relations).toEqual([
      "quest_conversion_score_operations",
      "quest_conversion_score_operations___id_",
    ]);
    expect(
      raw.deferred.some((line) => line.startsWith("[id-multi-type]")),
    ).toBe(false);
    expect(raw.deferred).toContain(
      "[disposition-unknown] collection quest_conversion_score_operations: disposition unknown blocks the D0 exit (plan §3)",
    );

    const mixed = emitContract(
      contract(
        "mixed_ids",
        [path(["_id"], ["objectId", "string"]), path(["x"], ["string"])],
        [
          index("x_1__id_1", [
            ["x", 1],
            ["_id", 1],
          ]),
        ],
      ),
      { schema: "f_ids" },
    );
    expect(mixed.sql).toContain(`  PRIMARY KEY (id__t, id)\n);`);
    expect(mixed.keyIndexes).toContain(
      `CREATE UNIQUE INDEX "mixed_ids___id_" ON "f_ids"."mixed_ids" ("f_ids"."mongo_key"(id__t, id, false)) NULLS NOT DISTINCT;`,
    );
    // Only a unique keys a multi-typed _id by class; another index waits.
    expect(mixed.deferred).toContain(
      "[id-multi-type] index x_1__id_1: the key includes _id, which has a multi-type key",
    );

    const numeric = emitContract(
      contract("numeric_ids", [path(["_id"], ["int"])]),
      {
        schema: "f_ids",
      },
    );
    expect(numeric.sql).toContain(`  PRIMARY KEY (id__t, id)\n);`);
    expect(numeric.keyIndexes).toContain(
      `CREATE UNIQUE INDEX "numeric_ids___id_" ON "f_ids"."numeric_ids" ("f_ids"."mongo_key"(id__t, id, false)) NULLS NOT DISTINCT;`,
    );

    const text = emitContract(
      contract(
        "scheduler_heartbeats",
        [path(["_id"], ["string"]), path(["beat_at"], ["date"])],
        [
          index("_id_1_beat_at_1", [
            ["_id", 1],
            ["beat_at", 1],
          ]),
        ],
      ),
      { schema: "f_ids" },
    );
    expect(text.sql).toContain(`  id text COLLATE "C" PRIMARY KEY,\n`);
    expect(text.sql).toContain(`(id, "beat_at");`);
    await apply(
      "f_ids",
      ...keyFunctions("f_ids", ["text"]),
      ...[raw, mixed, numeric].flatMap((emitted) => [
        emitted.sql,
        emitted.keyIndexes,
      ]),
      text.sql,
    );
  });

  it("reads $type on a Mixed path from its derived jsonb, never as IS NOT NULL", async () => {
    const { sql, deferred } = emitContract(
      contract(
        "withdrawmethods",
        [OBJECT_ID, path(["status"], ["string"]), path(["user_id"], ["mixed"])],
        [
          index("status_1", [["status", 1]], {
            partialFilterExpression: { user_id: { $type: "objectId" } },
          }),
        ],
      ),
      { schema: "f_type" },
    );
    expect(deferred.filter((line) => line.startsWith("[type-on-mixed]"))).toEqual([]);
    expect(sql).toContain(
      `CREATE INDEX "withdrawmethods__status_1" ON "f_type"."withdrawmethods" ("status") WHERE ("user_id_state" IN ('empty', 'value') AND ("user_id" IS NULL OR (jsonb_typeof("user_id") = 'object' AND "user_id" ?| ARRAY['$oid']) OR (jsonb_typeof("user_id") = 'array' AND "user_id" @? 'strict $[*] ? (exists(@."$oid"))')));`,
    );
    await apply("f_type", sql);
    // Which documents the predicate selects, as Mongo's filter would: an
    // ObjectId or an array holding one; a value held in bytes (jsonb NULL
    // beside a set state) is selected because the cells cannot tell.
    const rows: [string, string | null, string][] = [
      ["oid", `{"$oid":"6d6b00000000000000000001"}`, "value"],
      ["oid-in-array", `["x",{"$oid":"6d6b00000000000000000002"}]`, "value"],
      ["string", `"6d6b00000000000000000003"`, "value"],
      ["array-of-strings", `["x"]`, "value"],
      ["nested-array", `[[{"$oid":"6d6b00000000000000000004"}]]`, "value"],
      ["subdocument", `{"k":{"$oid":"6d6b00000000000000000005"}}`, "value"],
      ["empty-array", "[]", "empty"],
      ["bytes", null, "value"],
      ["null", null, "null"],
      ["missing", null, "missing"],
    ];
    for (const [n, [, jsonb, state]] of rows.entries()) {
      await db.query(
        `INSERT INTO "f_type"."withdrawmethods" (id, user_id, user_id_state) VALUES ($1, $2::jsonb, $3)`,
        [n.toString(16).padStart(24, "0"), jsonb, state],
      );
    }
    const where = / WHERE (.+);$/m.exec(sql)![1]!;
    const { rows: selected } = await db.query<{ id: string }>(
      `SELECT id FROM "f_type"."withdrawmethods" WHERE ${where} ORDER BY id`,
    );
    expect(selected.map(({ id }) => rows[parseInt(id, 16)]![0])).toEqual([
      "oid",
      "oid-in-array",
      "bytes",
    ]);

    const mixed = {
      column: `"m"`,
      presenceName: "m",
      typeTag: null,
      kind: "structured" as const,
      state: `"m_state"`,
      jsonb: `"m"`,
    };
    const translate = (spec: unknown) =>
      translatePartialFilter({ m: { $type: spec } }, () => mixed);
    expect(translate("number")).toContain(
      `"m" ?| ARRAY['$numberInt', '$numberLong', '$numberDouble', '$numberDecimal']`,
    );
    expect(translate(["string", "bool"])).toContain(
      `(jsonb_typeof("m") = 'string') OR (jsonb_typeof("m") = 'boolean')`,
    );
    // Aliases canonical EJSON does not tell apart, or no derived jsonb (an
    // array kept in a child table), stay deferred.
    for (const alias of ["null", "object", "array", "binData", "missing"]) {
      expect(() => translate(alias)).toThrow(UnsupportedFilterError);
    }
    const { jsonb: _jsonb, ...noJsonb } = mixed;
    expect(() =>
      translatePartialFilter({ m: { $type: "objectId" } }, () => noJsonb),
    ).toThrow(/no derived jsonb/);

    const scalar = (field: string) => ({
      column: `"${field}"`,
      presenceName: field,
      typeTag: null,
      kind: "scalar" as const,
      bsonTypes: ["string" as const],
    });
    expect(() =>
      translatePartialFilter({ name: { $type: "null" } }, scalar),
    ).toThrow(UnsupportedFilterError);
    expect(() =>
      translatePartialFilter({ name: { $type: "objectId" } }, scalar),
    ).toThrow(UnsupportedFilterError);
    expect(translatePartialFilter({ name: { $type: "string" } }, scalar)).toBe(
      `"name" IS NOT NULL`,
    );
  });

  it("tests presence on Mixed, object and array columns through <f>_state", async () => {
    const { sql } = emitContract(
      contract(
        "withdraw_fee_coupons",
        [
          OBJECT_ID,
          path(["assigned_user_id"], ["mixed"]),
          path(["code"], ["string"]),
        ],
        [
          index("assigned_user_id_1", [["assigned_user_id", 1]], {
            sparse: true,
          }),
          index("code_1", [["code", 1]], {
            partialFilterExpression: { assigned_user_id: { $exists: true } },
          }),
          index("code_-1", [["code", -1]], {
            partialFilterExpression: { assigned_user_id: { $exists: false } },
          }),
        ],
      ),
      { schema: "f_presence" },
    );
    expect(sql).toContain(
      `CREATE INDEX "withdraw_fee_coupons__assigned_user_id_1" ON "f_presence"."withdraw_fee_coupons" ("assigned_user_id") WHERE "assigned_user_id_state" IN ('null', 'empty', 'value');`,
    );
    expect(sql).toContain(
      `CREATE INDEX "withdraw_fee_coupons__code_1" ON "f_presence"."withdraw_fee_coupons" ("code") WHERE "assigned_user_id_state" IN ('null', 'empty', 'value');`,
    );
    expect(sql).toContain(
      `ON "f_presence"."withdraw_fee_coupons" ("code" DESC) WHERE "assigned_user_id_state" = 'missing';`,
    );
    expect(sql).not.toContain("'assigned_user_id' = ANY(_null_present)");
    await apply("f_presence", sql);
  });

  it("indexes a single array key with GIN jsonb_path_ops and defers compound or unique array keys as multikey", async () => {
    const { sql, deferred } = emitContract(
      contract(
        "gogosense_merchants",
        [
          OBJECT_ID,
          path(["domains"], ["array"]),
          path(["domains", "*"], ["string"]),
          path(["status"], ["string"]),
        ],
        [
          index("domains_1", [["domains", 1]]),
          index("domains_1_status_1", [
            ["domains", 1],
            ["status", 1],
          ]),
          index("domains_unique", [["domains", 1]], {
            unique: true,
            source: "live",
          }),
        ],
      ),
      { schema: "f_array" },
    );
    expect(sql).toContain(
      `CREATE INDEX "gogosense_merchants__domains_1" ON "f_array"."gogosense_merchants" USING gin ("domains" jsonb_path_ops);`,
    );
    expect(deferred).toContain(
      "[multikey] index domains_1_status_1: an array path is multikey in Mongo, mapped in #3026",
    );
    expect(deferred).toContain(
      "[multikey] index domains_unique: an array path is multikey in Mongo, mapped in #3026",
    );
    await apply("f_array", sql);
  });

  it("folds only collation strength 2 without caseLevel to lower(), and defers the rest", async () => {
    const caseLevel = {
      locale: "en",
      strength: 2,
      caseLevel: true,
    } as ContractIndex["collation"];
    const { sql, deferred } = emitContract(
      contract(
        "withdraws",
        [OBJECT_ID, path(["email"], ["string"]), path(["n"], ["int"])],
        [
          index("email_s1", [["email", 1]], {
            collation: { locale: "en", strength: 1 },
          }),
          index("email_s2", [["email", 1]], {
            collation: { locale: "en", strength: 2 },
          }),
          index("email_s2_case", [["email", 1]], { collation: caseLevel }),
          index(
            "email_s2_n",
            [
              ["email", 1],
              ["n", 1],
            ],
            { collation: { locale: "en", strength: 2 } },
          ),
        ],
      ),
      { schema: "f_collation" },
    );
    expect(deferred).toContain(
      "[collation] index email_s1: collation strength 1 needs a nondeterministic ICU collation (§4)",
    );
    expect(deferred).toContain(
      "[collation] index email_s2_case: collation strength 2 with caseLevel needs a nondeterministic ICU collation (§4)",
    );
    expect(sql).toContain(
      `"withdraws__email_s2" ON "f_collation"."withdraws" (lower("email"));`,
    );
    expect(sql).toContain(`(lower("email"), "n");`);
    expect(sql).not.toContain("withdraws__email_s1");
    await apply("f_collation", sql);
  });

  it("still gives multikey, geo and unmappable nested and text keys their own reason codes", () => {
    const { deferred, extensions } = emitContract(
      contract(
        "policy_media_write_commands",
        [
          OBJECT_ID,
          path(["loc"], ["mixed"]),
          path(["planned_assets"], ["array"]),
          path(["planned_assets", "*", "asset"], ["object"]),
          path(["planned_assets", "*", "asset", "object_key"], ["string"]),
          path(["profile"], ["object"]),
          path(["profile", "city"], ["string"]),
          path(["profile", "tags"], ["array"]),
          path(["profile", "tags", "*"], ["string"]),
          path(["profile", "links"], ["mixed"]),
          path(["shopName"], ["string"]),
          path(["code"], ["string", "int"]),
        ],
        [
          index("planned_assets.asset.object_key_1", [
            ["planned_assets.asset.object_key", 1],
          ]),
          index("profile.tags_1", [["profile.tags", 1]]),
          index("profile.0.city_1", [["profile.0.city", 1]]),
          index("shopName.first_1", [["shopName.first", 1]]),
          index("profile.city_sparse", [["profile.city", 1]], { sparse: true }),
          index("shopName_text_status", [
            ["shopName", "text"],
            ["code", 1],
          ]),
          index("code_text", [["code", "text"]]),
          index("profile.city_text", [["profile.city", "text"]]),
          index("loc_2dsphere", [["loc", "2dsphere"]]),
        ],
      ),
      { schema: "f_keys" },
    );
    expect(deferred).toEqual(
      expect.arrayContaining([
        "[multikey] index planned_assets.asset.object_key_1: an array path is multikey in Mongo, mapped in #3026",
        "[multikey] index profile.tags_1: an array path is multikey in Mongo, mapped in #3026",
        "[nested-key] index profile.0.city_1: a positional or empty path segment, needs review",
        "[nested-key] index shopName.first_1: the path's root is not a subdocument or Mixed field, needs review",
        "[nested-key] index profile.city_sparse: a sparse index over a nested key, needs review",
        "[text-index] index shopName_text_status: a text index with other keys, needs review (§4)",
        "[text-index] index code_text: a text key on a field that is not a single-typed string, needs review (§4)",
        "[text-index] index profile.city_text: a text key on a field that is not a single-typed string, needs review (§4)",
        "[geo-or-hashed] index loc_2dsphere: 2dsphere key, mapped in #3026",
      ]),
    );
    expect(extensions).toEqual([]);
  });

  it("maps a nested key under a subdocument or Mixed field to an expression on its derived jsonb", async () => {
    const emitted = emitContract(
      contract(
        "admin_activity_events",
        [
          OBJECT_ID,
          path(["metadata"], ["mixed"]),
          path(["occurred_at"], ["date"]),
          path(["asset"], ["object"]),
          path(["asset", "object_key"], ["string"]),
          path(["cleanup_key"], ["string"]),
        ],
        [
          index("metadata.subject_ids_1_occurred_at_-1", [
            ["metadata.subject_ids", 1],
            ["occurred_at", -1],
          ]),
          index("metadata.a.b'c_1", [["metadata.a.b'c", 1]]),
          index("cleanup_key_1_asset.object_key_1", [
            ["cleanup_key", 1],
            ["asset.object_key", 1],
          ]),
        ],
      ),
      { schema: "f_nested_jsonb" },
    );
    expect(emitted.sql).toContain(
      `CREATE INDEX "admin_activity_events__metadata.subject_ids_1_occurred_at_-1" ON "f_nested_jsonb"."admin_activity_events" (("metadata" -> 'subject_ids'), "occurred_at" DESC);`,
    );
    expect(emitted.sql).toContain(
      `ON "f_nested_jsonb"."admin_activity_events" (("metadata" -> 'a' -> 'b''c'));`,
    );
    expect(emitted.sql).toContain(
      `ON "f_nested_jsonb"."admin_activity_events" ("cleanup_key", ("asset" -> 'object_key'));`,
    );
    // The derived jsonb is wide, so the census must bound each key.
    expect(emitted.deferred).toEqual(
      expect.arrayContaining([
        "[key-width] index metadata.subject_ids_1_occurred_at_-1: key width unverified; the census must show max indexed bytes < 2704 (§4.1)",
        "[key-width] index cleanup_key_1_asset.object_key_1: key width unverified; the census must show max indexed bytes < 2704 (§4.1)",
      ]),
    );
    expect(emitted.deferred.filter((line) => line.startsWith("[nested-key]"))).toEqual([]);
    expect(emitted.keyIndexes).toBe("");
    await apply("f_nested_jsonb", emitted.sql);
  });

  it("keys a unique over a nested path on the class key of the path in <f>_ejson", async () => {
    const emitted = emitContract(
      contract(
        "quest_media_cleanup",
        [
          OBJECT_ID,
          path(["asset"], ["object"]),
          path(["asset", "object_key"], ["string"]),
          path(["cleanup_key"], ["string"]),
        ],
        [
          index(
            "cleanup_key_1_asset_object_key_1",
            [
              ["cleanup_key", 1],
              ["asset.object_key", 1],
            ],
            { unique: true, source: "live" },
          ),
          index("code_unique", [["asset.object_key", 1]], { unique: true }),
        ],
      ),
      { schema: "f_nested_unique" },
    );
    expect(emitted.keyIndexes).toBe(
      `CREATE UNIQUE INDEX "quest_media_cleanup__cleanup_key_1_asset_object_key_1" ON "f_nested_unique"."quest_media_cleanup" ("cleanup_key", "f_nested_unique"."mongo_key"("asset_ejson", "asset_state", 'object_key', false)) NULLS NOT DISTINCT;\n`,
    );
    expect(emitted.keyFunctions).toEqual(["path"]);
    // A code-declared unique is still not enforced while Mongo owns the table.
    expect(emitted.uniqueNotLive).toEqual(["code_unique"]);
    await apply(
      "f_nested_unique",
      ...keyFunctions("f_nested_unique", emitted.keyFunctions),
      emitted.sql,
      emitted.keyIndexes,
    );
  });

  it("maps a text index on a string field to a pg_trgm GIN index and lists the extension", async () => {
    const emitted = emitContract(
      contract(
        "involve_shops",
        [OBJECT_ID, path(["shopName"], ["string"]), path(["status"], ["string"])],
        [
          index("shopName_text", [["shopName", "text"]]),
          index("shopName_text_open", [["shopName", "text"]], {
            partialFilterExpression: { status: "open" },
          }),
        ],
      ),
      { schema: "f_text" },
    );
    expect(emitted.sql).toContain(
      `CREATE INDEX "involve_shops__shopName_text" ON "f_text"."involve_shops" USING gin ("shopName" gin_trgm_ops);`,
    );
    expect(emitted.sql).toContain(
      `CREATE INDEX "involve_shops__shopName_text_open" ON "f_text"."involve_shops" USING gin ("shopName" gin_trgm_ops) WHERE "status" = 'open';`,
    );
    expect(emitted.extensions).toEqual(["pg_trgm"]);
    expect(emitted.deferred.filter((line) => line.startsWith("[text-index]"))).toEqual([]);
    await apply("f_text", emitted.sql);
    const { rows } = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_catalog.pg_indexes WHERE schemaname = 'f_text' AND indexdef LIKE '%gin_trgm_ops%'`,
    );
    expect(rows[0]!.n).toBe(2);
  });

  it("emits identical duplicate indexes once and defers a name declared with two definitions", async () => {
    const { sql, deferred } = emitContract(
      contract(
        "spend_bank_connections",
        [
          OBJECT_ID,
          path(["product"], ["string"]),
          path(["user_id"], ["objectId"]),
        ],
        [
          index("user_id_1", [["user_id", 1]]),
          index("user_id_1", [["user_id", 1]]),
          index("product_1", [["product", 1]]),
          index("product_1", [["product", 1]], { sparse: true }),
        ],
      ),
      { schema: "f_dupes" },
    );
    expect(
      sql.match(/CREATE INDEX "spend_bank_connections__user_id_1"/g),
    ).toHaveLength(1);
    expect(sql).not.toContain("__product_1");
    expect(
      deferred.filter((line) => line.startsWith("[index-name-conflict]")),
    ).toEqual([
      "[index-name-conflict] index product_1: declared more than once with different definitions",
    ]);
    await apply("f_dupes", sql);
  });

  it("gives a money subdocument array's child table every scalar leaf, not only the money ones", async () => {
    const { sql } = emitContract(
      contract("usermycashbacks", [
        OBJECT_ID,
        path(["balance"], ["array"]),
        path(["balance", "*", "_id"], ["objectId"]),
        path(["balance", "*", "amount"], ["double", "int"], {
          money: {
            scale: 2,
            scale_kind: "per-currency",
            currency_field: "currency",
          },
        }),
        path(["balance", "*", "currency"], ["string"]),
        path(["balance", "*", "lastUpdated"], ["date"]),
        path(["balance", "*", "meta"], ["object"]),
        path(["balance", "*", "meta", "note"], ["string"]),
      ]),
      { schema: "f_money_child" },
    );
    expect(sql).toContain(
      [
        `CREATE TABLE "f_money_child"."usermycashbacks__balance" (`,
        `  parent_id text COLLATE "C" NOT NULL,`,
        `  ordinal integer NOT NULL,`,
        `  "_id" text COLLATE "C" CHECK ("_id" ~ '^[0-9a-f]{24}$'),`,
        `  "amount__t" smallint,`,
        `  "amount" numeric,`,
        `  "amount_neg_zero" boolean,`,
        `  "currency" text,`,
        `  "lastUpdated" timestamptz(3),`,
        `  "meta_ejson" json,`,
        `  _null_present text[] NOT NULL DEFAULT '{}',`,
        `  _extra_ejson json,`,
        `  _extra_bson bytea,`,
        `  PRIMARY KEY (parent_id, ordinal)`,
        `);`,
      ].join("\n"),
    );
    await apply("f_money_child", sql);
  });

  it("gives a scalar money array's child table a value column", async () => {
    const { sql } = emitContract(
      contract("money_lists", [
        OBJECT_ID,
        path(["amounts"], ["array"]),
        path(["amounts", "*"], ["double"], { money: MONEY }),
      ]),
      { schema: "f_money_scalar" },
    );
    expect(sql).toContain(
      `CREATE TABLE "f_money_scalar"."money_lists__amounts" (\n  parent_id text COLLATE "C" NOT NULL,\n  ordinal integer NOT NULL,\n  "value" numeric,\n`,
    );
    expect(sql).toContain(`  "amounts_state" text CHECK`);
    await apply("f_money_scalar", sql);
  });

  it("keys a unique over a Mixed path or a multi-typed path on (type_class, canonical_value), and a single-typed field on its column", async () => {
    const { sql, deferred, keyIndexes, ...emitted } = emitContract(
      contract(
        "offers",
        [
          OBJECT_ID,
          path(["mycashback_linked_ids"], ["mixed"]),
          path(["offer_id"], ["string", "int"]),
          path(["rank"], ["double", "int"]),
          path(["source"], ["string"]),
        ],
        [
          index("mycashback_linked_ids_1", [["mycashback_linked_ids", 1]], {
            unique: true,
            source: "live",
          }),
          index(
            "source_1_offer_id_1",
            [
              ["source", 1],
              ["offer_id", 1],
            ],
            { unique: true, source: "live" },
          ),
          index("rank_1", [["rank", 1]], { unique: true, source: "live" }),
        ],
      ),
      { schema: "f_unique_mixed" },
    );
    expect(deferred.filter((line) => !line.startsWith("[key-width]"))).toEqual(
      [],
    );
    expect(keyIndexes).toContain(
      `CREATE UNIQUE INDEX "offers__mycashback_linked_ids_1" ON "f_unique_mixed"."offers" ("f_unique_mixed"."mongo_key"("mycashback_linked_ids_ejson", "mycashback_linked_ids_state", false)) NULLS NOT DISTINCT;`,
    );
    expect(keyIndexes).toContain(
      `CREATE UNIQUE INDEX "offers__source_1_offer_id_1" ON "f_unique_mixed"."offers" ("source", "f_unique_mixed"."mongo_key"("offer_id__t", "offer_id", false)) NULLS NOT DISTINCT;`,
    );
    // A numeric-tagged column too: its key fails closed on a value the
    // codec keeps in the fidelity columns instead of keying it as NULL.
    expect(keyIndexes).toContain(
      `CREATE UNIQUE INDEX "offers__rank_1" ON "f_unique_mixed"."offers" ("f_unique_mixed"."mongo_key"("rank__t", "rank", false)) NULLS NOT DISTINCT;`,
    );
    expect(sql).not.toContain("mongo_key");
    expect(emitted.keyFunctions).toEqual(["text", "numeric", "ejson"]);
    await apply(
      "f_unique_mixed",
      ...keyFunctions("f_unique_mixed", emitted.keyFunctions),
      sql,
      keyIndexes,
    );
  });

  it("lists constraints on nested paths and keeps non-money subdocument arrays as jsonb with a deferred line", async () => {
    const { sql, deferred } = emitContract(
      contract("quests", [
        OBJECT_ID,
        path(["tasks"], ["array"]),
        path(["tasks", "*", "title"], ["string"], {
          constraints: [
            {
              kind: "required",
              mongo_enforced: "no",
              ref: "apps/api/src/point/schemas/quest.schema.ts#QuestSchema",
            },
          ],
        }),
      ]),
      { schema: "f_nested" },
    );
    expect(deferred).toContain(
      "[constraint] required tasks.*.title: added at the flip (§4.1)",
    );
    expect(deferred).toContain(
      "[subdocument-array] subdocument array tasks: kept as jsonb, child table pending #3026 (§4)",
    );
    expect(sql).toContain(`  "tasks_ejson" json,\n  "tasks" jsonb,\n`);
    await apply("f_nested", sql);
  });

  it("defers an index whose key names an undeclared field instead of throwing", () => {
    const { sql, deferred } = emitContract(
      contract("ghosts", [OBJECT_ID], [index("ghost_1", [["ghost", 1]])]),
      { schema: "f_undeclared" },
    );
    expect(sql).not.toContain("CREATE INDEX");
    expect(deferred).toContain(
      "[undeclared-field] index ghost_1: the key names a field the contract does not declare",
    );
  });

  it("copies a money leaf in a single-nested subdocument to a derived numeric column; the subdocument's ejson stays authoritative", async () => {
    const { sql, deferred, layout } = emitContract(
      contract("usermycashback_meta", [
        OBJECT_ID,
        path(["metadata"], ["object"]),
        path(["metadata", "firstTimeBonusAmount"], ["double"], {
          money: MONEY,
        }),
      ]),
      { schema: "f_money_nested" },
    );
    expect(sql).toContain(`  "metadata__firstTimeBonusAmount" numeric,\n`);
    // #3026 decided it: metadata_ejson is authoritative until the flip and
    // the copy is derived, so nothing is left out.
    expect(deferred.filter((line) => line.startsWith("[money-"))).toEqual([]);
    expect(layout.find((entry) => entry.mongoPath === "metadata")).toMatchObject({
      fidelity: "metadata_ejson",
      columns: [
        "metadata_ejson",
        "metadata",
        "metadata_state",
        "metadata__firstTimeBonusAmount",
      ],
    });
    await apply("f_money_nested", sql);
  });

  it("keeps child-table and index names unique within a contract", async () => {
    const result = emitContract(
      contract(
        "wallets",
        [
          OBJECT_ID,
          path(["balance"], ["array"]),
          path(["balance", "*", "amount"], ["double"], { money: MONEY }),
          path(["owner"], ["objectId"]),
        ],
        [index("balance", [["owner", 1]])],
      ),
      { schema: "f_relations" },
    );
    expect(result.relations).toEqual([
      "wallets",
      "wallets__balance",
      "wallets__balance__2",
    ]);
    await apply("f_relations", result.sql);
  });

  it("notes the unverified key width of every btree over text or jsonb", () => {
    const { deferred } = emitContract(
      contract(
        "brands",
        [
          OBJECT_ID,
          path(["createdAt"], ["date"]),
          path(["owner"], ["objectId"]),
          path(["slug"], ["string"]),
        ],
        [
          index("slug_1", [["slug", 1]]),
          index("owner_1_createdAt_1", [
            ["owner", 1],
            ["createdAt", 1],
          ]),
        ],
      ),
      { schema: "f_width" },
    );
    expect(deferred).toContain(
      "[key-width] index slug_1: key width unverified; the census must show max indexed bytes < 2704 (§4.1)",
    );
    expect(deferred.some((line) => line.includes("owner_1_createdAt_1"))).toBe(
      false,
    );
  });

  it("defers a partial-filter literal whose type the column does not hold", async () => {
    const { sql, deferred } = emitContract(
      contract(
        "conversions",
        [
          OBJECT_ID,
          path(["createdAt"], ["date"]),
          path(["n"], ["double", "int"]),
          path(["offer_id"], ["string", "int"]),
          path(["status"], ["string"]),
        ],
        [
          index("status_1", [["status", 1]], {
            partialFilterExpression: { createdAt: { $gt: "" } },
          }),
          index("status_-1", [["status", -1]], {
            partialFilterExpression: { offer_id: { $gt: "" } },
          }),
          index("n_1", [["n", 1]], {
            partialFilterExpression: { n: { $gt: 0 } },
          }),
        ],
      ),
      { schema: "f_literal" },
    );
    expect(deferred).toContain(
      "[filter-type-mismatch] index status_1: a literal of a type the column does not hold, needs review",
    );
    expect(deferred).toContain(
      "[filter-type-mismatch] index status_-1: a literal of a type the column does not hold, needs review",
    );
    expect(sql).toContain(`("n") WHERE "n" > 0;`);
    await apply("f_literal", sql);
  });

  it("adds observed types to the value types, and lists unknown dispositions and excluded collections", async () => {
    const live = emitContract(
      contract("offers_live", [
        path(["_id"], ["objectId"], { source: "live" }),
        path(["legacy_flag"], ["bool"], { disposition: "unknown" }),
        path(["offer_id"], ["string"], {
          observed_types: { string: 3, int: 1 },
          type_tag: true,
          source: "live",
        }),
      ]),
      { schema: "f_live" },
    );
    expect(live.sql).toContain(
      `  "offer_id__t" smallint,\n  "offer_id" text,\n`,
    );
    expect(live.deferred).toContain(
      "[disposition-unknown] path legacy_flag: disposition unknown blocks the D0 exit (plan §3)",
    );

    const excluded = emitContract(
      contract("siwe_nonces", [OBJECT_ID], [], {
        collection_disposition: "exclude-ephemeral",
      }),
      { schema: "f_live" },
    );
    expect(excluded.sql).toBe("");
    expect(excluded.relations).toEqual([]);
    expect(excluded.deferred).toEqual([
      "[exclude-ephemeral] collection siwe_nonces: excluded, no table (plan §3)",
    ]);
    await apply("f_live", live.sql);
  });

  it("gives a Mixed money leaf in a child table a derived numeric beside its ejson, and still defers a top-level one", async () => {
    const { sql, deferred, layout } = emitContract(
      contract("rewardlists", [
        OBJECT_ID,
        path(["data"], ["array"]),
        path(["data", "*"], ["mixed"]),
        path(["data", "*", "reward"], ["mixed"], { money: MONEY }),
        path(["bonus"], ["mixed"], { money: MONEY }),
      ]),
      { schema: "f_money_mixed" },
    );
    // The ejson keeps the value (authoritative until the flip); the numeric
    // is derived from a number, never typed as json (plan §4).
    expect(sql).toContain(`  "reward_ejson" json,\n  "reward" numeric,\n`);
    expect(deferred.filter((line) => line.includes("data.*.reward"))).toEqual([]);
    expect(layout.find((entry) => entry.mongoPath === "data.*.reward")).toEqual({
      table: "rewardlists__data",
      mongoPath: "data.*.reward",
      presenceName: "reward",
      column: "reward_ejson",
      kind: "structured",
      typeTag: null,
      state: null,
      fidelity: "reward_ejson",
      columns: ["reward_ejson", "reward"],
    });
    // No committed contract has a top-level Mixed money field: it stays deferred.
    expect(deferred).toContain(
      "[money-mixed] money bonus: the schema types it Mixed, so its numeric column is decided in #3026",
    );
    await apply("f_money_mixed", sql);
  });

  it("keeps a money string in <f>_text beside a derived numeric column (§4)", async () => {
    const ON_CHAIN = { scale: 0, scale_kind: "on-chain" } as const;
    const { sql, deferred } = emitContract(
      contract("money_strings", [
        OBJECT_ID,
        path(["authorization_amount_atomic"], ["string"], { money: ON_CHAIN }),
        path(["lines"], ["array"]),
        path(["lines", "*", "amount"], ["string"], { money: MONEY }),
        path(["min_spend"], ["string"], { money: MONEY }),
        path(["mixed_amount"], ["double", "int", "string"], { money: MONEY }),
      ]),
      { schema: "f_money_text" },
    );
    expect(sql).toContain(
      `  "authorization_amount_atomic_text" text,\n  "authorization_amount_atomic" numeric(78,0),\n`,
    );
    expect(sql).toContain(`  "min_spend_text" text,\n  "min_spend" numeric,\n`);
    expect(sql).toContain(
      `  "mixed_amount__t" smallint,\n  "mixed_amount_text" text,\n  "mixed_amount" numeric,\n`,
    );
    expect(sql).toContain(`  "amount_text" text,\n  "amount" numeric,\n`);
    expect(deferred).toContain(
      `[money-text] money authorization_amount_atomic: the original string is kept in "authorization_amount_atomic_text"; "authorization_amount_atomic" is derived from it in #3025 (§4)`,
    );
    expect(deferred).toContain(
      `[money-text] money lines.*.amount: the original string is kept in "amount_text"; "amount" is derived from it in #3025 (§4)`,
    );
    await apply("f_money_text", sql);
  });

  it("notes the unverified key width of a text primary key", () => {
    const text = emitContract(
      contract("scheduler_heartbeats_width", [path(["_id"], ["string"])]),
      { schema: "f_pk_width" },
    );
    const raw = emitContract(
      rawOnly("rate_limit_hits", "apps/api/src/auth/mongo-rate-limit.store.ts"),
      { schema: "f_pk_width" },
    );
    const objectId = emitContract(contract("ids_only", [OBJECT_ID]), {
      schema: "f_pk_width",
    });
    const line =
      "[key-width] primary key _id: key width unverified; the census must show max _id bytes < 2704 (§4.1)";
    expect(text.deferred).toContain(line);
    expect(raw.deferred).toContain(line);
    expect(objectId.deferred).not.toContain(line);
  });

  it("starts every deferred line with a bracketed reason code", () => {
    const { deferred } = emitContract(
      contract(
        "users",
        [
          OBJECT_ID,
          path(["email"], ["string"], {
            constraints: [
              { kind: "required", mongo_enforced: "no", ref: "x#User" },
            ],
          }),
          path(["tags"], ["array"]),
          path(["tags", "*", "label"], ["string"]),
        ],
        [
          index("email_1", [["email", 1]], { unique: true }),
          index("email_-1", [["email", -1]], {
            partialFilterExpression: { email: { $regex: "^a" } },
          }),
          index("ghost_1", [["ghost", 1]]),
          index("expires_1", [["email", 1]], { expireAfterSeconds: 60 }),
        ],
      ),
      { schema: "f_codes" },
    );
    expect(deferred.length).toBeGreaterThan(5);
    for (const line of deferred) expect(line).toMatch(CODED);
  });
});
