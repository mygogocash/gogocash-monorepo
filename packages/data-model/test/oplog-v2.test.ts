// The exact $v:2 oplog diff applier (#3017 K13). Hand-built pre-images and
// diffs are applied and byte-compared with the post-image mongod's own
// applier writes (src/mongo/db/update/document_diff_applier.cpp, r8.0.28,
// with the existence checks oplog application turns on), and every refusal
// is checked by its code. Where mongod's applier tolerates a diff that does
// not fit its pre-image (it skips, pads with null or appends, so that a
// re-applied entry converges later), this applier refuses instead: with the
// exact pre-image such a diff never occurs, so it means the pre-image is not
// the one the primary updated. test/rs0/oplog-v2.rs0.test.ts runs the same
// applier against real oplog entries from a throwaway mongod 8.0.28.

import { describe, expect, it } from "vitest";

import {
  applyV2Delta,
  idFirst,
  V2DeltaError,
  type V2DeltaErrorCode,
} from "../src/oplog/v2-delta.ts";
import {
  arr,
  binary,
  bool,
  doc,
  double,
  element,
  int32,
  int64,
  nul,
  str,
  sub,
} from "./fixtures/raw-bson-writer.ts";

const OBJECT = 0x03;
const ARRAY = 0x04;
const BINARY_SUBTYPE_GENERIC = 0x00;

const id = int32("_id", 1);

/** The `o` of a $v:2 update entry: {$v: 2, diff: {sections}}. */
const delta = (...sections: Uint8Array[]): Uint8Array =>
  doc(int32("$v", 2), element(OBJECT, "diff", doc(...sections)));

/** An array diff section: {a: true, entries}. */
const arrayDiff = (name: string, ...entries: Uint8Array[]): Uint8Array =>
  sub(name, bool("a", 1), ...entries);

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

function expectPost(pre: Uint8Array, o: Uint8Array, post: Uint8Array): void {
  const preBefore = hex(pre);
  const oBefore = hex(o);
  expect(hex(applyV2Delta(pre, o))).toBe(hex(post));
  // The applier reads its inputs and never writes them.
  expect(hex(pre)).toBe(preBefore);
  expect(hex(o)).toBe(oBefore);
}

function refusalOf(pre: Uint8Array, o: Uint8Array): V2DeltaError {
  try {
    applyV2Delta(pre, o);
  } catch (error) {
    expect(error).toBeInstanceOf(V2DeltaError);
    return error as V2DeltaError;
  }
  throw new Error("expected the applier to refuse");
}

function expectRefused(
  pre: Uint8Array,
  o: Uint8Array,
  code: V2DeltaErrorCode,
): void {
  const error = refusalOf(pre, o);
  expect(error.code).toBe(code);
  // Value-free: the message is the code alone.
  expect(error.message).toBe(code);
}

