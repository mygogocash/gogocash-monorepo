import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { afterAll, describe, expect, it } from "vitest";

import type { Contract } from "../src/contract.ts";
import { parseDomains, type Domains } from "../src/ddl/domains.ts";
import { emitContract } from "../src/ddl/emit.ts";
import { lintCatalog, lintSqlText } from "../src/parity/catalog-lints.ts";
import { readColumns, readNames } from "../src/parity/pg-catalog.ts";
import { contract, index, OBJECT_ID, path } from "./fixtures.ts";

// Identifier, reserved-name and money lints (#3026) over the applied draft:
// the SQL text (Postgres truncates long identifiers silently, so the catalog
// cannot show them) and the PGlite 0.3.16 (PostgreSQL 17.5) catalog.

const ROOT = resolve(import.meta.dirname, "..");
const DRAFT = join(ROOT, "ddl/draft");
const MONEY = { scale: 2, scale_kind: "fixed" } as const;

const db = new PGlite();
afterAll(async () => {
  await db.close();
});

function domainsFor(collections: Record<string, string>): Domains {
  return parseDomains({
    version: 1,
    schemas: Object.fromEntries(
      Object.values(collections).map((schema) => [schema, "W0"]),
    ),
    modules: {},
    collections,
  });
}

/** Applies `sql` in fresh schemas, lints the catalog, then drops the schemas. */
async function lintApplied(
  schemas: string[],
  sql: string,
  contracts: Contract[] = [],
): Promise<string[]> {
  await db.exec(
    `${schemas.map((schema) => `CREATE SCHEMA "${schema}";`).join("\n")}\n${sql}`,
  );
  try {
    return lintCatalog(
      { columns: await readColumns(db), names: await readNames(db) },
      {
        contracts,
        domains: domainsFor(
          Object.fromEntries(
            contracts.map((item, position) => [
              item.namespace.collection,
              schemas[Math.min(position, schemas.length - 1)]!,
            ]),
          ),
        ),
      },
    );
  } finally {
    await db.exec(
      schemas.map((schema) => `DROP SCHEMA "${schema}" CASCADE;`).join("\n"),
    );
  }
}

describe("quoted identifiers in the SQL text", () => {
  it("rejects a quoted identifier over 63 bytes, counted in bytes, and skips comments and literals", async () => {
    const long = "a".repeat(64);
    expect(
      lintSqlText([
        { name: "x.sql", sql: `CREATE TABLE "lint"."${long}" (id int);` },
      ]),
    ).toEqual([
      `[identifier-too-long] x.sql:1: "${long}" is 64 bytes; Postgres truncates identifiers to 63 bytes silently`,
    ]);
    expect(
      lintSqlText([
        {
          name: "x.sql",
          sql: `CREATE TABLE "lint"."${"a".repeat(63)}" (id int);`,
        },
      ]),
    ).toEqual([]);
    // 32 characters, 64 bytes in UTF-8.
    expect(
      lintSqlText([
        { name: "x.sql", sql: `CREATE TABLE "${"é".repeat(32)}" ();` },
      ]),
    ).toHaveLength(1);
    // A doubled quote is one byte of the name.
    expect(
      lintSqlText([
        { name: "x.sql", sql: `CREATE TABLE "${"a".repeat(62)}""" ();` },
      ]),
    ).toEqual([]);
    expect(
      lintSqlText([
        { name: "x.sql", sql: `-- "${long}"\nSELECT '"${long}"';` },
      ]),
    ).toEqual([]);

    // Why the text check: Postgres accepts the name and truncates it.
    await db.exec(
      `CREATE SCHEMA lint_long; CREATE TABLE lint_long."${long}" (id int);`,
    );
    const names = await readNames(db);
    await db.exec("DROP SCHEMA lint_long CASCADE;");
    expect(
      names
        .filter((name) => name.schema === "lint_long")
        .map((name) => name.name),
    ).toEqual(["a".repeat(63)]);
  });
});

