/**
 * MyCashback contested in the address (#5707 S13).
 *
 * Show writes `size` only for 10 or 50. `page` and `open` belong to
 * `useAddressView`. A search is personal data and is stripped when it
 * arrives. The correction never names `open`.
 */
import { describe, expect, it } from "vitest";

import {
  contestedPagePatch,
  contestedSizePatch,
  contestedViewCorrection,
  parseContestedPageSize,
} from "./contestedAddress";

describe("contested orders view in the address", () => {
  it("reads Show as 10, 25 or 50 exactly, and anything else as 25", () => {
    expect(parseContestedPageSize(new URLSearchParams("size=10"))).toBe(10);
    expect(parseContestedPageSize(new URLSearchParams("size=25"))).toBe(25);
    expect(parseContestedPageSize(new URLSearchParams("size=50"))).toBe(50);
    expect(parseContestedPageSize(new URLSearchParams())).toBe(25);
    for (const raw of ["15", "050", "10 ", "all"]) {
      expect(parseContestedPageSize(new URLSearchParams(`size=${raw}`))).toBe(
        25,
      );
    }
  });

  it("writes a page and Show without the open account, and resets the page", () => {
    expect(contestedPagePatch(2)).toEqual({ page: 2 });
    expect(contestedPagePatch(1)).toEqual({ page: null });
    expect(contestedSizePatch(50)).toEqual({ size: 50, page: null });
    expect(contestedSizePatch(25)).toEqual({ size: null, page: null });
    expect(contestedSizePatch(15)).toEqual({ size: null, page: null });
  });

  it("strips a size this page would not write and an inbound search, and never names open", () => {
    const patch = contestedViewCorrection(
      new URLSearchParams(
        "size=25&page=2&open=665f0c0ffee0000000000a01&search=4410023187&kept=1",
      ),
    );
    expect(patch).toEqual({ size: null, search: null });
    expect(patch).not.toHaveProperty("open");
    expect(patch).not.toHaveProperty("page");
    expect(patch).not.toHaveProperty("kept");
    expect(
      contestedViewCorrection(
        new URLSearchParams("size=50&open=665f0c0ffee0000000000a01&kept=1"),
      ),
    ).toEqual({});
    expect(
      contestedViewCorrection(
        new URLSearchParams("open=alice%40example.com&kept=1"),
      ),
    ).toEqual({});
    expect(contestedViewCorrection(new URLSearchParams("size=15"))).toEqual({
      size: null,
    });
    expect(
      contestedViewCorrection(new URLSearchParams("search=4410023187")),
    ).toEqual({ search: null });
  });
});
