import { describe, expect, it } from "vitest";

import { emitContract } from "../../../db/src/ddl/emit.ts";
import type { Contract } from "../../../db/src/contract.ts";
import { equivalentV1 } from "../../src/equivalence.ts";
import {
  modelFor,
  ROW_COLUMNS_NOT_IN_DDL,
  type TransformModel,
} from "../../src/transform/model.ts";
import type { PgRows } from "../../src/transform/rows.ts";
import { toMongo } from "../../src/transform/to-mongo.ts";
import { toPg } from "../../src/transform/to-pg.ts";
import { arr, date, doc, objectId, str } from "../fixtures/raw-bson-writer.ts";
import {
  allTypesContract,
  generateDocument,
  loadContract,
} from "../property/generators.ts";
import { createRng } from "../property/prng.ts";

const oid = (n: number) =>
  Uint8Array.from({ length: 12 }, (_, i) => (i === 11 ? n : 0x44));
const oidHex = (n: number) =>
  `${"44".repeat(11)}${n.toString(16).padStart(2, "0")}`;
const ID = () => objectId("_id", oid(0));

function roundTrip(model: TransformModel, bytes: Uint8Array): PgRows {
  const rows = toPg(model, bytes);
  expect(equivalentV1(bytes, toMongo(model, rows)).equal).toBe(true);
  return rows;
}

describe("_ttl_expires_at", () => {
  const nonces = modelFor(loadContract("siwenonces"));
  const tokens = modelFor(loadContract("admintokens"));
  const ttlOf = (model: TransformModel, bytes: Uint8Array) =>
    roundTrip(model, bytes).parent.cells._ttl_expires_at;
  const d1 = 1_700_000_000_000n;
  const d2 = 1_800_000_000_000n;

  it("is the indexed Date plus expireAfterSeconds (siwenonces: 300 s)", () => {
    expect(ttlOf(nonces, doc(ID(), date("createdAt", d1)))).toBe(
      (d1 + 300_000n) * 1000n,
    );
  });

  it("takes an array's earliest Date and ignores the rest", () => {
    const bytes = doc(
      ID(),
      arr(
        "createdAt",
        (i) => date(i, d2),
        (i) => date(i, d1),
        (i) => str(i, "x"),
      ),
    );
    expect(ttlOf(nonces, bytes)).toBe((d1 + 300_000n) * 1000n);
  });

  it("is NULL for a string and for a missing field", () => {
    expect(ttlOf(nonces, doc(ID(), str("createdAt", "2026-01-01")))).toBeNull();
    expect(ttlOf(nonces, doc(ID()))).toBeNull();
  });

  it("is the Date itself when expireAfterSeconds is 0 (admintokens)", () => {
    expect(ttlOf(tokens, doc(ID(), date("expiresAt", d1)))).toBe(d1 * 1000n);
  });

  it("refuses a contract with more than one TTL index", () => {
    const contract = allTypesContract([
      {
        name: "a_1",
        key: [["expires", 1]],
        unique: false,
        sparse: false,
        expireAfterSeconds: 1,
        source: "code",
        autoIndex_effective: true,
      },
      {
        name: "b_1",
        key: [["f_date", 1]],
        unique: false,
        sparse: false,
        expireAfterSeconds: 2,
        source: "code",
        autoIndex_effective: true,
      },
    ]);
    expect(() => toPg(modelFor(contract), doc(ID()))).toThrow(
      expect.objectContaining({ code: "ttl-multiple" }),
    );
  });
});

describe("identity.mycashback_link_owner", () => {
  const users = modelFor(loadContract("users"));

  it("writes one row for an ObjectId and its own hex string, a (b)-class repeat", () => {
    const bytes = doc(
      ID(),
      arr(
        "mycashback_linked_ids",
        (i) => objectId(i, oid(9)),
        (i) => str(i, oidHex(9)),
      ),
    );
    const rows = roundTrip(users, bytes);
    expect(rows.linkOwners).toEqual([
      { mycashback_id: oidHex(9), user_id: oidHex(0) },
    ]);
    expect(rows.linkCounts).toMatchObject({
      items: 2,
      sameType: 0,
      crossType: 1,
    });
  });

  it("gives no rows and no counts outside users", () => {
    const rows = roundTrip(
      modelFor(loadContract("usermycashbacks")),
      doc(
        ID(),
        arr("mycashback_linked_ids", (i) => objectId(i, oid(9))),
      ),
    );
    expect([rows.linkOwners, rows.linkCounts]).toEqual([[], null]);
  });

  it("refuses a users _id that is not an ObjectId", () => {
    expect(() => toPg(users, doc(str("_id", "user-1")))).toThrow(
      expect.objectContaining({ code: "link-owner-id", path: "_id" }),
    );
  });
});

