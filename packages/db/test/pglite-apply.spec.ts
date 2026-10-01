import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Contract, ContractPath } from "../src/contract.ts";
import { emitContract } from "../src/ddl/emit.ts";

// The draft DDL applied to real Postgres (PGlite 0.3.16 is PostgreSQL 17.5),
// so the sparse-unique and presence semantics are proven, not just printed.

function path(
  segments: string[],
  declared_types: ContractPath["declared_types"],
): ContractPath {
  return {
    segments,
    declared_types,
    observed_types: null,
    presence: null,
    disposition: "migrate",
    null_meaning_post_flip: "undecided",
    fidelity: "none",
    type_tag: false,
    money: null,
    constraints: [],
    source: "live",
  };
}

const users: Contract = {
  contract_version: 1,
  transform_version: 0,
  relation: "v1",
  namespace: { db: null, collection: "users" },
  source: "live",
  code_refs: [],
  options: {
    timestamps: true,
    autoIndex: false,
    versionKey: "__v",
    strict: true,
    collection_resolution: "pluralized",
  },
  paths: [
    path(["_id"], ["objectId"]),
    path(["email"], ["string", "null"]),
    path(["profile"], ["object"]),
    path(["total"], ["double"]),
  ],
  indexes: [
    {
      name: "email_1",
      key: [["email", 1]],
      unique: true,
      sparse: true,
      source: "live",
      autoIndex_effective: false,
    },
  ],
  collection_disposition: "migrate",
};
users.paths[3]!.money = { scale: 2, scale_kind: "fixed" };

const db = new PGlite();
const id = (n: number) => n.toString(16).padStart(24, "0");
const insert = (n: number, email: string | null, nullPresent: string[] = []) =>
  db.query(
    `INSERT INTO identity.users (id, email, _null_present) VALUES ($1, $2, $3)`,
    [id(n), email, nullPresent],
  );

beforeAll(async () => {
  await db.exec("CREATE SCHEMA identity;");
  await db.exec(emitContract(users, { schema: "identity" }).sql);
});
afterAll(async () => {
  await db.close();
});

describe("draft DDL on Postgres 17", () => {
  it("runs on PostgreSQL 17", async () => {
    const { rows } = await db.query<{ v: string }>(
      "SELECT current_setting('server_version_num') AS v",
    );
    expect(Number(rows[0]!.v)).toBeGreaterThanOrEqual(170000);
  });

  it("refuses an id that is not 24 lowercase hex characters", async () => {
    await expect(
      db.query(`INSERT INTO identity.users (id) VALUES ('not-an-object-id')`),
    ).rejects.toThrow(/check/i);
  });

  it("a sparse unique allows many documents missing the field", async () => {
    await insert(1, null);
    await insert(2, null);
    const { rows } = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM identity.users WHERE email IS NULL`,
    );
    expect(rows[0]!.n).toBe(2);
  });

  it("but two explicit nulls collide, as in Mongo's sparse unique", async () => {
    await insert(3, null, ["email"]);
    await expect(insert(4, null, ["email"])).rejects.toThrow(/duplicate key/i);
  });

  it("and two equal values collide", async () => {
    await insert(5, "a@x.test");
    await expect(insert(6, "a@x.test")).rejects.toThrow(/duplicate key/i);
  });

  it("stores a money double's shortest decimal exactly", async () => {
    await db.query(
      `INSERT INTO identity.users (id, total) VALUES ($1, $2::numeric)`,
      [id(7), "0.30000000000000004"],
    );
    const { rows } = await db.query<{ total: string }>(
      `SELECT total::text AS total FROM identity.users WHERE id = $1`,
      [id(7)],
    );
    expect(rows[0]!.total).toBe("0.30000000000000004");
  });

  it("keeps a subdocument's exact text in its json fidelity column", async () => {
    const text = '{"b":1,"a":2,"a":3}';
    await db.query(
      `INSERT INTO identity.users (id, profile_ejson) VALUES ($1, $2::json)`,
      [id(8), text],
    );
    const { rows } = await db.query<{ t: string }>(
      `SELECT profile_ejson::text AS t FROM identity.users WHERE id = $1`,
      [id(8)],
    );
    // json keeps key order and duplicate keys; jsonb would not.
    expect(rows[0]!.t).toBe(text);
  });
});