describe("catalog name collisions", () => {
  it("flags columns, relations and functions that differ only in case, such as an unsuffixed userId/userid", async () => {
    const problems = await lintApplied(
      ["lint_case"],
      [
        `CREATE TABLE lint_case.t ("userId" text, "userid__2" text, "email" text);`,
        `CREATE TABLE lint_case.u ("userId" text, "userid" text);`,
        `CREATE TABLE lint_case."Orders" (id int);`,
        "CREATE TABLE lint_case.orders (id int);",
        `CREATE FUNCTION lint_case."Touch"() RETURNS int LANGUAGE sql AS 'SELECT 1';`,
        "CREATE FUNCTION lint_case.touch() RETURNS int LANGUAGE sql AS 'SELECT 1';",
        "CREATE FUNCTION lint_case.touch(integer) RETURNS int LANGUAGE sql AS 'SELECT 1';",
      ].join("\n"),
    );
    expect(problems).toEqual([
      "[case-collision] lint_case functions Touch, touch differ only in case",
      "[case-collision] lint_case relations Orders, orders differ only in case",
      "[case-collision] lint_case.u columns userId, userid differ only in case",
    ]);
  });
});

describe("metadata and TTL columns", () => {
  const sessions = () =>
    contract(
      "lint_sessions",
      [OBJECT_ID, path(["createdAt"], ["date"]), path(["token"], ["string"])],
      [index("createdAt_1", [["createdAt", 1]], { expireAfterSeconds: 3600 })],
    );
  const plain = () =>
    contract("lint_plain", [OBJECT_ID, path(["token"], ["string"])]);

  it("passes the emitted tables", async () => {
    const ddl = [
      emitContract(sessions(), { schema: "lint_meta" }).sql,
      emitContract(plain(), { schema: "lint_meta" }).sql,
    ].join("\n");
    expect(
      await lintApplied(["lint_meta"], ddl, [sessions(), plain()]),
    ).toEqual([]);
  });

  it("requires per-group metadata columns on a split table", async () => {
    const users = () =>
      contract("lint_users", [
        OBJECT_ID,
        path(["email"], ["string"]),
        path(["wallet_frozen"], ["bool"]),
      ]);
    const split = {
      home: "lint_split",
      others: { money_core: ["wallet_frozen"] },
    };
    const sql = emitContract(users(), { schema: "lint_split", split }).sql;
    await db.exec(`CREATE SCHEMA "lint_split";\n${sql}`);
    try {
      const domains = parseDomains({
        version: 1,
        schemas: { lint_split: "W4", money_core: "W7" },
        modules: {},
        collections: { lint_users: "lint_split" },
        splits: { lint_users: { money_core: ["wallet_frozen"] } },
      });
      expect(
        lintCatalog(
          { columns: await readColumns(db), names: await readNames(db) },
          { contracts: [users()], domains },
        ),
      ).toEqual([]);
      await db.exec(
        `ALTER TABLE lint_split.lint_users DROP COLUMN _row_hash_money_core;`,
      );
      expect(
        lintCatalog(
          { columns: await readColumns(db), names: await readNames(db) },
          { contracts: [users()], domains },
        ),
      ).toEqual([
        "[metadata-column] lint_split.lint_users._row_hash_money_core is missing",
      ]);
    } finally {
      await db.exec(`DROP SCHEMA "lint_split" CASCADE;`);
    }
  });

  it("flags a missing or retyped metadata column, a missing or unwanted TTL column and a TTL column named expires_at", async () => {
    const ddl = [
      emitContract(sessions(), { schema: "lint_meta_bad" }).sql,
      emitContract(plain(), { schema: "lint_meta_bad" }).sql,
      `ALTER TABLE lint_meta_bad.lint_sessions DROP COLUMN _row_hash;`,
      `ALTER TABLE lint_meta_bad.lint_sessions DROP COLUMN _extra_bson;`,
      `ALTER TABLE lint_meta_bad.lint_sessions ALTER COLUMN _extra TYPE text;`,
      `ALTER TABLE lint_meta_bad.lint_sessions DROP COLUMN _ttl_expires_at;`,
      `ALTER TABLE lint_meta_bad.lint_sessions ADD COLUMN expires_at timestamptz(3);`,
      `ALTER TABLE lint_meta_bad.lint_plain ADD COLUMN _ttl_expires_at timestamptz(3);`,
    ].join("\n");
    expect(
      await lintApplied(["lint_meta_bad"], ddl, [sessions(), plain()]),
    ).toEqual([
      "[metadata-column] lint_meta_bad.lint_sessions._extra is text; it must be jsonb",
      "[metadata-column] lint_meta_bad.lint_sessions._extra_bson is missing",
      "[metadata-column] lint_meta_bad.lint_sessions._row_hash is missing",
      "[ttl-column] lint_meta_bad.lint_plain._ttl_expires_at exists, but the contract has no TTL index",
      "[ttl-column] lint_meta_bad.lint_sessions._ttl_expires_at is missing for the TTL index",
      "[ttl-column] lint_meta_bad.lint_sessions.expires_at is not a contract field; the TTL column is _ttl_expires_at",
    ]);
  });

  // The codec writes a child row's undeclared keys and its _extra_bson
  // envelope there too, so a child table needs its row fidelity columns.
  it("flags a child table missing or retyping a row fidelity column", async () => {
    const orders = () =>
      contract("lint_orders", [
        OBJECT_ID,
        path(["lines"], ["array"]),
        path(["lines", "*"], ["object"]),
        path(["lines", "*", "amount"], ["double"], {
          money: { scale: 2, scale_kind: "fixed" },
        }),
      ]);
    const sql = emitContract(orders(), { schema: "lint_child" }).sql;
    expect(await lintApplied(["lint_child"], sql, [orders()])).toEqual([]);
    const bad = [
      emitContract(orders(), { schema: "lint_child_bad" }).sql,
      `ALTER TABLE lint_child_bad.lint_orders__lines DROP COLUMN _extra_bson;`,
      `ALTER TABLE lint_child_bad.lint_orders__lines ALTER COLUMN _extra_ejson TYPE jsonb USING _extra_ejson::jsonb;`,
    ].join("\n");
    expect(await lintApplied(["lint_child_bad"], bad, [orders()])).toEqual([
      "[metadata-column] lint_child_bad.lint_orders__lines._extra_bson is missing",
      "[metadata-column] lint_child_bad.lint_orders__lines._extra_ejson is jsonb; it must be json",
    ]);
    const gone = [
      emitContract(orders(), { schema: "lint_child_gone" }).sql,
      `DROP TABLE lint_child_gone.lint_orders__lines;`,
    ].join("\n");
    expect(await lintApplied(["lint_child_gone"], gone, [orders()])).toEqual([
      "[missing-table] lint_child_gone.lint_orders__lines is not in the catalog",
      "[money-column] lint_child_gone.lint_orders__lines.amount (money lines.*.amount) is missing",
    ]);
  });
});