/** Column names per table, parsed from the emitted CREATE TABLE statements. */
function ddlColumns(contract: Contract): Map<string, Set<string>> {
  const tables = new Map<string, Set<string>>();
  const statement = /CREATE TABLE "d2"\."([^"]+)" \(\n([\s\S]*?)\n\);/g;
  for (const [, table, body] of emitContract(contract, {
    schema: "d2",
  }).sql.matchAll(statement)) {
    const columns = new Set<string>();
    for (const line of body!.split("\n")) {
      const text = line.trim();
      if (text.startsWith("PRIMARY KEY")) continue;
      const quoted = /^"((?:[^"]|"")+)"/.exec(text);
      columns.add(
        quoted ? quoted[1]!.replaceAll('""', '"') : text.split(" ")[0]!,
      );
    }
    tables.set(table!, columns);
  }
  return tables;
}

// Each case loads the D1 draft DDL; under machine load that alone can pass
// vitest's 5 s default.
describe("row cells against the D1 draft DDL", { timeout: 60_000 }, () => {
  it("pins the in-memory cells the emitter does not have yet", () => {
    expect(ROW_COLUMNS_NOT_IN_DDL).toEqual([
      "_extra_bson",
      "<column>_neg_zero",
      "<column>__subtype",
    ]);
    // Still a gap: when #3026 adds them, this pin must shrink with it.
    const columns = ddlColumns(loadContract("usermycashbacks"));
    expect(columns.get("usermycashbacks")?.has("_extra_bson")).toBe(false);
    expect(columns.get("usermycashbacks__balance")?.has("_extra_bson")).toBe(
      false,
    );
    expect(
      columns.get("usermycashbacks__balance")?.has("amount_neg_zero"),
    ).toBe(false);
  });

  const contracts: [string, Contract][] = [
    ["all-types", allTypesContract()],
    ...[
      "users",
      "usermycashbacks",
      "offers",
      "withdraws",
      "siwenonces",
      "admintokens",
    ].map((name): [string, Contract] => [name, loadContract(name)]),
  ];

  for (const [label, contract] of contracts) {
    it(`writes only DDL columns or pinned in-memory cells (${label})`, () => {
      const model = modelFor(contract);
      const columns = ddlColumns(contract);
      const seen = new Map<string, Set<string>>();
      const rng = createRng(0xd2);
      for (let i = 0; i < 400; i += 1) {
        let rows: PgRows;
        try {
          rows = toPg(model, generateDocument(rng, model));
        } catch (error) {
          // Refused on purpose: a users _id that is not an ObjectId, an _id
          // whose key text would collide with another type's, and a string
          // _id with no canonical key text.
          const code = (error as { code?: unknown }).code;
          if (
            code === "link-owner-id" ||
            code === "id-ambiguous" ||
            code === "id-unrepresentable"
          ) {
            continue;
          }
          throw error;
        }
        for (const row of [rows.parent, ...rows.children]) {
          const names = seen.get(row.table) ?? new Set<string>();
          for (const name of Object.keys(row.cells)) names.add(name);
          seen.set(row.table, names);
        }
      }
      expect(seen.size).toBeGreaterThan(0);
      for (const [table, names] of seen) {
        const ddl = columns.get(table);
        expect(ddl, table).toBeDefined();
        const stray = [...names].filter((name) => {
          if (ddl!.has(name)) return false;
          if (name === "_extra_bson") return false;
          const owner = /^(.+)(?:_neg_zero|__subtype)$/.exec(name)?.[1];
          return owner === undefined || !ddl!.has(owner);
        });
        expect(stray, table).toEqual([]);
      }
    });
  }
});
