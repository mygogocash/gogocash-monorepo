/**
 * Credit score in the address (#5707 S13).
 *
 * Tier is a short frame word. Show writes `size` only for 10 or 50. A member
 * id is the kit's id shape. Search and the score boxes are not this module's.
 */
import { describe, expect, it } from "vitest";

import {
  creditPagePatch,
  creditScoreCorrection,
  creditSizePatch,
  creditTierPatch,
  parseCreditPageSize,
  parseCreditTier,
} from "./creditScoreAddress";

const ID = "64a8d27f1b9c03e5d6a7f812";
const TIERS = ["Bronze", "Silver", "Gold", "Platinum"];

describe("credit score view in the address", () => {
  it("reads a tier word exactly, and strips one the set-up does not have", () => {
    expect(parseCreditTier(new URLSearchParams("tier=Gold"), null)).toBe(
      "Gold",
    );
    expect(parseCreditTier(new URLSearchParams("tier=Gold"), TIERS)).toBe(
      "Gold",
    );
    expect(parseCreditTier(new URLSearchParams(), TIERS)).toBe("");
    for (const raw of [
      "gold",
      "Gold ",
      "Gold members",
      "nattaya@example.com",
      "",
    ]) {
      expect(parseCreditTier(new URLSearchParams(`tier=${raw}`), null)).toBe(
        "",
      );
    }
    expect(parseCreditTier(new URLSearchParams("tier=Nope"), TIERS)).toBe("");
    expect(parseCreditTier(new URLSearchParams("tier=Nope"), null)).toBe(
      "Nope",
    );
  });

  it("reads Show as 10, 25 or 50 exactly, and anything else as 25", () => {
    expect(parseCreditPageSize(new URLSearchParams("size=10"))).toBe(10);
    expect(parseCreditPageSize(new URLSearchParams("size=25"))).toBe(25);
    expect(parseCreditPageSize(new URLSearchParams("size=50"))).toBe(50);
    expect(parseCreditPageSize(new URLSearchParams())).toBe(25);
    for (const raw of ["15", "050", "10 ", "all"]) {
      expect(parseCreditPageSize(new URLSearchParams(`size=${raw}`))).toBe(25);
    }
  });

  it("writes a tier, a page and Show without the open member, and resets the page", () => {
    expect(creditTierPatch("Gold")).toEqual({ tier: "Gold", page: null });
    expect(creditTierPatch("")).toEqual({ tier: null, page: null });
    expect(creditTierPatch("nattaya@example.com")).toEqual({
      tier: null,
      page: null,
    });
    expect(creditPagePatch(2)).toEqual({ page: 2 });
    expect(creditPagePatch(1)).toEqual({ page: null });
    expect(creditSizePatch(50)).toEqual({ size: 50, page: null });
    expect(creditSizePatch(25)).toEqual({ size: null, page: null });
    expect(creditSizePatch(15)).toEqual({ size: null, page: null });
  });

  it("strips a tier, size or id this page would not write, and leaves other keys", () => {
    const patch = creditScoreCorrection(
      new URLSearchParams(
        "tier=Gold%20members&size=25&from=1e3&to=010&open=not%20an%20id&search=nattaya%40example.com",
      ),
      TIERS,
    );
    expect(patch).toEqual({
      tier: null,
      size: null,
      open: null,
    });
    expect(patch).not.toHaveProperty("from");
    expect(patch).not.toHaveProperty("to");
    expect(patch).not.toHaveProperty("search");
    expect(
      creditScoreCorrection(
        new URLSearchParams(`tier=Gold&size=50&from=100&to=800&open=${ID}`),
        TIERS,
      ),
    ).toEqual({});
    expect(
      creditScoreCorrection(new URLSearchParams("tier=Nope"), null),
    ).toEqual({});
    expect(
      creditScoreCorrection(new URLSearchParams("tier=Nope"), TIERS),
    ).toEqual({ tier: null });
  });
});