describe("document sections", () => {
  it("u replaces a present field in place", () => {
    expectPost(
      doc(id, int32("a", 1), str("b", "x"), int32("c", 2)),
      delta(sub("u", str("b", "y"))),
      doc(id, int32("a", 1), str("b", "y"), int32("c", 2)),
    );
  });

  it("u can change a field's type, the whole value replaced", () => {
    expectPost(
      doc(id, sub("a", int32("x", 1)), int32("b", 2)),
      delta(sub("u", int64("a", 5n))),
      doc(id, int64("a", 5n), int32("b", 2)),
    );
  });

  it("d removes a field", () => {
    expectPost(
      doc(id, int32("a", 1), int32("b", 2), int32("c", 3)),
      delta(sub("d", bool("b", 0))),
      doc(id, int32("a", 1), int32("c", 3)),
    );
  });

  it("i appends new fields at the end, in insert order", () => {
    expectPost(
      doc(id, int32("a", 1)),
      delta(sub("i", int32("x", 1), str("w", "2"))),
      doc(id, int32("a", 1), int32("x", 1), str("w", "2")),
    );
  });

  it("i of a present field moves it to the end, as a reordering pipeline diff does", () => {
    expectPost(
      doc(id, int32("a", 1), int32("b", 2), int32("c", 3)),
      delta(sub("i", int32("a", 1))),
      doc(id, int32("b", 2), int32("c", 3), int32("a", 1)),
    );
    expectPost(
      doc(id, int32("a", 1), int32("b", 2), int32("c", 3)),
      delta(sub("d", bool("c", 0)), sub("i", int32("a", 1))),
      doc(id, int32("b", 2), int32("a", 1)),
    );
  });

  it("an empty section changes nothing, as mongod reads it", () => {
    expectPost(
      doc(id, int32("a", 1)),
      delta(sub("u"), sub("i", int32("y", 6))),
      doc(id, int32("a", 1), int32("y", 6)),
    );
  });

  it("s<field> applies a nested document diff in place, at any depth", () => {
    expectPost(
      doc(id, sub("a", int32("x", 1), sub("y", int32("z", 2))), int32("b", 1)),
      delta(
        sub("sa", sub("u", int32("x", 9)), sub("sy", sub("i", int32("w", 3)))),
      ),
      doc(
        id,
        sub("a", int32("x", 9), sub("y", int32("z", 2), int32("w", 3))),
        int32("b", 1),
      ),
    );
  });

  it("applies d, u, i and s sections together", () => {
    expectPost(
      doc(
        id,
        int32("gone", 1),
        str("kept", "k"),
        int32("n", 1),
        sub("o", int32("p", 1)),
      ),
      delta(
        sub("d", bool("gone", 0)),
        sub("u", int32("n", 2)),
        sub("i", str("fresh", "f")),
        sub("so", sub("d", bool("p", 0)), sub("i", int32("q", 2))),
      ),
      doc(
        id,
        str("kept", "k"),
        int32("n", 2),
        sub("o", int32("q", 2)),
        str("fresh", "f"),
      ),
    );
  });

  it("copies untouched fields byte for byte, whatever their type", () => {
    const untouched = [
      double("d", -0),
      int64("l", 9007199254740993n),
      binary("b", BINARY_SUBTYPE_GENERIC, [1, 2, 3]),
      nul("z"),
    ];
    expectPost(
      doc(id, ...untouched, int32("n", 1)),
      delta(sub("u", int32("n", 2))),
      doc(id, ...untouched, int32("n", 2)),
    );
  });

  it("treats names as opaque bytes: 's' alone is the sub-diff of the empty name", () => {
    expectPost(
      doc(id, sub("", int32("x", 1))),
      delta(sub("s", sub("u", int32("x", 2)))),
      doc(id, sub("", int32("x", 2))),
    );
  });

  it("copies a pre-image's repeated name when the diff does not touch it", () => {
    expectPost(
      doc(id, int32("a", 1), int32("a", 2), int32("b", 1)),
      delta(sub("u", int32("b", 2))),
      doc(id, int32("a", 1), int32("a", 2), int32("b", 2)),
    );
  });
});

describe("the stored form", () => {
  it("moves _id back to the front after a diff that reorders it, as UpdateStage does", () => {
    // A reordering pipeline update logs the order it computed, before
    // update::ensureIdFieldIsFirst moves _id back.
    expectPost(
      doc(id, int32("a", 1), int32("b", 2)),
      delta(sub("i", int32("a", 1), int32("_id", 1))),
      doc(id, int32("b", 2), int32("a", 1)),
    );
  });

  it("keeps the pre-image's _id in front when the diff deletes it, as ObjectReplaceExecutor does", () => {
    expectPost(
      doc(id, int32("a", 1)),
      delta(sub("d", bool("_id", 0)), sub("u", int32("a", 2))),
      doc(id, int32("a", 2)),
    );
  });

  it("idFirst moves the first top-level _id to the front and keeps the rest in order", () => {
    expect(hex(idFirst(doc(int32("a", 1), id, int32("b", 2)))!)).toBe(
      hex(doc(id, int32("a", 1), int32("b", 2))),
    );
    expect(
      hex(idFirst(doc(int32("a", 1), int32("_id", 1), int32("_id", 2)))!),
    ).toBe(hex(doc(int32("_id", 1), int32("a", 1), int32("_id", 2))));
    const first = doc(id, int32("a", 1));
    expect(idFirst(first)).toBe(first);
    expect(idFirst(doc(int32("a", 1), sub("o", id)))).toBeNull();
  });
});

