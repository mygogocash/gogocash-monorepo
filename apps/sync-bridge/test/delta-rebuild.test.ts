// The byte-level delta rebuild (#3020 S4, plan §7.1 "Missing post-image").
//
// Every expected image is serialized from a Map in the exact field order the
// rebuild must produce, so each case is a byte comparison. The update
// descriptions follow the shapes a mongod 8.0.28 stream produced for the same
// operations (updatedFields, removedFields, truncatedArrays and
// disambiguatedPaths, in that order). Every value here is synthetic.

import assert from "node:assert/strict";
import { test } from "node:test";

import { BSON, Decimal128, Double, Int32, Long } from "mongodb";

import {
  documentBytes,
  elementBytes,
  nameBytes,
} from "../../../packages/data-model/src/transform/bson-bytes.ts";
import { RebuildError, rebuildImage } from "../src/apply/delta-rebuild.ts";

type Fields = Array<[string, unknown]>;

const SENTINEL = "sentinel-rebuild-value-41c9";

/** BSON bytes of `fields`, in the order given. */
const bytesOf = (fields: Fields): Uint8Array => new Uint8Array(BSON.serialize(new Map(fields)));
const obj = (fields: Fields): Map<string, unknown> => new Map(fields);

interface DeltaSpec {
  readonly updated?: Fields;
  readonly removed?: readonly unknown[];
  readonly truncated?: ReadonlyArray<readonly [unknown, unknown]>;
  readonly disambiguated?: ReadonlyArray<readonly [string, readonly unknown[]]>;
  readonly extra?: Fields;
}

/** An updateDescription in the server's field order. */
function delta(spec: DeltaSpec): Uint8Array {
  const fields: Fields = [
    ["updatedFields", obj(spec.updated ?? [])],
    ["removedFields", [...(spec.removed ?? [])]],
    [
      "truncatedArrays",
      (spec.truncated ?? []).map(([field, newSize]) =>
        obj([
          ["field", field],
          ["newSize", newSize],
        ]),
      ),
    ],
  ];
  if (spec.disambiguated !== undefined) {
    fields.push(["disambiguatedPaths", obj(spec.disambiguated.map(([path, parts]) => [path, [...parts]]))]);
  }
  fields.push(...(spec.extra ?? []));
  return bytesOf(fields);
}

function assertSame(actual: Uint8Array, expected: Uint8Array, label: string): void {
  assert.ok(Buffer.from(actual).equals(Buffer.from(expected)), `${label}: rebuilt bytes differ`);
}

function assertRebuildError(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof RebuildError, `expected a RebuildError, got ${String(error)}`);
    assert.equal(error.name, "RebuildError");
    assert.equal(error.code, code);
    assert.equal(error.message, code);
    for (const text of [error.message, String(error.stack), JSON.stringify(error)]) {
      assert.ok(!text.includes(SENTINEL), `${code} leaks a value`);
    }
    return;
  }
  assert.fail(`expected RebuildError ${code}, nothing was thrown`);
}

const BASE: Fields = [
  ["_id", "k1"],
  ["a", 1],
  ["b", SENTINEL],
  ["c", true],
];

// ------------------------------------------------------------- byte-exact

test("set an existing field: replaced in place", () => {
  const out = rebuildImage(bytesOf(BASE), [delta({ updated: [["b", "y"]] })]);
  assertSame(
    out,
    bytesOf([
      ["_id", "k1"],
      ["a", 1],
      ["b", "y"],
      ["c", true],
    ]),
    "set",
  );
});

test("add a field: appended to its parent, value bytes copied verbatim", () => {
  // -0 as a double and a Decimal128 keep their exact type and bits.
  const out = rebuildImage(bytesOf(BASE), [
    delta({
      updated: [
        ["d", new Double(-0)],
        ["e", Decimal128.fromString("1.10")],
      ],
    }),
  ]);
  assertSame(out, bytesOf([...BASE, ["d", new Double(-0)], ["e", Decimal128.fromString("1.10")]]), "add");
});

test("unset: the field is removed and the rest keep their order", () => {
  const out = rebuildImage(bytesOf(BASE), [delta({ removed: ["a"] })]);
  assertSame(
    out,
    bytesOf([
      ["_id", "k1"],
      ["b", SENTINEL],
      ["c", true],
    ]),
    "unset",
  );
});

test("nested set in place and nested add", () => {
  const base = bytesOf([
    ["_id", "k1"],
    ["o", obj([["p", 1], ["q", obj([["r", 2]])]])],
    ["z", 0],
  ]);
  const out = rebuildImage(base, [
    delta({
      updated: [
        ["o.q.r", 3],
        ["o.s", 4],
      ],
    }),
  ]);
  assertSame(
    out,
    bytesOf([
      ["_id", "k1"],
      ["o", obj([["p", 1], ["q", obj([["r", 3]])], ["s", 4]])],
      ["z", 0],
    ]),
    "nested",
  );
});

