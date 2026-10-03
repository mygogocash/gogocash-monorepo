import { describe, expect, it } from "vitest";

import { walkDocument } from "../../src/bson-walk.ts";
import { linkOwners, type LinkCounts } from "../../src/transform/link-owner.ts";
import {
  arr,
  ascii,
  binary,
  code,
  codeWithScope,
  decimal128,
  doc,
  int32,
  nul,
  objectId,
  str,
  symbol,
  undef,
} from "../fixtures/raw-bson-writer.ts";

// Synthetic ids only: low-entropy byte runs, spelled as hex where needed.
const USER = "0000000000000000000000aa";
const idBytes = (n: number) =>
  Uint8Array.from({ length: 12 }, (_, i) => (i === 11 ? n : 0xab));
const idHex = (n: number) =>
  `${"ab".repeat(11)}${n.toString(16).padStart(2, "0")}`;

type Item = (index: string) => Uint8Array;

/** linkOwners over a users document whose mycashback_linked_ids holds `items`. */
function run(...items: Item[]) {
  const bytes = doc(
    objectId("_id", idBytes(0)),
    arr("mycashback_linked_ids", ...items),
  );
  return linkOwners(USER, bytes, walkDocument(bytes)[1]);
}

const ZERO: LinkCounts = {
  items: 0,
  sameType: 0,
  crossType: 0,
  invalid: 0,
  nulls: 0,
  unverified: 0,
};

const counts = (partial: Partial<LinkCounts>): LinkCounts => ({
  ...ZERO,
  ...partial,
});

describe("linkOwners", () => {
  it("writes one row for an ObjectId and a cross-type (b) count for its hex string", () => {
    const out = run(
      (i) => objectId(i, idBytes(1)),
      (i) => str(i, idHex(1)),
    );
    expect(out.rows).toEqual([{ mycashback_id: idHex(1), user_id: USER }]);
    expect(out.counts).toEqual(counts({ items: 2, crossType: 1 }));
  });

  it("counts a same-type (a) repeat and keeps the first occurrence", () => {
    const out = run(
      (i) => objectId(i, idBytes(1)),
      (i) => objectId(i, idBytes(1)),
    );
    expect(out.rows).toEqual([{ mycashback_id: idHex(1), user_id: USER }]);
    expect(out.counts).toEqual(counts({ items: 2, sameType: 1 }));
  });

  it("lowercases an uppercase hex string", () => {
    const out = run((i) => str(i, idHex(0xcd).toUpperCase()));
    expect(out.rows).toEqual([{ mycashback_id: idHex(0xcd), user_id: USER }]);
    expect(out.counts).toEqual(counts({ items: 1 }));
  });

  it("counts two strings that differ only in case as same-type, as the census does", () => {
    const out = run(
      (i) => str(i, idHex(0xcd).toUpperCase()),
      (i) => str(i, idHex(0xcd)),
    );
    expect(out.rows).toHaveLength(1);
    expect(out.counts).toEqual(counts({ items: 2, sameType: 1 }));
  });

  it("reads a symbol like a string, but as its own type", () => {
    const out = run(
      (i) => symbol(i, idHex(2)),
      (i) => str(i, idHex(2)),
    );
    expect(out.rows).toEqual([{ mycashback_id: idHex(2), user_id: USER }]);
    expect(out.counts).toEqual(counts({ items: 2, crossType: 1 }));
  });

  it("keeps distinct ids in first-seen order", () => {
    const out = run(
      (i) => str(i, idHex(3)),
      (i) => objectId(i, idBytes(1)),
      (i) => objectId(i, idBytes(2)),
    );
    expect(out.rows.map((row) => row.mycashback_id)).toEqual([
      idHex(3),
      idHex(1),
      idHex(2),
    ]);
  });

  it("counts invalid items and writes no row for them", () => {
    const out = run(
      (i) => str(i, "not-an-id"),
      (i) => str(i, idHex(1).slice(1)),
      (i) => str(i, `${idHex(1)}0`),
      (i) => str(i, `${idHex(1).slice(1)}g`),
      (i) => int32(i, 5),
    );
    expect(out.rows).toEqual([]);
    expect(out.counts).toEqual(counts({ items: 5, invalid: 5 }));
  });

  it("counts null and undefined items as nulls", () => {
    const out = run(
      (i) => nul(i),
      (i) => undef(i),
      (i) => objectId(i, idBytes(1)),
    );
    expect(out.rows).toHaveLength(1);
    expect(out.counts).toEqual(counts({ items: 3, nulls: 2 }));
  });

  it("counts binData, decimal, array and code items as unverified", () => {
    const hex = ascii(idHex(1));
    const out = run(
      (i) => binary(i, 0, hex),
      (i) => decimal128(i, new Uint8Array(16)),
      (i) => arr(i, (j) => str(j, idHex(1))),
      (i) => code(i, idHex(1)),
      (i) => codeWithScope(i, idHex(1), doc()),
    );
    expect(out.rows).toEqual([]);
    expect(out.counts).toEqual(counts({ items: 5, unverified: 5 }));
  });

  it("writes nothing for a missing field, a non-array and an empty array", () => {
    const bytes = doc(
      objectId("_id", idBytes(0)),
      str("mycashback_linked_ids", idHex(1)),
    );
    expect(linkOwners(USER, bytes, undefined)).toEqual({
      rows: [],
      counts: ZERO,
    });
    expect(linkOwners(USER, bytes, walkDocument(bytes)[1])).toEqual({
      rows: [],
      counts: ZERO,
    });
    expect(run()).toEqual({ rows: [], counts: ZERO });
  });

  it("refuses a user id that is not 24 lowercase hex, without echoing it", () => {
    const bytes = doc(arr("mycashback_linked_ids"));
    for (const bad of ["", USER.toUpperCase(), `${USER}0`, "canary-user-id"]) {
      expect(() => linkOwners(bad, bytes, walkDocument(bytes)[0])).toThrow(
        expect.objectContaining({
          message: expect.not.stringContaining(bad || "\u0001"),
        }),
      );
    }
  });
});