describe("array diffs", () => {
  const ints = (...values: number[]) =>
    values.map((value) => (name: string) => int32(name, value));

  it("u<idx> sets an element and keeps the rest", () => {
    expectPost(
      doc(id, arr("t", ...ints(1, 2, 3))),
      delta(arrayDiff("st", str("u1", "x"))),
      doc(
        id,
        arr(
          "t",
          (k) => int32(k, 1),
          (k) => str(k, "x"),
          (k) => int32(k, 3),
        ),
      ),
    );
  });

  it("u<idx> past the end pads the gap with null", () => {
    expectPost(
      doc(id, arr("t", ...ints(1))),
      delta(arrayDiff("st", int32("u3", 7))),
      doc(
        id,
        arr(
          "t",
          (k) => int32(k, 1),
          nul,
          nul,
          (k) => int32(k, 7),
        ),
      ),
    );
  });

  it("l truncates the array, with or without updates below it", () => {
    expectPost(
      doc(id, arr("t", ...ints(1, 2, 3, 4))),
      delta(arrayDiff("st", int32("l", 2))),
      doc(id, arr("t", ...ints(1, 2))),
    );
    expectPost(
      doc(id, arr("t", ...ints(1, 2, 3, 4, 5))),
      delta(arrayDiff("st", int32("l", 3), int32("u2", 9))),
      doc(id, arr("t", ...ints(1, 2, 9))),
    );
    expectPost(
      doc(id, arr("t", ...ints(1, 2))),
      delta(arrayDiff("st", int32("l", 0))),
      doc(id, arr("t")),
    );
  });

  it("l past the end pads with null", () => {
    expectPost(
      doc(id, arr("t", ...ints(1))),
      delta(arrayDiff("st", int32("l", 3))),
      doc(
        id,
        arr("t", (k) => int32(k, 1), nul, nul),
      ),
    );
  });

  it("s<idx> applies a nested document or array diff to one element", () => {
    expectPost(
      doc(
        id,
        arr(
          "list",
          (k) => sub(k, int32("k", 1)),
          (k) => sub(k, int32("k", 2), str("v", "a")),
        ),
      ),
      delta(arrayDiff("slist", sub("s1", sub("u", str("v", "b"))))),
      doc(
        id,
        arr(
          "list",
          (k) => sub(k, int32("k", 1)),
          (k) => sub(k, int32("k", 2), str("v", "b")),
        ),
      ),
    );
    expectPost(
      doc(
        id,
        arr(
          "m",
          (k) => arr(k, ...ints(1, 2)),
          (k) => arr(k, ...ints(3)),
        ),
      ),
      delta(arrayDiff("sm", arrayDiff("s0", int32("u2", 5)))),
      doc(
        id,
        arr(
          "m",
          (k) => arr(k, ...ints(1, 2, 5)),
          (k) => arr(k, ...ints(3)),
        ),
      ),
    );
  });

  it("writes every element of a diffed array under its canonical index name, as BSONArrayBuilder does", () => {
    const loose = element(
      ARRAY,
      "t",
      doc(int32("0", 1), int32("5", 2), int32("x", 3)),
    );
    expectPost(
      doc(id, loose),
      delta(arrayDiff("st", int32("u0", 0))),
      doc(id, arr("t", ...ints(0, 2, 3))),
    );
  });
});

