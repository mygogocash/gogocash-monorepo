import { describe, expect, it } from "vitest";

import type { Contract, ContractIndex, ContractPath } from "../src/contract.ts";
import { emitContract } from "../src/ddl/emit.ts";
import { pgName, uniqueNames } from "../src/ddl/identifiers.ts";
import { translatePartialFilter } from "../src/ddl/partial-filter.ts";
import { validateContract } from "../src/validate-contract.ts";

function path(
  segments: string[],
  declared_types: ContractPath["declared_types"],
  overrides: Partial<ContractPath> = {},
): ContractPath {
  return {
    segments,
    declared_types,
    observed_types: null,
    presence: null,
    disposition: "migrate",
    null_meaning_post_flip: "undecided",
    fidelity: "none",
    type_tag: declared_types.filter((t) => t !== "null").length > 1,
    money: null,
    constraints: [],
    source: "code",
    ...overrides,
  };
}

function index(
  name: string,
  key: ContractIndex["key"],
  overrides: Partial<ContractIndex> = {},
): ContractIndex {
  return {
    name,
    key,
    unique: false,
    sparse: false,
    source: "code",
    autoIndex_effective: false,
    ...overrides,
  };
}

function contract(
  collection: string,
  paths: ContractPath[],
  indexes: ContractIndex[] = [],
): Contract {
  const built: Contract = {
    contract_version: 1,
    transform_version: 0,
    relation: "v1",
    namespace: { db: null, collection },
    source: "code",
    code_refs: [],
    options: {
      timestamps: true,
      autoIndex: false,
      versionKey: "__v",
      strict: true,
      collection_resolution: "explicit",
    },
    paths,
    indexes,
    collection_disposition: "migrate",
  };
  const valid = validateContract(built);
  expect(valid.ok, JSON.stringify(valid)).toBe(true);
  return built;
}

const ID = path(["_id"], ["objectId"]);