describe("money columns", () => {
  const wallets = () =>
    contract("lint_wallets", [
      OBJECT_ID,
      path(["balance"], ["double", "int"], { money: MONEY }),
      path(["fee_minor"], ["string"], { money: MONEY }),
      path(["meta"], ["object"]),
      path(["meta", "bonus"], ["double", "int"], { money: MONEY }),
      path(["lines"], ["array"]),
      path(["lines", "*"], ["object"]),
      path(["lines", "*", "amount"], ["double"], { money: MONEY }),
    ]);

  it("passes numeric money columns: top level, money text, a nested copy and a child table", async () => {
    expect(
      await lintApplied(
        ["lint_money"],
        emitContract(wallets(), { schema: "lint_money" }).sql,
        [wallets()],
      ),
    ).toEqual([]);
  });

  it("flags a money column typed jsonb, json or double precision, and a money path with no column", async () => {
    const sql = emitContract(wallets(), { schema: "lint_money_bad" })
      .sql.replace(`"balance" numeric`, `"balance" jsonb`)
      .replace(`"fee_minor" numeric`, `"fee_minor" double precision`)
      .replace(`"meta__bonus" numeric`, `"meta__bonus" json`)
      .replace(`"amount" numeric`, `"amount_cents" numeric`);
    expect(await lintApplied(["lint_money_bad"], sql, [wallets()])).toEqual([
      "[money-column] lint_money_bad.lint_wallets.balance (money balance) is jsonb; money must be numeric or bigint",
      "[money-column] lint_money_bad.lint_wallets.fee_minor (money fee_minor) is double precision; money must be numeric or bigint",
      "[money-column] lint_money_bad.lint_wallets.meta__bonus (money meta.bonus) is json; money must be numeric or bigint",
      "[money-column] lint_money_bad.lint_wallets__lines.amount (money lines.*.amount) is missing",
    ]);
  });

  it("checks a Mixed money leaf's derived numeric in its child table, and exempts a Mixed money field the emitter defers", async () => {
    const rewards = () =>
      contract("lint_rewardlists", [
        OBJECT_ID,
        path(["data"], ["array"]),
        path(["data", "*"], ["object"]),
        path(["data", "*", "reward"], ["mixed"], { money: MONEY }),
        path(["bonus"], ["mixed"], { money: MONEY }),
      ]);
    const { sql, deferred } = emitContract(rewards(), {
      schema: "lint_money_mixed",
    });
    expect(deferred).toContain(
      "[money-mixed] money bonus: the schema types it Mixed, so its numeric column is decided in #3026",
    );
    expect(await lintApplied(["lint_money_mixed"], sql, [rewards()])).toEqual(
      [],
    );
    expect(
      await lintApplied(
        ["lint_money_mixed_bad"],
        emitContract(rewards(), { schema: "lint_money_mixed_bad" }).sql.replace(
          `"reward" numeric`,
          `"reward" jsonb`,
        ),
        [rewards()],
      ),
    ).toEqual([
      "[money-column] lint_money_mixed_bad.lint_rewardlists__data.reward (money data.*.reward) is jsonb; money must be numeric or bigint",
    ]);
  });
});

