import { describe, expect, it } from "vitest";

import { walkDocument } from "../../src/bson-walk.ts";
import { deriveTtl } from "../../src/transform/ttl.ts";
import {
  arr,
  ascii,
  date,
  doc,
  int32,
  nul,
  str,
  sub,
} from "../fixtures/raw-bson-writer.ts";

const D1 = 1_767_225_600_000n; // 2026-01-01T00:00:00Z
const D2 = D1 + 86_400_000n;

const FIELD = ascii("expires_at");

/** deriveTtl over the element named `expires_at`, or over nothing when absent. */
function ttlOf(bytes: Uint8Array): bigint | null {
  const el = walkDocument(bytes).find(
    (e) =>
      e.nameEnd - e.nameStart === FIELD.length &&
      FIELD.every((byte, i) => bytes[e.nameStart + i] === byte),
  );
  return deriveTtl(bytes, el);
}

describe("deriveTtl", () => {
  it("returns a Date's value in epoch microseconds", () => {
    expect(ttlOf(doc(int32("a", 1), date("expires_at", D1)))).toBe(D1 * 1000n);
  });

  it("returns NULL for a string", () => {
    expect(ttlOf(doc(str("expires_at", "2026-01-01T00:00:00Z")))).toBeNull();
  });

  it("returns NULL for a missing field", () => {
    expect(ttlOf(doc(int32("a", 1)))).toBeNull();
    expect(deriveTtl(doc(), undefined)).toBeNull();
  });

  it("returns the earliest Date of an array, ignoring non-Dates", () => {
    const bytes = doc(
      arr(
        "expires_at",
        (i) => date(i, D2),
        (i) => date(i, D1),
        (i) => str(i, "x"),
      ),
    );
    expect(ttlOf(bytes)).toBe(D1 * 1000n);
  });

  it("returns NULL for an array without a Date, and for an empty array", () => {
    expect(
      ttlOf(
        doc(
          arr(
            "expires_at",
            (i) => str(i, "x"),
            (i) => nul(i),
          ),
        ),
      ),
    ).toBeNull();
    expect(ttlOf(doc(arr("expires_at")))).toBeNull();
  });

  it("reads only the array's own items, not nested arrays or documents", () => {
    const bytes = doc(
      arr(
        "expires_at",
        (i) => arr(i, (j) => date(j, D1 - 1000n)),
        (i) => sub(i, date("d", D1 - 2000n)),
        (i) => date(i, D2),
      ),
    );
    expect(ttlOf(bytes)).toBe(D2 * 1000n);
  });

  it("returns NULL for null and for other types", () => {
    expect(ttlOf(doc(nul("expires_at")))).toBeNull();
    expect(ttlOf(doc(int32("expires_at", 5)))).toBeNull();
    expect(ttlOf(doc(sub("expires_at", date("d", D1))))).toBeNull();
  });

  it("returns NULL for a Date outside the timestamptz range", () => {
    expect(ttlOf(doc(date("expires_at", 9_224_318_016_000_000n)))).toBeNull();
  });
});
