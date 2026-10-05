import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildDraft } from "../src/cli/generate-ddl.ts";
import type { Contract } from "../src/contract.ts";
import {
  anomaliesRegister,
  linkOwnerTable,
  RESIDUE_CLASSES,
} from "../src/ddl/money.ts";
import { contract, OBJECT_ID, path } from "./fixtures.ts";

// The two money-side tables plan §4 names beside the mirrored collections:
// identity.mycashback_link_owner (the only §4.1 exception, stricter than
// Mongo on purpose) and the sync.money_conversion_anomalies register (I3).

const ROOT = resolve(import.meta.dirname, "..");
const REPO = resolve(ROOT, "../..");
const committed = (name: string) =>
  JSON.parse(
    readFileSync(join(ROOT, "contracts/code", `${name}.json`), "utf8"),
  ) as Contract;

const USER_SCHEMA = {
  file: "apps/api/src/user/schemas/user.schema.ts",
  symbol: "UserSchema",
  kind: "createForClass",
};

function users(withLinkedIds: boolean): Contract {
  return contract(
    "users",
    [
      OBJECT_ID,
      path(["email"], ["string"]),
      ...(withLinkedIds
        ? [
            path(["mycashback_linked_ids"], ["array"]),
            path(["mycashback_linked_ids", "*"], ["mixed"]),
          ]
        : []),
    ],
    [],
    { code_refs: [USER_SCHEMA] },
  );
}

const DOMAINS = {
  version: 1,
  schemas: { content: "W2", identity: "W4" },
  modules: { user: "identity", pdpa: "identity", "legal-documents": "content" },
  collections: { terms_decisions: "identity" },
};

const db = new PGlite();
afterAll(async () => {
  await db.close();
});

async function sqlState(query: Promise<unknown>): Promise<string> {
  try {
    await query;
  } catch (error) {
    return (error as { code?: string }).code ?? "no-code";
  }
  return "ok";
}

const hex = (n: number) => n.toString(16).padStart(24, "0");

describe("identity.mycashback_link_owner (plan §4)", () => {
  beforeAll(async () => {
    await db.exec(`CREATE SCHEMA identity;`);
    await db.exec(
      linkOwnerTable({ schema: "identity", contract: users(true) }),
    );
  });

  const insert = (mycashbackId: string | null, userId: string | null) =>
    db.query(
      `INSERT INTO identity.mycashback_link_owner (mycashback_id, user_id) VALUES ($1, $2)`,
      [mycashbackId, userId],
    );

  it("accepts one owner per normalized id and raises 23505 on a duplicate", async () => {
    expect(await sqlState(insert(hex(1), hex(100)))).toBe("ok");
    expect(await sqlState(insert(hex(1), hex(101)))).toBe("23505");
  });

  it("rejects an uppercase, a 23-character and a non-hex id", async () => {
    expect(
      await sqlState(insert(hex(2).toUpperCase().replace(/0/g, "A"), hex(100))),
    ).toBe("23514");
    expect(await sqlState(insert(hex(3).slice(1), hex(100)))).toBe("23514");
    expect(await sqlState(insert("g".repeat(24), hex(100)))).toBe("23514");
  });

  it("rejects a NULL or non-hex user_id", async () => {
    expect(await sqlState(insert(hex(4), null))).toBe("23502");
    expect(await sqlState(insert(hex(5), "not-an-object-id-at-all!"))).toBe(
      "23514",
    );
  });

  it("fails closed unless users is in identity and declares mycashback_linked_ids", () => {
    expect(() => linkOwnerTable(undefined)).toThrow(
      /LINK_OWNER_SOURCE_MISSING users/,
    );
    expect(() =>
      linkOwnerTable({ schema: "identity", contract: users(false) }),
    ).toThrow(/LINK_OWNER_SOURCE_MISSING users\.mycashback_linked_ids/);
    expect(() =>
      linkOwnerTable({ schema: "money_core", contract: users(true) }),
    ).toThrow(/LINK_OWNER_SOURCE_MISSING users resolves to money_core/);
  });
});

