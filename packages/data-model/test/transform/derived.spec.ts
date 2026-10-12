import { describe, expect, it } from "vitest";

import { readdirSync } from "node:fs";

import { emitContract } from "../../../db/src/ddl/emit.ts";
import type { Contract } from "../../../db/src/contract.ts";
import { BSON_TYPE } from "../../src/bson-walk.ts";
import { equivalentV1 } from "../../src/equivalence.ts";
import {
  EXTRA_BSON,
  modelFor,
  negZeroCell,
  ROW_COLUMNS_NOT_IN_DDL,
  subtypeCell,
  type SlotModel,
  type TransformModel,
} from "../../src/transform/model.ts";
import type { PgRows } from "../../src/transform/rows.ts";
import { toMongo } from "../../src/transform/to-mongo.ts";
import { toPg } from "../../src/transform/to-pg.ts";
import {
  arr,
  binary,
  date,
  doc,
  double,
  objectId,
  str,
} from "../fixtures/raw-bson-writer.ts";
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

/** Column name to SQL type per table, parsed from the emitted CREATE TABLE statements. */
function ddlColumns(contract: Contract): Map<string, Map<string, string>> {
  const tables = new Map<string, Map<string, string>>();
  const statement = /CREATE TABLE "d2"\."([^"]+)" \(\n([\s\S]*?)\n\);/g;
  for (const [, table, body] of emitContract(contract, {
    schema: "d2",
  }).sql.matchAll(statement)) {
    const columns = new Map<string, string>();
    for (const line of body!.split("\n")) {
      const text = line.trim().replace(/,$/, "");
      if (text.startsWith("PRIMARY KEY")) continue;
      const quoted = /^"((?:[^"]|"")+)"/.exec(text);
      const name = quoted
        ? quoted[1]!.replaceAll('""', '"')
        : text.split(" ")[0]!;
      const head = quoted ? quoted[0].length : name.length;
      columns.set(name, text.slice(head).trim());
    }
    tables.set(table!, columns);
  }
  return tables;
}

/**
 * The codec cells toPg can write beside one table's slots, with their SQL
 * types, mirroring codec.ts: <c>_neg_zero where a column's text can be a
 * Double -0 (a money double's numeric column, every tagged column, a tagged
 * money string's <f>_text), <c>__subtype beside a bytea column, and the
 * _extra_bson envelope on every table.
 */
function codecCells(slots: readonly SlotModel[]): Map<string, string> {
  const cells = new Map<string, string>([[EXTRA_BSON, "bytea"]]);
  for (const { shape } of slots) {
    if (shape.kind === "scalar") {
      if (shape.sql === "numeric" && shape.type === BSON_TYPE.double) {
        cells.set(negZeroCell(shape.column), "boolean");
      }
      if (shape.sql === "bytea")
        cells.set(subtypeCell(shape.column), "smallint");
    } else if (shape.kind === "tagged") {
      cells.set(negZeroCell(shape.column), "boolean");
    } else if (shape.kind === "money-text" && shape.tag !== null) {
      cells.set(negZeroCell(shape.text), "boolean");
    }
  }
  return cells;
}

/** Every table of `model`: the parent, then each child table, with its slots. */
function tablesOf(model: TransformModel): [string, readonly SlotModel[]][] {
  return [
    [model.table, model.slots],
    ...model.slots.flatMap((slot): [string, readonly SlotModel[]][] =>
      slot.shape.kind === "children"
        ? [[slot.shape.child.table, slot.shape.child.slots]]
        : [],
    ),
  ];
}

/** The row columns that are neither a slot's column nor a codec cell. */
const ROW_COLUMNS = new Set([
  "id",
  "id__t",
  "parent_id",
  "ordinal",
  "_null_present",
  "_extra_ejson",
  "_extra",
  "_src_ts",
  "_image_source",
  "_migrated_at",
  "_row_hash",
  "_ttl_expires_at",
]);

const CODE_CONTRACTS = new URL("../../../db/contracts/code/", import.meta.url);

