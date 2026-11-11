/**
 * Created conversions in the address (#5707 S13).
 *
 * Show writes `size` only for 10 or 50. `page` and `open` belong to
 * `useAddressView`. The route's `tab` is not this module's.
 */
import { describe, expect, it } from "vitest";

import {
  createdPagePatch,
  createdSizePatch,
  createdViewCorrection,
  parseCreatedPageSize,
} from "./createdAddress";

describe("created conversions view in the address", () => {
  it("reads Show as 10, 25 or 50 exactly, and anything else as 25", () => {
    expect(parseCreatedPageSize(new URLSearchParams("size=10"))).toBe(10);
    expect(parseCreatedPageSize(new URLSearchParams("size=25"))).toBe(25);
    expect(parseCreatedPageSize(new URLSearchParams("size=50"))).toBe(50);
    expect(parseCreatedPageSize(new URLSearchParams())).toBe(25);
    for (const raw of ["15", "050", "10 ", "all"]) {
      expect(parseCreatedPageSize(new URLSearchParams(`size=${raw}`))).toBe(25);
    }
  });

  it("writes a page and Show without the open link, and resets the page", () => {
    expect(createdPagePatch(2)).toEqual({ page: 2 });
    expect(createdPagePatch(1)).toEqual({ page: null });
    expect(createdSizePatch(50)).toEqual({ size: 50, page: null });
    expect(createdSizePatch(25)).toEqual({ size: null, page: null });
    expect(createdSizePatch(15)).toEqual({ size: null, page: null });
  });

  it("strips a size this page would not write, and never names open", () => {
    const patch = createdViewCorrection(
      new URLSearchParams("tab=created&size=25&page=2&open=600100&kept=1"),
    );
    expect(patch).toEqual({ size: null });
    expect(patch).not.toHaveProperty("open");
    expect(patch).not.toHaveProperty("tab");
    expect(patch).not.toHaveProperty("page");
    expect(patch).not.toHaveProperty("kept");
    expect(
      createdViewCorrection(
        new URLSearchParams("tab=created&size=50&open=600100"),
      ),
    ).toEqual({});
    expect(
      createdViewCorrection(new URLSearchParams("open=alice%40example.com")),
    ).toEqual({});
    expect(createdViewCorrection(new URLSearchParams("size=15"))).toEqual({
      size: null,
    });
  });
});