// scripts/check-migration-sql.mjs scans these sources too and bans the cast
// in any literal, so the fixtures join the numeric cast at runtime: only the
// lint under test ever sees the assembled SQL.
const TO_NUMERIC = "::" + "numeric";

describe("float casts in generated SQL", () => {
  it("rejects float8::numeric and ::double precision)::numeric casts, outside comments and literals", () => {
    expect(
      lintSqlText([
        {
          name: "w.sql",
          sql: [
            `UPDATE t SET a = (b::float8)${TO_NUMERIC};`,
            `UPDATE t SET a = b::float8${TO_NUMERIC};`,
            `UPDATE t SET a = CAST(b AS double precision)${TO_NUMERIC};`,
            `UPDATE t SET a = (b::double precision)${TO_NUMERIC};`,
          ].join("\n"),
        },
      ]),
    ).toEqual([
      "[float-cast] w.sql:1: a cast through float8 to numeric keeps binary float error; cast the original text",
      "[float-cast] w.sql:2: a cast through float8 to numeric keeps binary float error; cast the original text",
      "[float-cast] w.sql:3: a cast through float8 to numeric keeps binary float error; cast the original text",
      "[float-cast] w.sql:4: a cast through float8 to numeric keeps binary float error; cast the original text",
    ]);
    expect(
      lintSqlText([
        {
          name: "w.sql",
          sql: `-- never b::float8${TO_NUMERIC}\nUPDATE t SET a = b::numeric, c = 'x::float8${TO_NUMERIC}';`,
        },
      ]),
    ).toEqual([]);
  });
});

describe("committed D1 draft", () => {
  it("passes every lint", async () => {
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
    const present = readdirSync(DRAFT).filter((name) => name.endsWith(".sql"));
    const schemaFiles = Object.keys(domains.schemas)
      .sort()
      .map((schema) => `${schema}.sql`)
      .filter((name) => present.includes(name));
    const after = ["sync.sql", "write-rules.sql"].filter((name) =>
      present.includes(name),
    );
    const files = [
      ...schemaFiles,
      ...after,
      ...present
        .filter((name) => !schemaFiles.includes(name) && !after.includes(name))
        .sort(),
    ].map((name) => ({ name, sql: readFileSync(join(DRAFT, name), "utf8") }));

    expect(lintSqlText(files)).toEqual([]);

    // catalog.sql runs CREATE EXTENSION pg_trgm (the text index, plan §4).
    const draft = new PGlite({ extensions: { pg_trgm } });
    try {
      for (const file of files) await draft.exec(file.sql);
      const columns = await readColumns(draft);
      expect(columns.length).toBeGreaterThan(1000);
      expect(
        lintCatalog(
          { columns, names: await readNames(draft) },
          { contracts, domains },
        ),
      ).toEqual([]);
    } finally {
      await draft.close();
    }
  });
});
