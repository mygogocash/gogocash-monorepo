// Plan §5 / #3025 property cases on synthetic fixtures only.
//
// The all-contracts sweep and the codec unit specs already keep the v1 law.
// This file names each remaining plan bullet as its own property so a
// regression in one class cannot hide inside a mixed generator run:
//   duplicate and ordered keys;
//   Int32 vs Double, −0 and NaN in Mixed;
//   two explicit nulls rejected, two missing accepted;
//   several updates in one transaction (insert→update, insert→delete);
//   PG-native → Mongo → PG with µs timestamps and new ObjectIds;
//   mycashback cross-type pairs;
//   TTL derivation for Date, string, array and missing.
//
// No archive, no live DB. Payloads stay low-entropy.

import { describe, expect, it } from "vitest";

import { BSON_TYPE } from "../../src/bson-walk.ts";
import { equivalentV1 } from "../../src/equivalence.ts";
import { hexAt } from "../../src/transform/bson-bytes.ts";
import {
  foldTransaction,
  type ChangeEvent,
  type ChangeOp,
  type FoldResult,
} from "../../src/transform/fold.ts";
import { newObjectId } from "../../src/transform/ids.ts";
import { modelFor, TTL_COLUMN } from "../../src/transform/model.ts";
import type { PgRows } from "../../src/transform/rows.ts";
import { dateCell, truncateToMillis } from "../../src/transform/time.ts";
import { toMongo } from "../../src/transform/to-mongo.ts";
import { toPg } from "../../src/transform/to-pg.ts";
import {
  arr,
  date,
  doc,
  double,
  doubleBits,
  int32,
  nul,
  objectId,
  str,
  sub,
} from "../fixtures/raw-bson-writer.ts";
import {
  allTypesContract,
  generateNativeRows,
  loadContract,
} from "./generators.ts";
import { forEachCase, propertyCases, propertySeed, type Rng } from "./prng.ts";

const ALL_TYPES = modelFor(allTypesContract());
const USERS = modelFor(loadContract("users"));
const CASES = propertyCases();
const SEED = propertySeed();
const TIMEOUT = Math.max(20_000, CASES * 8);
const NEG_ZERO_BITS = 0x8000000000000000n;
const OID = (n: number) =>
  Uint8Array.from({ length: 12 }, (_, i) => (i === 11 ? n : 0xaa));
const OID_HEX = (n: number) =>
  `${"aa".repeat(11)}${n.toString(16).padStart(2, "0")}`;
const ID = (n: number) => objectId("_id", OID(n));

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

function roundTrip(model: typeof ALL_TYPES, raw: Uint8Array): PgRows {
  const rows = toPg(model, raw);
  const back = toMongo(model, rows);
  const result = equivalentV1(raw, back);
  if (!result.equal) {
    const diffs = result.diffs.map((diff) => `${diff.path} ${diff.kind}`);
    throw new Error(`not v1-equal: ${diffs.join("; ")}`);
  }
  if (!sameBytes(raw, back)) throw new Error("bytes differ");
  return rows;
}

describe("plan §5: duplicate and ordered keys", () => {
  it(
    `keeps permutations and duplicate names byte-exact (${CASES} cases, seed ${SEED})`,
    () => {
      forEachCase("ordered-keys", CASES, SEED, (rng, index) => {
        const n = rng.int(1, 200);
        const perm = rng.pick([
          [int32("f_int", n), str("f_string", "ab"), double("f_double", 5)],
          [str("f_string", "ab"), double("f_double", 5), int32("f_int", n)],
          [double("f_double", 5), int32("f_int", n), str("f_string", "ab")],
        ]);
        roundTrip(ALL_TYPES, doc(ID(index & 0xff), ...perm));
        const dup = roundTrip(
          ALL_TYPES,
          doc(ID((index + 1) & 0xff), str("f_string", "ab"), str("f_string", "cd")),
        );
        expect(dup.parent.cells._extra_bson).toBeInstanceOf(Uint8Array);
        roundTrip(
          ALL_TYPES,
          doc(ID((index + 2) & 0xff), int32("12", 1), str("$oid", "x"), str("a.b", "y")),
        );
      });
    },
    TIMEOUT,
  );
});

