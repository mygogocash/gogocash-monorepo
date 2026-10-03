import { ObjectId } from "bson";
import { describe, expect, it } from "vitest";

import { newObjectId } from "../../src/transform/ids.ts";

describe("newObjectId", () => {
  it("is a real ObjectId whose first four bytes are the seconds, big-endian", () => {
    const nowMs = 1_767_225_600_999; // 2026-01-01T00:00:00.999Z
    const id = newObjectId(nowMs);
    expect(id).toBeInstanceOf(ObjectId);
    expect(id.id).toHaveLength(12);
    expect(id.getTimestamp().getTime()).toBe(1_767_225_600_000);
    const seconds = new DataView(id.id.buffer, id.id.byteOffset, 4).getUint32(
      0,
    );
    expect(seconds).toBe(1_767_225_600);
    expect(ObjectId.isValid(id.toHexString())).toBe(true);
  });

  it("defaults to the current time", () => {
    const before = Math.floor(Date.now() / 1000);
    const seconds = newObjectId().getTimestamp().getTime() / 1000;
    const after = Math.floor(Date.now() / 1000);
    expect(seconds).toBeGreaterThanOrEqual(before);
    expect(seconds).toBeLessThanOrEqual(after);
  });

  it("is unique across many ids in the same second", () => {
    const ids = new Set<string>();
    for (let i = 0; i < 10_000; i += 1)
      ids.add(newObjectId(1_767_225_600_000).toHexString());
    expect(ids.size).toBe(10_000);
  });

  it("sorts by time across seconds", () => {
    const earlier = newObjectId(1_767_225_600_000).toHexString();
    const later = newObjectId(1_767_225_601_000).toHexString();
    expect(earlier < later).toBe(true);
  });

  it("covers the whole unsigned 32-bit second range", () => {
    expect(newObjectId(0).toHexString().slice(0, 8)).toBe("00000000");
    expect(
      newObjectId(0xffffffff * 1000)
        .toHexString()
        .slice(0, 8),
    ).toBe("ffffffff");
  });

  it.each([
    ["negative", -1],
    ["past 2^32 seconds", 0x100000000 * 1000],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
  ])("refuses a %s time", (_, nowMs) => {
    expect(() => newObjectId(nowMs)).toThrow(RangeError);
  });
});