test("set an array element", () => {
  const base = bytesOf([
    ["_id", "k1"],
    ["arr", [1, 2, 3]],
  ]);
  const out = rebuildImage(base, [delta({ updated: [["arr.1", 20]] })]);
  assertSame(
    out,
    bytesOf([
      ["_id", "k1"],
      ["arr", [1, 20, 3]],
    ]),
    "array element",
  );
});

test("append to an array: an index equal to the length appends", () => {
  const base = bytesOf([
    ["_id", "k1"],
    ["arr", [1, 2, 3]],
  ]);
  const out = rebuildImage(base, [
    delta({
      updated: [
        ["arr.3", 4],
        ["arr.4", obj([["k", 5]])],
      ],
    }),
  ]);
  assertSame(
    out,
    bytesOf([
      ["_id", "k1"],
      ["arr", [1, 2, 3, 4, obj([["k", 5]])]],
    ]),
    "append",
  );
});

test("truncate then set: truncatedArrays runs before updatedFields", () => {
  const base = bytesOf([
    ["_id", "k1"],
    ["arr", [0, 1, 2, 3, 4]],
    ["tail", 1],
  ]);
  const out = rebuildImage(base, [delta({ truncated: [["arr", 2]], updated: [["arr.2", "x"]] })]);
  assertSame(
    out,
    bytesOf([
      ["_id", "k1"],
      ["arr", [0, 1, "x"]],
      ["tail", 1],
    ]),
    "truncate then set",
  );
  const only = rebuildImage(base, [delta({ truncated: [["arr", new Long(0)]] })]);
  assertSame(
    only,
    bytesOf([
      ["_id", "k1"],
      ["arr", []],
      ["tail", 1],
    ]),
    "truncate to 0",
  );
});

test("a disambiguated dotted field name, a numeric field under an object and an int index", () => {
  const base = bytesOf([
    ["_id", "k1"],
    ["a.b", 1],
    ["a", obj([["b", 2]])],
    ["o", obj([["0", "z"], ["p", 1]])],
    ["x.y", [obj([["z", 1]]), obj([["z", 5]])]],
  ]);
  const out = rebuildImage(base, [
    delta({
      updated: [
        ["a.b", 10],
        ["o.0", "y"],
        ["x.y.1", obj([["z", 6]])],
      ],
      disambiguated: [
        ["a.b", ["a.b"]],
        ["o.0", ["o", "0"]],
        ["x.y.1", ["x.y", new Int32(1)]],
      ],
    }),
  ]);
  assertSame(
    out,
    bytesOf([
      ["_id", "k1"],
      ["a.b", 10],
      ["a", obj([["b", 2]])],
      ["o", obj([["0", "y"], ["p", 1]])],
      ["x.y", [obj([["z", 1]]), obj([["z", 6]])]],
    ]),
    "disambiguated",
  );
});

test("an element inside an array of documents, and a whole subdocument set in place", () => {
  const base = bytesOf([
    ["_id", "k1"],
    ["arr2", [obj([["k", 1]]), obj([["k", 2]])]],
    ["sub", obj([["old", 1]])],
  ]);
  const out = rebuildImage(base, [
    delta({
      updated: [
        ["arr2.1.k", 3],
        ["sub", obj([["new", SENTINEL]])],
      ],
    }),
  ]);
  assertSame(
    out,
    bytesOf([
      ["_id", "k1"],
      ["arr2", [obj([["k", 1]]), obj([["k", 3]])]],
      ["sub", obj([["new", SENTINEL]])],
    ]),
    "array of documents",
  );
});

test("several deltas apply in stream order; untouched bytes are copied unchanged", () => {
  const base = bytesOf([
    ["_id", "k1"],
    ["n", Long.fromString("9007199254740993")],
    ["m", Decimal128.fromString("-0.00")],
    ["a", 1],
  ]);
  const out = rebuildImage(base, [
    delta({ updated: [["t", 1]] }),
    delta({ removed: ["a"], updated: [["t", 2]] }),
    delta({ updated: [["a", "back"]] }),
  ]);
  assertSame(
    out,
    bytesOf([
      ["_id", "k1"],
      ["n", Long.fromString("9007199254740993")],
      ["m", Decimal128.fromString("-0.00")],
      ["t", 2],
      ["a", "back"],
    ]),
    "stream order",
  );
});

test("no deltas: the base bytes come back unchanged, in a new array", () => {
  const base = bytesOf(BASE);
  const out = rebuildImage(base, []);
  assertSame(out, base, "no deltas");
});

// ----------------------------------------------------------------- halts