describe("plan §5: Int32 vs Double, −0 and NaN in Mixed", () => {
  it("keeps Int32 5 apart from Double 5.0, and Mixed −0 / NaN bit-exact", () => {
    const intFive = roundTrip(ALL_TYPES, doc(ID(1), int32("f_mixed", 5)));
    const doubleFive = roundTrip(ALL_TYPES, doc(ID(2), double("f_mixed", 5)));
    expect(intFive.parent.cells.f_mixed_ejson).not.toEqual(
      doubleFive.parent.cells.f_mixed_ejson,
    );
    const neg = roundTrip(ALL_TYPES, doc(ID(3), doubleBits("f_mixed", NEG_ZERO_BITS)));
    expect(neg.parent.cells.f_mixed_ejson).toEqual('{"$numberDouble":"-0.0"}');
    const nan = roundTrip(
      ALL_TYPES,
      doc(ID(4), doubleBits("f_mixed", 0x7ff8000000000000n)),
    );
    expect(nan.parent.cells.f_mixed_ejson).toBe('{"$numberDouble":"NaN"}');
    roundTrip(ALL_TYPES, doc(ID(5), int32("f_num", 5)));
    roundTrip(ALL_TYPES, doc(ID(6), double("f_num", 5)));
    const taggedNeg = roundTrip(
      ALL_TYPES,
      doc(ID(7), doubleBits("f_num", NEG_ZERO_BITS)),
    );
    expect(taggedNeg.parent.cells.f_num).toBe("0");
    expect(taggedNeg.parent.cells.f_num_neg_zero).toBe(true);
  });
});

describe("plan §5: two explicit nulls rejected, two missing accepted", () => {
  it("round-trips two missing declared fields, and refuses a duplicated _null_present name", () => {
    const missing = roundTrip(ALL_TYPES, doc(ID(8)));
    expect(missing.parent.cells.f_string).toBeNull();
    expect(missing.parent.cells.f_int).toBeNull();
    expect(missing.parent.cells._null_present).toEqual([]);
    const oneNull = roundTrip(ALL_TYPES, doc(ID(9), nul("f_string"), nul("f_int")));
    expect(oneNull.parent.cells._null_present).toEqual(["f_string", "f_int"]);
    const twice: PgRows = {
      ...oneNull,
      parent: {
        table: oneNull.parent.table,
        cells: { ...oneNull.parent.cells, _null_present: ["f_string", "f_string"] },
      },
    };
    expect(() => toMongo(ALL_TYPES, twice)).toThrow(
      expect.objectContaining({ code: "null-present", path: "_null_present" }),
    );
  });
});

