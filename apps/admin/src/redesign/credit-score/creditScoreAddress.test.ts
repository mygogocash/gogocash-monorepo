/**
 * Credit score in the address (#5707 S13).
 *
 * The address holds `page`, `size` and the open member id. The tier filter
 * stays in page state (founder decision 28 Nov 2026, 1B), so an old `tier`
 * is stripped. Search and the score boxes are not this module's.
 */
import { describe, expect, it } from "vitest";

import * as addressModule from "./creditScoreAddress";
import {
  creditPagePatch,
  creditScoreCorrection,
  creditSizePatch,
  parseCreditPageSize,
} from "./creditScoreAddress";

const ID = "64a8d27f1b9c03e5d6a7f812";

describe("credit score view in the address", () => {
  it("reads Show as 10, 25 or 50 exactly, and anything else as 25", () => {
    expect(parseCreditPageSize(new URLSearchParams("size=10"))).toBe(10);
    expect(parseCreditPageSize(new URLSearchParams("size=25"))).toBe(25);
    expect(parseCreditPageSize(new URLSearchParams("size=50"))).toBe(50);
    expect(parseCreditPageSize(new URLSearchParams())).toBe(25);
    for (const raw of ["15", "050", "10 ", "all"]) {
      expect(parseCreditPageSize(new URLSearchParams(`size=${raw}`))).toBe(25);
    }
  });

  it("writes a page and Show without the open member, and resets the page", () => {
    expect(creditPagePatch(2)).toEqual({ page: 2 });
    expect(creditPagePatch(1)).toEqual({ page: null });
    expect(creditSizePatch(50)).toEqual({ size: 50, page: null });
    expect(creditSizePatch(25)).toEqual({ size: null, page: null });
    expect(creditSizePatch(15)).toEqual({ size: null, page: null });
  });

  it("strips a tier always, and a size or id this page would not write, and leaves other keys", () => {
    const patch = creditScoreCorrection(
      new URLSearchParams(
        "tier=Gold%20members&size=25&from=1e3&to=010&open=not%20an%20id&search=nattaya%40example.com",
      ),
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
        new URLSearchParams(`size=50&from=100&to=800&open=${ID}`),
      ),
    ).toEqual({});
  });

  it("strips a well-formed tier too: the tier is page state, not address", () => {
    expect(creditScoreCorrection(new URLSearchParams("tier=Gold"))).toEqual({
      tier: null,
    });
    expect(
      creditScoreCorrection(
        new URLSearchParams(`tier=Gold&size=50&open=${ID}`),
      ),
    ).toEqual({ tier: null });
  });

  it("does not export a tier reader or writer", () => {
    expect(Object.keys(addressModule).sort()).toEqual([
      "creditPagePatch",
      "creditScoreCorrection",
      "creditSizePatch",
      "parseCreditPageSize",
    ]);
  });
});