test("image-rebuild-malformed: bytes, types, unknown fields and paths the rebuild cannot read", () => {
  const base = bytesOf([...BASE, ["arr", [1, 2]], ["o", obj([["p", 1]])]]);
  const cases: Uint8Array[] = [
    new Uint8Array([5, 0, 0, 0, 1]),
    bytesOf([["updatedFields", SENTINEL]]),
    delta({ removed: [7] }),
    bytesOf([["truncatedArrays", [obj([["field", "arr"]])]]]),
    delta({ truncated: [["arr", 1.5]] }),
    delta({ extra: [["futureField", obj([])]] }),
    delta({ updated: [["a..b", 1]] }),
    delta({ updated: [["", 1]] }),
    delta({ updated: [["o.p", 1]], disambiguated: [["o.p", ["o", "q"]]] }),
    delta({ updated: [["o.p", 1]], disambiguated: [["o.p", ["o", new Double(0.5)]]] }),
    delta({ updated: [["o.p", 1]], disambiguated: [["o.p", []]] }),
    // updatedFields twice (a Map cannot hold a name twice, so built by hand).
    documentBytes([
      elementBytes(0x03, nameBytes("updatedFields"), bytesOf([])),
      elementBytes(0x03, nameBytes("updatedFields"), bytesOf([])),
    ]),
  ];
  for (const bytes of cases) {
    assertRebuildError(() => rebuildImage(base, [bytes]), "image-rebuild-malformed");
  }
  // A base that is not one document.
  assertRebuildError(() => rebuildImage(new Uint8Array([9, 0, 0, 0]), [delta({})]), "image-rebuild-malformed");
});

test("image-rebuild-path-missing: a removed field, an intermediate or a truncation target that is not there", () => {
  const base = bytesOf([...BASE, ["o", obj([["p", 1]])], ["arr", [1]]]);
  for (const bytes of [
    delta({ removed: ["zz"] }),
    delta({ removed: ["o.zz"] }),
    delta({ updated: [["nope.x", 1]] }),
    delta({ updated: [["arr.4.k", 1]] }),
    delta({ truncated: [["nope", 0]] }),
  ]) {
    assertRebuildError(() => rebuildImage(base, [bytes]), "image-rebuild-path-missing");
  }
});

test("image-rebuild-path-conflict: a non-container on the path, or a component the container cannot take", () => {
  const base = bytesOf([...BASE, ["o", obj([["p", 1]])], ["arr", [1, 2, 3]]]);
  for (const bytes of [
    // `a` holds an int, not a document.
    delta({ updated: [["a.x", 1]] }),
    // A numeric split component under an object: the server would have
    // disambiguated a real field named "0".
    delta({ updated: [["o.0", 1]] }),
    // Under an array a component must be a canonical non-negative integer.
    delta({ updated: [["arr.x", 1]] }),
    delta({ updated: [["arr.01", 1]] }),
    delta({ updated: [["arr.-1", 1]] }),
    // A disambiguated int under an object, and a field name under an array.
    delta({ updated: [["o.0", 1]], disambiguated: [["o.0", ["o", new Int32(0)]]] }),
    delta({ updated: [["arr.1", 1]], disambiguated: [["arr.1", ["arr", "1"]]] }),
    // removedFields never names an array element ($unset writes null there).
    delta({ removed: ["arr.1"] }),
  ]) {
    assertRebuildError(() => rebuildImage(base, [bytes]), "image-rebuild-path-conflict");
  }
});

test("image-rebuild-array-gap: an index past the array's length", () => {
  // A padded $set ("arr.5" on 3 elements) is reported without its nulls.
  const base = bytesOf([...BASE, ["arr", [1, 2, 3]]]);
  assertRebuildError(() => rebuildImage(base, [delta({ updated: [["arr.5", 9]] })]), "image-rebuild-array-gap");
});

test("image-rebuild-truncate: a size past the length, a negative size or a target that is not an array", () => {
  const base = bytesOf([...BASE, ["arr", [1, 2, 3]]]);
  for (const bytes of [
    delta({ truncated: [["arr", 4]] }),
    delta({ truncated: [["arr", -1]] }),
    delta({ truncated: [["b", 0]] }),
  ]) {
    assertRebuildError(() => rebuildImage(base, [bytes]), "image-rebuild-truncate");
  }
});

test("image-rebuild-duplicate-field: the base holds the path's name twice", () => {
  const element = (name: string, value: number) => {
    const serialized = BSON.serialize({ v: new Int32(value) });
    return elementBytes(0x10, nameBytes(name), new Uint8Array(serialized.subarray(7, 11)));
  };
  const twice = documentBytes([element("_id", 1), element("b", 2), element("b", 3)]);
  assertRebuildError(() => rebuildImage(twice, [delta({ updated: [["b", 4]] })]), "image-rebuild-duplicate-field");
  assertRebuildError(() => rebuildImage(twice, [delta({ removed: ["b"] })]), "image-rebuild-duplicate-field");
  // The same one level down: "o" is a document holding b twice.
  const inner = documentBytes([element("b", 1), element("b", 2)]);
  const outer = documentBytes([element("_id", 1), elementBytes(0x03, nameBytes("o"), inner)]);
  assertRebuildError(() => rebuildImage(outer, [delta({ updated: [["o.b.c", 4]] })]), "image-rebuild-duplicate-field");
});
