/**
 * User tracking links in the address (#5707 S13).
 *
 * Show writes `size` only for 10 or 50. `page` and `open` belong to
 * `useAddressView`. A search, and the route's `tab`, are not this module's.
 */
import { describe, expect, it } from "vitest";

import {
  parseTrackingPageSize,
  trackingLinksSizeCorrection,
  trackingPagePatch,
  trackingSizePatch,
} from "./trackingLinksAddress";

describe("tracking links view in the address", () => {
  it("reads Show as 10, 25 or 50 exactly, and anything else as 25", () => {
    expect(parseTrackingPageSize(new URLSearchParams("size=10"))).toBe(10);
    expect(parseTrackingPageSize(new URLSearchParams("size=25"))).toBe(25);
    expect(parseTrackingPageSize(new URLSearchParams("size=50"))).toBe(50);
    expect(parseTrackingPageSize(new URLSearchParams())).toBe(25);
    for (const raw of ["15", "050", "10 ", "all"]) {
      expect(parseTrackingPageSize(new URLSearchParams(`size=${raw}`))).toBe(
        25,
      );
    }
  });

  it("writes a page and Show without the open link, and resets the page", () => {
    expect(trackingPagePatch(2)).toEqual({ page: 2 });
    expect(trackingPagePatch(1)).toEqual({ page: null });
    expect(trackingSizePatch(50)).toEqual({ size: 50, page: null });
    expect(trackingSizePatch(25)).toEqual({ size: null, page: null });
    expect(trackingSizePatch(15)).toEqual({ size: null, page: null });
  });

  it("strips a size this page would not write, and never names open", () => {
    const patch = trackingLinksSizeCorrection(
      new URLSearchParams(
        "tab=deeplink&size=25&page=2&open=tl-1&search=alice%40example.com",
      ),
    );
    expect(patch).toEqual({ size: null });
    expect(patch).not.toHaveProperty("open");
    expect(patch).not.toHaveProperty("tab");
    expect(patch).not.toHaveProperty("page");
    expect(patch).not.toHaveProperty("search");
    expect(
      trackingLinksSizeCorrection(
        new URLSearchParams("tab=deeplink&size=50&open=tl-1"),
      ),
    ).toEqual({});
    expect(
      trackingLinksSizeCorrection(
        new URLSearchParams("open=alice%40example.com"),
      ),
    ).toEqual({});
    expect(trackingLinksSizeCorrection(new URLSearchParams("size=15"))).toEqual(
      { size: null },
    );
  });
});