describe("sync.money_conversion_anomalies (plan §4, I3)", () => {
  beforeAll(async () => {
    await db.exec(anomaliesRegister());
  });

  const insert = (row: {
    id: string;
    residue: string | null;
    decimal?: string;
  }) =>
    db.query(
      `INSERT INTO sync.money_conversion_anomalies (collection, _id, path, f8_bits, shortest_decimal, proposed_minor, residue_class) VALUES ('withdraws', $1, 'amount', $2, $3, $4, $5)`,
      [row.id, "-9223372036854775808", row.decimal ?? "-0", "0", row.residue],
    );

  it("accepts a valid row, keeps -0 and NaN as text, and any _id shape", async () => {
    expect(await sqlState(insert({ id: "not-hex", residue: "le_1e_7" }))).toBe(
      "ok",
    );
    expect(
      await sqlState(insert({ id: hex(9), residue: null, decimal: "NaN" })),
    ).toBe("ok");
    const { rows } = await db.query<{ d: string }>(
      `SELECT shortest_decimal AS d FROM sync.money_conversion_anomalies ORDER BY _id`,
    );
    expect(rows.map((row) => row.d)).toEqual(["NaN", "-0"]);
  });

  it("rejects an unknown residue_class and a duplicate (collection, _id, path)", async () => {
    expect(await sqlState(insert({ id: "x", residue: "le_1e_5" }))).toBe(
      "23514",
    );
    expect(await sqlState(insert({ id: "not-hex", residue: "gt_1e_6" }))).toBe(
      "23505",
    );
  });

  it("mirrors the residue classes of packages/money/src/scale.ts", () => {
    const source = readFileSync(
      join(REPO, "packages/money/src/scale.ts"),
      "utf8",
    );
    const union = /export type ResidueClass = ([^;]+);/.exec(source)?.[1];
    expect(union).toBeDefined();
    expect([...union!.matchAll(/"([^"]+)"/g)].map((match) => match[1])).toEqual(
      [...RESIDUE_CLASSES],
    );
  });
});

describe("generate:ddl wiring", () => {
  const writeRuleContracts = () => [
    committed("terms_decisions"),
    committed("pdpa-consent"),
  ];

  it("appends the link owner to identity.sql and writes sync.sql", () => {
    const files = buildDraft([users(true), ...writeRuleContracts()], DOMAINS);
    expect(files.get("identity.sql")).toContain(
      `CREATE TABLE "identity"."mycashback_link_owner" (`,
    );
    expect(files.get("sync.sql")).toContain(
      `CREATE SCHEMA IF NOT EXISTS "sync";`,
    );
    expect(files.get("sync.sql")).toContain(
      `CREATE TABLE "sync"."money_conversion_anomalies" (`,
    );
  });

  it("fails closed without the users path, or with users outside identity", () => {
    expect(() =>
      buildDraft([users(false), ...writeRuleContracts()], DOMAINS),
    ).toThrow(/LINK_OWNER_SOURCE_MISSING users\.mycashback_linked_ids/);
    expect(() =>
      buildDraft([users(true), ...writeRuleContracts()], {
        ...DOMAINS,
        collections: { ...DOMAINS.collections, users: "content" },
      }),
    ).toThrow(/LINK_OWNER_SOURCE_MISSING users resolves to content/);
  });

  it("refuses a collection whose table would take the link owner's name", () => {
    const clash = contract("mycashback_link_owner", [OBJECT_ID], [], {
      code_refs: [{ ...USER_SCHEMA, symbol: "LinkOwnerSchema" }],
    });
    expect(() =>
      buildDraft([users(true), clash, ...writeRuleContracts()], DOMAINS),
    ).toThrow(/RELATION_CONFLICT identity\.mycashback_link_owner/);
  });
});
