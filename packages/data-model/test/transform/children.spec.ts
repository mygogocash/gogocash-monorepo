import { describe, expect, it } from "vitest";

import {
  classifyAtScale,
  f64ToBits,
  toShortestDecimal,
} from "../../../money/src/index.ts";
import { equivalentV1 } from "../../src/equivalence.ts";
import { readEnvelope } from "../../src/transform/codec.ts";
import { modelFor } from "../../src/transform/model.ts";
import type { PgRows } from "../../src/transform/rows.ts";
import { toMongo } from "../../src/transform/to-mongo.ts";
import { toPg } from "../../src/transform/to-pg.ts";
import {
  arr,
  date,
  doc,
  double,
  element,
  int32,
  nul,
  objectId,
  str,
  sub,
} from "../fixtures/raw-bson-writer.ts";
import { loadContract } from "../property/generators.ts";

const model = modelFor(loadContract("usermycashbacks"));
const TABLE = "usermycashbacks__balance";
const oid = (n: number) => Uint8Array.from({ length: 12 }, (_, i) => (i === 11 ? n : 0x33));
const oidHex = (n: number) => `${"33".repeat(11)}${n.toString(16).padStart(2, "0")}`;
const ID = () => objectId("_id", oid(0));

function roundTrip(bytes: Uint8Array): PgRows {
  const rows = toPg(model, bytes);
  const back = toMongo(model, rows);
  expect(equivalentV1(bytes, back).equal).toBe(true);
  expect(back).toEqual(bytes);
  return rows;
}