describe("plan §5: transaction fold", () => {
  const NS = ["gogocash.users", "gogocash.offers"] as const;
  const OPS: readonly ChangeOp[] = ["insert", "update", "replace", "delete"];

  function keyOf(n: number): Uint8Array {
    return doc(objectId("_id", OID(n)));
  }

  function imageOf(n: number, counter: number): Uint8Array {
    return doc(objectId("_id", OID(n)), int32("n", counter));
  }

  function hexKeyOf(n: number): Uint8Array {
    return doc(str("_id", OID_HEX(n)));
  }

  function eventOf(rng: Rng, counter: number): ChangeEvent {
    const op = rng.pick(OPS);
    const ns = rng.pick(NS);
    const n = rng.int(0, 4);
    const documentKey = rng.chance(0.15) ? hexKeyOf(n) : keyOf(n);
    if (op === "delete") {
      return { op, ns, documentKey, postImage: null };
    }
    const postImage = rng.chance(0.1) ? null : imageOf(n, counter);
    return { op, ns, documentKey, postImage };
  }

  function resultOf(event: ChangeEvent): FoldResult {
    const { ns, documentKey, postImage, op } = event;
    switch (op) {
      case "delete":
        return { kind: "delete", ns, documentKey };
      case "insert":
      case "update":
      case "replace":
        return postImage === null
          ? { kind: "image-missing", ns, documentKey }
          : { kind: "upsert", ns, documentKey, postImage };
      default: {
        const _never: never = op;
        throw new TypeError(`unknown op ${_never}`);
      }
    }
  }

  /** Last event per (ns, key bytes), first-seen order — reverse scan, not a Map overwrite. */
  function expectedFold(events: readonly ChangeEvent[]): FoldResult[] {
    const order: { ns: string; hex: string }[] = [];
    const seen = new Set<string>();
    for (const event of events) {
      const hex = hexAt(event.documentKey, 0, event.documentKey.length);
      const id = `${event.ns}\0${hex}`;
      if (seen.has(id)) continue;
      seen.add(id);
      order.push({ ns: event.ns, hex });
    }
    return order.map(({ ns, hex }) => {
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const event = events[i]!;
        if (event.ns !== ns) continue;
        if (hexAt(event.documentKey, 0, event.documentKey.length) !== hex) continue;
        return resultOf(event);
      }
      throw new Error("fold oracle lost a first-seen key");
    });
  }

  it(
    `last post-image or delete wins (${CASES} cases, seed ${SEED})`,
    () => {
      forEachCase("fold", CASES, SEED, (rng, index) => {
        const three = keyOf(1);
        const images = [1, 2, 3].map((n) => imageOf(1, n + index));
        const updates: ChangeEvent[] = images.map((postImage) => ({
          op: "update",
          ns: NS[0],
          documentKey: three,
          postImage,
        }));
        expect(foldTransaction(updates)).toEqual([
          { kind: "upsert", ns: NS[0], documentKey: three, postImage: images[2]! },
        ]);

        const insertThenUpdate: ChangeEvent[] = [
          { op: "insert", ns: NS[0], documentKey: three, postImage: images[0]! },
          { op: "update", ns: NS[0], documentKey: three, postImage: images[1]! },
        ];
        expect(foldTransaction(insertThenUpdate)).toEqual([
          { kind: "upsert", ns: NS[0], documentKey: three, postImage: images[1]! },
        ]);

        const insertThenDelete: ChangeEvent[] = [
          { op: "insert", ns: NS[0], documentKey: three, postImage: images[0]! },
          { op: "delete", ns: NS[0], documentKey: three, postImage: null },
        ];
        expect(foldTransaction(insertThenDelete)).toEqual([
          { kind: "delete", ns: NS[0], documentKey: three },
        ]);

        const events = Array.from({ length: rng.int(1, 12) }, (_, i) =>
          eventOf(rng, i + 1),
        );
        expect(foldTransaction(events)).toEqual(expectedFold(events));
      });
    },
    TIMEOUT,
  );
});

describe("plan §5: PG-native µs timestamps and new ObjectIds", () => {
  it(
    `truncates µs then round-trips; new ObjectIds keep a time prefix (${CASES} cases, seed ${SEED})`,
    () => {
      forEachCase("pg-native-plan", CASES, SEED, (rng) => {
        const rows = generateNativeRows(rng, ALL_TYPES);
        const back = toPg(ALL_TYPES, toMongo(ALL_TYPES, rows));
        expect(back.parent).toEqual(rows.parent);
        expect(back.children).toEqual(rows.children);
        const id = String(rows.parent.cells.id);
        expect(id).toMatch(/^[0-9a-f]{24}$/);
        const oid = newObjectId(1_767_225_600_000);
        expect(oid.getTimestamp().getTime()).toBe(1_767_225_600_000);
        if (typeof rows.parent.cells.f_date !== "bigint") return;
        const micros = 1_700_000_000_123_456n;
        const cells = { ...rows.parent.cells, f_date: micros };
        expect(() =>
          toMongo(ALL_TYPES, { ...rows, parent: { table: ALL_TYPES.table, cells } }),
        ).toThrow(expect.objectContaining({ code: "sub-millisecond" }));
        const truncated = { ...cells, f_date: truncateToMillis(micros) };
        const again = toPg(
          ALL_TYPES,
          toMongo(ALL_TYPES, {
            ...rows,
            parent: { table: ALL_TYPES.table, cells: truncated },
          }),
        );
        expect(again.parent.cells.f_date).toBe(1_700_000_000_123_000n);
      });
    },
    TIMEOUT,
  );
});