// Each case loads the D1 draft DDL; under machine load that alone can pass
// vitest's 5 s default.
describe("row cells against the D1 draft DDL", { timeout: 60_000 }, () => {
  it("keeps no in-memory cell outside the DDL (#3026)", () => {
    expect(ROW_COLUMNS_NOT_IN_DDL).toEqual([]);
  });

  it("gives every codec cell a DDL column of its type, and the DDL no other, in every committed contract", () => {
    const contracts = [
      allTypesContract(),
      ...readdirSync(CODE_CONTRACTS)
        .filter((name) => name.endsWith(".json"))
        .sort()
        .map((name) => loadContract(name.slice(0, -".json".length))),
    ].filter(
      (contract) => contract.collection_disposition !== "exclude-ephemeral",
    );
    // all-types + every migrate|unknown code contract; rate_limit_hits is
    // exclude-ephemeral via disposition-overlay.json (#3026). #3133 adds
    // partner_order_notices + test_order_logs (+2). #3390 adds erasure_ledger.
    // saved_items (+1) for the favourites page.
    expect(contracts.length).toBe(195);
    const counted = { tables: 0, negZero: 0, subtype: 0 };
    for (const contract of contracts) {
      const columns = ddlColumns(contract);
      const model = modelFor(contract);
      for (const [table, slots] of tablesOf(model)) {
        const ddl = columns.get(table);
        expect(ddl, table).toBeDefined();
        const expected = codecCells(slots);
        const slotColumns = new Set(slots.flatMap((slot) => slot.columns));
        const codec = new Map(
          [...ddl!].filter(
            ([name]) => !slotColumns.has(name) && !ROW_COLUMNS.has(name),
          ),
        );
        expect(codec, table).toEqual(expected);
        counted.tables += 1;
        for (const name of expected.keys()) {
          if (name.endsWith("_neg_zero")) counted.negZero += 1;
          if (name.endsWith("__subtype")) counted.subtype += 1;
        }
      }
    }
    // The committed draft's contract tables, plus all-types' three.
    // #3109 tracking_tap_drop_counts (+1 table) and #3131 note maps (+2 tables).
    // rate_limit_hits dropped from the draft (-1 table) under plan §3.
    // #3133 partner_order_notices + test_order_logs (+2 tables).
    // #3390 erasure_ledger (+1 table, +2 binData subtypes).
    // saved_items (+1 table) for the favourites page.
    expect(counted).toEqual({ tables: 206, negZero: 353, subtype: 6 });
  });

  it("writes -0 flags, a binary subtype and the envelope into those columns (all-types)", () => {
    const contract = allTypesContract();
    const model = modelFor(contract);
    const columns = ddlColumns(contract);
    // f_num before f_bin is out of layout order, so the envelope keeps it.
    const bytes = doc(
      ID(),
      double("f_num", -0),
      binary("f_bin", 4, new Uint8Array(16)),
      double("f_tag", -0),
      double("f_atomic", -0),
      arr("vals", (i) => double(i, -0)),
    );
    const rows = roundTrip(model, bytes);
    const parent = rows.parent.cells;
    expect(parent.f_num_neg_zero).toBe(true);
    expect(parent.f_tag_neg_zero).toBe(true);
    expect(parent.f_atomic_text_neg_zero).toBe(true);
    expect(parent.f_bin__subtype).toBe(4);
    expect(parent._extra_bson).toBeInstanceOf(Uint8Array);
    expect(rows.children.map((row) => row.cells.value_neg_zero)).toEqual([
      true,
    ]);
    for (const row of [rows.parent, ...rows.children]) {
      const ddl = columns.get(row.table)!;
      for (const name of Object.keys(row.cells)) {
        expect(ddl.has(name), `${row.table}.${name}`).toBe(true);
      }
    }
    const types = columns.get(model.table)!;
    expect(
      ["f_num_neg_zero", "f_bin__subtype", "_extra_bson"].map((name) =>
        types.get(name),
      ),
    ).toEqual(["boolean", "smallint", "bytea"]);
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
    it(`writes only DDL columns (${label})`, () => {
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
        const stray = [...names].filter((name) => !ddl!.has(name));
        expect(stray, table).toEqual([]);
      }
    });
  }
});