describe("usermycashbacks.balance[] as child rows", () => {
  const sum = 0.1 + 0.2;
  const bytes = doc(
    ID(),
    arr(
      "balance",
      (i) => sub(i, objectId("_id", oid(1)), double("amount", -0), str("currency", "THB")),
      (i) => sub(i, objectId("_id", oid(2)), double("amount", Number.NaN), str("currency", "USD")),
      (i) => sub(i, objectId("_id", oid(3)), int32("amount", 5)),
      (i) => sub(i, objectId("_id", oid(4)), double("amount", sum), str("currency", "THB")),
      // Permuted keys, as Mongoose writes them: amount and currency first.
      (i) =>
        sub(
          i,
          str("currency", "USDT"),
          double("amount", 1.2345675),
          objectId("_id", oid(5)),
          date("createdAt", 1_700_000_000_000n),
        ),
      // A missing currency reads as THB (scale 2).
      (i) => sub(i, objectId("_id", oid(6)), double("amount", 0.125)),
      (i) => sub(i, objectId("_id", oid(7)), double("amount", 0.125), str("currency", "USD")),
    ),
  );

  it("writes one row per element with the shortest decimal and its type tag", () => {
    const rows = roundTrip(bytes);
    expect(rows.parent.cells.balance_state).toBe("value");
    expect(rows.children.map((row) => row.table)).toEqual(Array(7).fill(TABLE));
    expect(rows.children.map((row) => row.cells.ordinal)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(new Set(rows.children.map((row) => row.cells.parent_id))).toEqual(
      new Set([oidHex(0)]),
    );
    expect(rows.children.map((row) => [row.cells.amount__t, row.cells.amount])).toEqual([
      [1, "0"],
      [1, "NaN"],
      [16, "5"],
      [1, "0.30000000000000004"],
      [1, "1.2345675"],
      [1, "0.125"],
      [1, "0.125"],
    ]);
    expect(rows.children[0]!.cells.amount_neg_zero).toBe(true);
    expect(rows.children[0]!.cells._id).toBe(oidHex(1));
    expect(rows.children[4]!.cells.createdAt).toBe(1_700_000_000_000_000n);
  });

  it("records a permuted subdocument's key order in the child row only", () => {
    const rows = roundTrip(bytes);
    expect(rows.children[0]!.cells._extra_bson).toBeUndefined();
    expect(readEnvelope(rows.children[4]!.cells._extra_bson, "").order).toBeDefined();
  });

  it("registers exactly the doubles classifyAtScale finds inexact", () => {
    const rows = roundTrip(bytes);
    const expected = [
      { ordinal: 1, value: Number.NaN, scale: 6, minor: null },
      { ordinal: 3, value: sum, scale: 2, minor: "30" },
      { ordinal: 4, value: 1.2345675, scale: 6, minor: "1234567" },
      { ordinal: 5, value: 0.125, scale: 2, minor: "12" },
    ].map(({ ordinal, value, scale, minor }) => {
      const check = classifyAtScale(value, scale);
      expect(check.exact).toBe(false);
      return {
        collection: "usermycashbacks",
        _id: oidHex(0),
        path: `balance.${ordinal}.amount`,
        f8_bits: BigInt.asIntN(64, f64ToBits(value)),
        shortest_decimal: toShortestDecimal(value).text,
        proposed_minor: minor,
        residue_class: check.residueClass,
      };
    });
    expect(rows.anomalies).toEqual(expected);
    // -0, Int32 5 and 0.125 USD at scale 6 are exact: no rows.
    expect(classifyAtScale(-0, 2).exact).toBe(true);
    expect(classifyAtScale(0.125, 6).exact).toBe(true);
  });

  it("round-trips -0 and NaN bit for bit", () => {
    const back = toMongo(model, toPg(model, bytes));
    expect(back).toEqual(bytes);
  });

  it("keeps [] apart from null, missing and a non-array", () => {
    const empty = roundTrip(doc(ID(), arr("balance")));
    expect([empty.parent.cells.balance_state, empty.children]).toEqual(["empty", []]);
    const nulled = roundTrip(doc(ID(), nul("balance")));
    expect(nulled.parent.cells.balance_state).toBe("null");
    expect(nulled.parent.cells._null_present).toEqual([]);
    const missing = roundTrip(doc(ID()));
    expect(missing.parent.cells.balance_state).toBe("missing");
    const text = roundTrip(doc(ID(), str("balance", "")));
    expect([text.parent.cells.balance_state, text.children]).toEqual(["value", []]);
    expect(text.parent.cells._extra_ejson ?? text.parent.cells._extra_bson).not.toBeNull();
  });

  it("keeps an element that is not a document in its child row's envelope", () => {
    const rows = roundTrip(
      doc(
        ID(),
        arr(
          "balance",
          (i) => sub(i, double("amount", 1)),
          (i) => str(i, "stray"),
          (i) => nul(i),
        ),
      ),
    );
    expect(rows.children).toHaveLength(3);
    expect(readEnvelope(rows.children[1]!.cells._extra_bson, "").value?.type).toBe(0x02);
    expect(readEnvelope(rows.children[2]!.cells._extra_bson, "").value?.type).toBe(0x0a);
  });

  it("keeps an array with out-of-order keys whole in the parent's fidelity", () => {
    const rows = roundTrip(
      doc(
        ID(),
        element(0x04, "balance", doc(sub("1", double("amount", 1)), sub("0", double("amount", 2)))),
      ),
    );
    expect(rows.children).toEqual([]);
    expect(rows.parent.cells.balance_state).toBe("value");
    expect(readEnvelope(rows.parent.cells._extra_bson, "").extras).toBeInstanceOf(Uint8Array);
  });

  describe("toMongo on balance rows that contradict balance_state", () => {
    const rows = toPg(model, doc(ID(), arr("balance", (i) => sub(i, double("amount", 1)))));
    const withParent = (cells: Record<string, unknown>, children = rows.children): PgRows => ({
      ...rows,
      parent: {
        table: rows.parent.table,
        cells: { ...rows.parent.cells, ...cells } as PgRows["parent"]["cells"],
      },
      children,
    });
    const mismatch = expect.objectContaining({ code: "presence-mismatch", path: "balance" });

    it("refuses child rows beside 'missing' or 'null'", () => {
      expect(rows.children).toHaveLength(1);
      for (const state of ["missing", "null"]) {
        expect(() => toMongo(model, withParent({ balance_state: state }))).toThrow(mismatch);
      }
    });

    it("refuses 'value' with neither child rows nor an extra of that name", () => {
      expect(() => toMongo(model, withParent({ balance_state: "value" }, []))).toThrow(mismatch);
    });

    it("refuses an extra balance beside child rows that hold one", () => {
      const text = toPg(model, doc(ID(), str("balance", ""))).parent.cells;
      expect(typeof text._extra_ejson).toBe("string");
      expect(() =>
        toMongo(model, withParent({ _extra_ejson: text._extra_ejson })),
      ).toThrow(mismatch);
    });
  });

  it("copies a money subdocument value and registers it when inexact", () => {
    const rows = roundTrip(doc(ID(), sub("metadata", double("firstTimeBonusAmount", 0.125))));
    expect(rows.parent.cells.metadata__firstTimeBonusAmount).toBe("0.125");
    expect(rows.anomalies.map((anomaly) => anomaly.path)).toEqual([
      "metadata.firstTimeBonusAmount",
    ]);
    // The ejson is authoritative (#3026): toMongo reads it, never the copy.
    const changed = {
      ...rows,
      parent: {
        ...rows.parent,
        cells: { ...rows.parent.cells, metadata__firstTimeBonusAmount: "9" },
      },
    };
    expect(toMongo(model, changed)).toEqual(toMongo(model, rows));
  });
});

describe("rewardlists.data[].reward, a Mixed money leaf in a child table (#3026)", () => {
  const rewards = modelFor(loadContract("rewardlists"));
  const item = (i: string, ...fields: Uint8Array[]) => sub(i, ...fields);
  const bytes = doc(
    ID(),
    str("name", "synthetic-list"),
    arr(
      "data",
      (i) => item(i, int32("rank", 1), double("reward", 0.125), str("currency", "THB")),
      (i) => item(i, int32("rank", 2), double("reward", 0.125), str("currency", "USD")),
      (i) => item(i, double("reward", -0)),
      (i) => item(i, int32("reward", 5)),
      (i) => item(i, double("reward", Number.NaN)),
      (i) => item(i, str("reward", "7")),
      (i) => item(i, sub("reward", int32("a", 1))),
      (i) => item(i, nul("reward")),
      (i) => item(i, int32("rank", 9)),
    ),
  );

  it("keeps every value in reward_ejson and copies a number to the derived reward numeric", () => {
    const rows = toPg(rewards, bytes);
    expect(toMongo(rewards, rows)).toEqual(bytes);
    expect(equivalentV1(bytes, toMongo(rewards, rows)).equal).toBe(true);
    const data = rows.children
      .filter((row) => row.table === "rewardlists__data")
      .sort((a, b) => Number(a.cells.ordinal) - Number(b.cells.ordinal));
    expect(data.map((row) => row.cells.reward)).toEqual([
      "0.125",
      "0.125",
      "0",
      "5",
      "NaN",
      null,
      null,
      null,
      null,
    ]);
    expect(data.map((row) => typeof row.cells.reward_ejson)).toEqual([
      ...new Array<string>(7).fill("string"),
      "object",
      "object",
    ]);
    expect(data[7]!.cells._null_present).toEqual(["reward"]);
  });

  it("registers a money double that is not exact at the scale of the currency beside it, under its own path", () => {
    // 0.125 is not exact at THB's 2 places but is at USD's 6; -0 is exact;
    // NaN has no decimal; a missing currency is read as THB.
    const rows = toPg(rewards, bytes);
    expect(
      rows.anomalies.map((anomaly) => [anomaly.path, anomaly.shortest_decimal]),
    ).toEqual([
      ["data.0.reward", "0.125"],
      ["data.4.reward", null],
    ]);
  });

  it("reads the value from reward_ejson, never from the derived numeric", () => {
    const rows = toPg(rewards, bytes);
    const changed = {
      ...rows,
      children: rows.children.map((row) => ({
        ...row,
        cells: { ...row.cells, reward: row.cells.reward === null ? null : "1" },
      })),
    };
    expect(toMongo(rewards, changed)).toEqual(bytes);
  });
});