describe("refusals", () => {
  const pre = doc(
    id,
    int32("a", 1),
    sub("o", int32("x", 1)),
    arr(
      "t",
      (k) => int32(k, 1),
      (k) => int32(k, 2),
    ),
    str("secret", "PAYLOAD"),
  );

  it("refuses an o that is not exactly {$v: 2, diff: {...}}", () => {
    const diff = element(OBJECT, "diff", doc(sub("u", int32("a", 2))));
    for (const o of [
      doc(int32("$v", 1), diff),
      doc(double("$v", 2), diff),
      doc(int64("$v", 2n), diff),
      doc(diff, int32("$v", 2)),
      doc(int32("$v", 2), diff, int32("x", 1)),
      doc(int32("$v", 2)),
      doc(int32("$v", 2), element(ARRAY, "diff", doc(int32("0", 1)))),
      doc(sub("$set", int32("a", 2))),
      doc(),
    ]) {
      expectRefused(pre, o, "not-delta");
    }
  });

  it("refuses an empty diff or sub-diff", () => {
    expectRefused(pre, delta(), "empty-diff");
    expectRefused(pre, delta(sub("so")), "empty-diff");
  });

  it("refuses any unknown section, a section out of order or repeated, and d/u/i after a sub-diff", () => {
    for (const o of [
      delta(sub("x", int32("a", 2))),
      delta(sub("dx", bool("a", 0))),
      delta(sub("uu", int32("a", 2))),
      delta(bool("a", 1)),
      delta(int32("l", 1)),
      delta(sub("u", int32("a", 2)), sub("d", bool("secret", 0))),
      delta(sub("u", int32("a", 2)), sub("u", int32("secret", 2))),
      delta(sub("so", sub("u", int32("x", 2))), sub("u", int32("a", 2))),
      delta(sub("so", sub("x", int32("x", 2)))),
    ]) {
      expectRefused(pre, o, "unknown-section");
    }
  });

  it("refuses a binary section: the applier does not replay BSONColumn diffs", () => {
    expectRefused(
      pre,
      delta(
        sub(
          "b",
          sub(
            "secret",
            int32("o", 0),
            binary("d", BINARY_SUBTYPE_GENERIC, [1]),
          ),
        ),
      ),
      "binary-section",
    );
  });

  it("refuses a section that is not an object, a delete that is not false, a sub-diff that is not an object", () => {
    for (const o of [
      delta(int32("u", 5)),
      delta(sub("d", bool("a", 1))),
      delta(sub("d", int32("a", 0))),
      delta(int32("so", 5)),
    ]) {
      expectRefused(pre, o, "bad-section");
    }
  });

  it("refuses a field named twice across one diff's sections", () => {
    for (const o of [
      delta(sub("d", bool("a", 0)), sub("u", int32("a", 2))),
      delta(sub("u", int32("a", 2), int32("a", 3))),
      delta(sub("u", int32("o", 2)), sub("so", sub("u", int32("x", 2)))),
      delta(sub("u", int32("a", 2)), sub("i", int32("a", 2))),
    ]) {
      expectRefused(pre, o, "duplicate-field");
    }
  });

  it("refuses a malformed array diff", () => {
    for (const entries of [
      [],
      [double("l", 1)],
      [int64("l", 1n)],
      [int32("l", -1)],
      [int32("u01", 1)],
      [int32("ux", 1)],
      [int32("u", 1)],
      [int32("u-1", 1)],
      // Past the Int32 range 'l' is limited to.
      [int32("u2147483648", 1)],
      [int32("u1", 1), int32("u0", 2)],
      [int32("u1", 1), int32("u1", 2)],
      [int32("l", 2), int32("u2", 1)],
      [int32("u0", 1), int32("l", 1)],
      [int32("s0", 5)],
      [int32("x0", 1)],
    ] as Uint8Array[][]) {
      expectRefused(pre, delta(arrayDiff("st", ...entries)), "bad-array-diff");
    }
    // The header must be the Boolean true.
    expectRefused(pre, delta(sub("st", bool("a", 0))), "bad-array-diff");
    expectRefused(pre, delta(sub("st", int32("a", 1))), "bad-array-diff");
  });

  it("refuses a delete, update or sub-diff of a field the pre-image lacks", () => {
    // mongod skips the first and the last and appends the update: each
    // happens only when the diff is re-applied to a later state.
    expectRefused(pre, delta(sub("d", bool("missing", 0))), "missing-field");
    expectRefused(pre, delta(sub("u", int32("missing", 1))), "missing-field");
    expectRefused(
      pre,
      delta(sub("smissing", sub("u", int32("x", 1)))),
      "missing-field",
    );
  });

  it("refuses a sub-diff over a value of another type", () => {
    for (const o of [
      delta(sub("st", sub("u", int32("x", 1)))),
      delta(arrayDiff("so", int32("u0", 1))),
      delta(sub("sa", sub("u", int32("x", 1)))),
      delta(arrayDiff("st", sub("s0", sub("u", int32("x", 1))))),
    ]) {
      expectRefused(pre, o, "type-mismatch");
    }
  });

  it("refuses an array sub-diff past the pre-image array's end", () => {
    expectRefused(
      pre,
      delta(arrayDiff("st", sub("s2", sub("u", int32("x", 1))))),
      "index-out-of-range",
    );
  });

  it("refuses a diff at a name the pre-image repeats", () => {
    expectRefused(
      doc(id, int32("a", 1), int32("a", 2)),
      delta(sub("u", int32("a", 3))),
      "duplicate-name",
    );
  });

  it("refuses a post-image past the BSON size limit instead of building it", () => {
    expectRefused(
      pre,
      delta(arrayDiff("st", int32("l", 0x7fff_ffff))),
      "too-large",
    );
    expectRefused(
      pre,
      delta(arrayDiff("st", int32("u1234567890", 1))),
      "too-large",
    );
  });

  it("refuses bytes the walker refuses, with a value-free code", () => {
    // A u section whose document lacks its terminator.
    const badSection = element(OBJECT, "u", [6, 0, 0, 0, 0x0a, 0x61]);
    expectRefused(
      pre,
      doc(int32("$v", 2), element(OBJECT, "diff", doc(badSection))),
      "malformed",
    );
  });
});
