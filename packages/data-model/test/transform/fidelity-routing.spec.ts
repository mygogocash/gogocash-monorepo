import { describe, expect, it } from "vitest";

import { equivalentV1 } from "../../src/equivalence.ts";
import { readEnvelope } from "../../src/transform/codec.ts";
import {
  modelFor,
  rawOnlyModel,
  type TransformModel,
} from "../../src/transform/model.ts";
import { toMongo } from "../../src/transform/to-mongo.ts";
import { toPg } from "../../src/transform/to-pg.ts";
import {
  arr,
  doc,
  element,
  int32,
  objectId,
  str,
  sub,
} from "../fixtures/raw-bson-writer.ts";
import { allTypesContract } from "../property/generators.ts";

const OID = Uint8Array.from({ length: 12 }, (_, i) => (i < 6 ? 0x22 : i));
const ID = () => objectId("_id", OID);
const model = modelFor(allTypesContract());
const raw = rawOnlyModel({ db: "scratch", collection: "tmp" });

// Irregular names, built from bytes: NUL cannot be named at all (it ends a
// BSON name), so it appears in values only.
const INVALID_UTF8 = Uint8Array.from([0x61, 0xc3, 0x28]);
const LONE_CONTINUATION = Uint8Array.from([0x80]);
const NUL_IN_VALUE = Uint8Array.from([0x61, 0x00, 0x62]);

/** The rows, after checking toMongo gives the input back byte for byte. */
function rowsOf(m: TransformModel, bytes: Uint8Array) {
  const rows = toPg(m, bytes);
  const back = toMongo(m, rows);
  expect(equivalentV1(bytes, back).equal).toBe(true);
  expect(back).toEqual(bytes);
  return rows;
}

function expectBson(m: TransformModel, bytes: Uint8Array): void {
  const cells = rowsOf(m, bytes).parent.cells;
  expect(cells._extra_ejson).toBeNull();
  expect(cells._extra_bson).toBeInstanceOf(Uint8Array);
  expect(readEnvelope(cells._extra_bson, "").extras).toBeInstanceOf(Uint8Array);
}

const IRREGULAR: [string, Uint8Array][] = [
  ["a duplicate undeclared name", doc(ID(), str("note", "a"), str("note", "b"))],
  [
    "a duplicate declared name",
    doc(ID(), str("f_string", "a"), str("f_string", "b")),
  ],
  ["an integer-like name", doc(ID(), str("12", "x"))],
  ["a $-prefixed name", doc(ID(), str("$x", "x"))],
  ["a dotted name", doc(ID(), str("a.b", "x"))],
  ["the $numberInt wrapper name", doc(ID(), str("$numberInt", "5"))],
  ["the $oid wrapper name", doc(ID(), str("$oid", "x"))],
  ["__proto__", doc(ID(), sub("__proto__", int32("polluted", 1)))],
  ["an invalid UTF-8 name", doc(ID(), str(INVALID_UTF8, "x"))],
  ["a lone continuation byte name", doc(ID(), str(LONE_CONTINUATION, "x"))],
  ["an invalid UTF-8 value", doc(ID(), str("note", INVALID_UTF8))],
  ["a NUL inside a value", doc(ID(), str("note", NUL_IN_VALUE))],
  [
    "an out-of-order array key",
    doc(ID(), element(0x04, "note", doc(str("1", "a"), str("0", "b")))),
  ],
  [
    "an irregular name inside a declared subdocument",
    doc(ID(), sub("f_mixed", str("$oid", "x"))),
  ],
  [
    "an out-of-order key in a declared array",
    doc(ID(), element(0x04, "f_arr", doc(str("1", "a"), str("0", "b")))),
  ],
];

describe("fidelity routing (R4, R5)", () => {
  for (const [label, bytes] of IRREGULAR) {
    it(`routes ${label} to _extra_bson, byte-exact`, () => {
      expectBson(model, bytes);
      expectBson(raw, bytes);
    });
  }

  it("keeps a declared text value with a NUL or invalid UTF-8 out of its column", () => {
    for (const value of [NUL_IN_VALUE, INVALID_UTF8]) {
      const cells = rowsOf(model, doc(ID(), str("f_string", value))).parent.cells;
      expect(cells.f_string).toBeNull();
      expect(cells._extra_bson).toBeInstanceOf(Uint8Array);
    }
  });

  it("records a key permutation of declared fields in the envelope", () => {
    const bytes = doc(str("f_string", "x"), ID(), int32("f_int", 1));
    const cells = rowsOf(model, bytes).parent.cells;
    expect(cells.f_string).toBe("x");
    expect(cells.f_int).toBe(1);
    const envelope = readEnvelope(cells._extra_bson, "");
    expect(envelope.order).toBeDefined();
    expect(envelope.extras).toBeUndefined();
  });

  it("keeps the layout order with no envelope at all", () => {
    // The layout follows the contract's path order: f_string before f_int.
    const reversed = doc(ID(), int32("f_int", 1), str("f_string", "x"));
    expect(rowsOf(model, reversed).parent.cells._extra_bson).toBeInstanceOf(
      Uint8Array,
    );
    const ordered = doc(ID(), str("f_string", "x"), int32("f_int", 1));
    expect(rowsOf(model, ordered).parent.cells._extra_bson).toBeUndefined();
  });

  it("puts a regular undeclared key in _extra_ejson", () => {
    const cells = rowsOf(model, doc(ID(), str("note", "x"))).parent.cells;
    expect(typeof cells._extra_ejson).toBe("string");
    expect(cells._extra_bson).toBeUndefined();
    const rawCells = rowsOf(raw, doc(ID(), str("note", "x"))).parent.cells;
    expect(typeof rawCells._extra_ejson).toBe("string");
  });

  it("round-trips regular extras interleaved with declared fields", () => {
    const bytes = doc(
      ID(),
      str("note", "x"),
      int32("f_int", 1),
      arr("tags", (i) => str(i, "a")),
    );
    const cells = rowsOf(model, bytes).parent.cells;
    expect(typeof cells._extra_ejson).toBe("string");
    expect(readEnvelope(cells._extra_bson, "").order).toBeDefined();
  });
});