describe("plan §5: mycashback cross-type pairs", () => {
  it(
    `ObjectId plus its hex is one owner row and a class-(b) count (${CASES} cases, seed ${SEED})`,
    () => {
      forEachCase("mycashback-pairs", CASES, SEED, (rng, index) => {
        const n = rng.int(1, 200);
        const hex = OID_HEX(n);
        const order = rng.pick([
          [(i: string) => objectId(i, OID(n)), (i: string) => str(i, hex)],
          [(i: string) => str(i, hex), (i: string) => objectId(i, OID(n))],
          [
            (i: string) => objectId(i, OID(n)),
            (i: string) => str(i, hex.toUpperCase()),
          ],
        ]);
        const raw = doc(ID(index & 0xff), arr("mycashback_linked_ids", ...order));
        const rows = roundTrip(USERS, raw);
        expect(rows.linkOwners).toEqual([
          { mycashback_id: hex, user_id: OID_HEX(index & 0xff) },
        ]);
        expect(rows.linkCounts).toEqual({
          items: 2,
          sameType: 0,
          crossType: 1,
          invalid: 0,
          nulls: 0,
          unverified: 0,
        });
      });
    },
    TIMEOUT,
  );
});

describe("plan §5: TTL derivation", () => {
  it(
    `Date + offset, string and missing NULL, array earliest Date (${CASES} cases, seed ${SEED})`,
    () => {
      const ttl = ALL_TYPES.ttl;
      if (ttl?.kind !== "field") throw new Error("all-types must carry one TTL field");
      const offsetMs = ttl.offsetMicros / 1000n;
      forEachCase("ttl", CASES, SEED, (rng) => {
        const d1 = BigInt(rng.int(1_600_000_000, 1_900_000_000)) * 1000n;
        const d2 = d1 + BigInt(rng.int(1, 86_400)) * 1000n;
        const dated = roundTrip(ALL_TYPES, doc(ID(1), date("expires", d1)));
        expect(dated.parent.cells[TTL_COLUMN]).toBe(dateCell(d1 + offsetMs));
        const text = roundTrip(ALL_TYPES, doc(ID(2), str("expires", "2026-01-01")));
        expect(text.parent.cells[TTL_COLUMN]).toBeNull();
        const missing = roundTrip(ALL_TYPES, doc(ID(3)));
        expect(missing.parent.cells[TTL_COLUMN]).toBeNull();
        const listed = roundTrip(
          ALL_TYPES,
          doc(
            ID(4),
            arr(
              "expires",
              (i) => date(i, d2),
              (i) => date(i, d1),
              (i) => str(i, "x"),
            ),
          ),
        );
        expect(listed.parent.cells[TTL_COLUMN]).toBe(dateCell(d1 + offsetMs));
        const nested = roundTrip(
          ALL_TYPES,
          doc(
            ID(5),
            arr(
              "expires",
              (i) => arr(i, (j) => date(j, d1 - 1000n)),
              (i) => sub(i, date("d", d1 - 2000n)),
              (i) => date(i, d2),
            ),
          ),
        );
        expect(nested.parent.cells[TTL_COLUMN]).toBe(dateCell(d2 + offsetMs));
      });
    },
    TIMEOUT,
  );
});

describe("plan §5: Mixed −0 / NaN and typed splits stay BSON types", () => {
  it("never promotes Mixed Int32 5 and Double 5.0 to the same cell text", () => {
    const a = toPg(ALL_TYPES, doc(ID(1), int32("f_mixed", 5))).parent.cells.f_mixed_ejson;
    const b = toPg(ALL_TYPES, doc(ID(2), double("f_mixed", 5))).parent.cells.f_mixed_ejson;
    expect(a).toBe('{"$numberInt":"5"}');
    expect(b).toBe('{"$numberDouble":"5.0"}');
    expect(BSON_TYPE.int).not.toBe(BSON_TYPE.double);
  });
});