describe("draft DDL (plan §4)", () => {
  it("maps an ObjectId _id to a C-collated text key with a hex check, never char(24)", () => {
    const { sql } = emitContract(contract("users", [ID]), {
      schema: "identity",
    });
    expect(sql).toContain(
      `id text COLLATE "C" PRIMARY KEY CHECK (id ~ '^[0-9a-f]{24}$')`,
    );
    expect(sql).not.toMatch(/char\(24\)/i);
    expect(sql).toContain(`CREATE TABLE "identity"."users" (`);
  });

  it("records presence, keeps Mixed and arrays in fidelity columns, and tags multi-typed paths", () => {
    const { sql } = emitContract(
      contract("offers", [
        ID,
        path(["meta"], ["mixed"]),
        path(["tags"], ["array"]),
        path(["offer_id"], ["string", "int"]),
        path(["title"], ["string", "null"]),
      ]),
      { schema: "catalog" },
    );
    expect(sql).toContain(`_null_present text[] NOT NULL DEFAULT '{}'`);
    expect(sql).toContain(`"meta_ejson" json`);
    expect(sql).toContain(`"meta" jsonb`);
    expect(sql).toContain(
      `"meta_state" text CHECK ("meta_state" IN ('missing', 'null', 'empty', 'value'))`,
    );
    expect(sql).toContain(`"tags_ejson" json`);
    expect(sql).toContain(`"offer_id__t" smallint`);
    expect(sql).toContain(`"offer_id" text`);
    expect(sql).toContain(`"title" text`);
    expect(sql).not.toMatch(/NOT NULL(?! DEFAULT)/);
  });

  it("stores money doubles as numeric with no typmod, and money arrays in a child table", () => {
    const { sql } = emitContract(
      contract("usermycashbacks", [
        ID,
        path(["total"], ["double"], {
          money: { scale: 2, scale_kind: "fixed" },
        }),
        path(["balance"], ["array"]),
        path(["balance", "*", "amount"], ["double"], {
          money: { scale: 2, scale_kind: "per-currency" },
        }),
      ]),
      { schema: "money" },
    );
    expect(sql).toContain(`"total" numeric,`);
    expect(sql).not.toMatch(/numeric\(/);
    expect(sql).toContain(`CREATE TABLE "money"."usermycashbacks__balance" (`);
    expect(sql).toContain(`parent_id text COLLATE "C" NOT NULL`);
    expect(sql).toContain(`PRIMARY KEY (parent_id, ordinal)`);
    expect(sql).not.toContain(`"balance" jsonb`);
  });

  it("adds expires_at for a TTL index and never emits the purge", () => {
    const result = emitContract(
      contract(
        "siwe_nonces",
        [ID, path(["createdAt"], ["date"])],
        [index("createdAt_1", [["createdAt", 1]], { expireAfterSeconds: 600 })],
      ),
      { schema: "identity" },
    );
    expect(result.sql).toContain("expires_at timestamptz(3)");
    expect(result.sql).not.toMatch(/DELETE|TRIGGER/i);
    expect(
      result.deferred.some((line) =>
        line.startsWith("[ttl] ttl createdAt_1: "),
      ),
    ).toBe(true);
  });

  it("emits a live sparse unique with the presence predicate, and defers one Mongo is not known to enforce", () => {
    const paths = [
      ID,
      path(["email"], ["string", "null"]),
      path(["phone"], ["string"]),
    ];
    const live = emitContract(
      contract("users", paths, [
        index("email_1", [["email", 1]], {
          unique: true,
          sparse: true,
          source: "live",
        }),
        index(
          "email_phone_1",
          [
            ["email", 1],
            ["phone", 1],
          ],
          { unique: true, sparse: true, source: "live" },
        ),
      ]),
      { schema: "identity" },
    );
    expect(live.sql).toContain(
      `CREATE UNIQUE INDEX "users__email_1" ON "identity"."users" ("email") NULLS NOT DISTINCT WHERE ("email" IS NOT NULL OR 'email' = ANY(_null_present));`,
    );
    expect(live.sql).toContain(
      `WHERE (("email" IS NOT NULL OR 'email' = ANY(_null_present)) OR ("phone" IS NOT NULL OR 'phone' = ANY(_null_present)))`,
    );

    const code = emitContract(
      contract("users", paths, [
        index("email_1", [["email", 1]], { unique: true, sparse: true }),
      ]),
      { schema: "identity" },
    );
    expect(code.sql).not.toContain("UNIQUE INDEX");
    expect(code.deferred).toContain(
      "[unique-not-live] unique email_1: not live-confirmed, so not enforced while Mongo owns the table (§4.1)",
    );
  });

  it("translates the partial-filter operators the code uses, and defers the rest", () => {
    const columns = (field: string) => ({
      column: `"${field}"`,
      presenceName: field,
      typeTag: field === "offer_id" ? `"offer_id__t"` : null,
    });
    expect(
      translatePartialFilter(
        { tx_hash: { $type: "string", $gt: "" } },
        columns,
      ),
    ).toBe(`"tx_hash" IS NOT NULL AND "tx_hash" > ''`);
    expect(
      translatePartialFilter({ offer_id: { $type: "number" } }, columns),
    ).toBe(`"offer_id__t" IN (1, 16, 18, 19)`);
    expect(translatePartialFilter({ code: { $exists: true } }, columns)).toBe(
      `("code" IS NOT NULL OR 'code' = ANY(_null_present))`,
    );
    expect(
      translatePartialFilter({ status: { $in: ["a", "b"] } }, columns),
    ).toBe(`"status" IN ('a', 'b')`);
    expect(translatePartialFilter({ n: { $gte: 1 } }, columns)).toBe(
      `"n" >= 1`,
    );

    const deferred = emitContract(
      contract(
        "withdraws",
        [ID, path(["x"], ["string"])],
        [
          index("x_1", [["x", 1]], {
            partialFilterExpression: { x: { $regex: "^a" } },
          }),
        ],
      ),
      { schema: "money" },
    ).deferred;
    expect(deferred).toContain(
      "[partial-filter] index x_1: unsupported partial filter operator $regex, needs review",
    );
  });

  it("folds a case-insensitive unique collation to lower()", () => {
    const { sql } = emitContract(
      contract(
        "withdraws",
        [ID, path(["tx_hash"], ["string"])],
        [
          index("tx_hash_1", [["tx_hash", 1]], {
            unique: true,
            source: "live",
            collation: { locale: "en", strength: 2 },
            partialFilterExpression: { tx_hash: { $type: "string", $gt: "" } },
          }),
        ],
      ),
      { schema: "money" },
    );
    expect(sql).toContain(
      `ON "money"."withdraws" (lower("tx_hash")) NULLS NOT DISTINCT WHERE "tx_hash" IS NOT NULL AND "tx_hash" > '';`,
    );
  });

  it("quotes hyphenated names, truncates long ones deterministically and suffixes case collisions", () => {
    const { sql } = emitContract(contract("pdpa-consent", [ID]), {
      schema: "pdpa",
    });
    expect(sql).toContain(`"pdpa"."pdpa-consent"`);
    const long = "a".repeat(80);
    expect(Buffer.byteLength(pgName(long))).toBeLessThanOrEqual(63);
    expect(pgName(long)).toBe(pgName(long));
    expect(pgName(long)).not.toBe(pgName(`${long}b`));
    expect(uniqueNames(["userId", "userid", "UserID"])).toEqual([
      "userId",
      "userid__2",
      "UserID__3",
    ]);
    // A suffixed name is taken too: a later field literally named tag__2
    // must not get the identifier already handed out.
    expect(uniqueNames(["Tag", "tag", "tag__2"])).toEqual([
      "Tag",
      "tag__2",
      "tag__2__2",
    ]);
  });

  it("defers NOT NULL, enum and other constraints to the flip", () => {
    const { sql, deferred } = emitContract(
      contract("users", [
        ID,
        path(["status"], ["string"], {
          constraints: [
            { kind: "enum", mongo_enforced: "no", ref: "User.status" },
            { kind: "required", mongo_enforced: "no", ref: "User.status" },
          ],
        }),
      ]),
      { schema: "identity" },
    );
    expect(sql).not.toMatch(/REFERENCES|CHECK \("status"/);
    expect(deferred).toEqual([
      "[constraint] enum status: added at the flip (§4.1)",
      "[constraint] required status: added at the flip (§4.1)",
    ]);
  });

  it("adds per-group _null_present, _row_hash and _src_ts on a split table, keeping the combined metadata", () => {
    const { sql, deferred } = emitContract(
      contract("users", [
        ID,
        path(["email"], ["string"]),
        path(["wallet_frozen"], ["bool"]),
      ]),
      {
        schema: "identity",
        split: { home: "identity", others: { money_core: ["wallet_frozen"] } },
      },
    );
    expect(deferred.filter((line) => line.startsWith("[split-table]"))).toEqual(
      [],
    );
    expect(sql).toContain(`_null_present text[] NOT NULL DEFAULT '{}'`);
    expect(sql).toContain(`_src_ts bigint`);
    expect(sql).toContain(`_row_hash bytea`);
    expect(sql).toContain(
      `_null_present_identity text[] NOT NULL DEFAULT '{}'`,
    );
    expect(sql).toContain(`_src_ts_identity bigint`);
    expect(sql).toContain(`_row_hash_identity bytea`);
    expect(sql).toContain(
      `_null_present_money_core text[] NOT NULL DEFAULT '{}'`,
    );
    expect(sql).toContain(`_src_ts_money_core bigint`);
    expect(sql).toContain(`_row_hash_money_core bytea`);
    expect(sql.indexOf("_null_present_identity")).toBeLessThan(
      sql.indexOf("_null_present_money_core"),
    );
  });
});
