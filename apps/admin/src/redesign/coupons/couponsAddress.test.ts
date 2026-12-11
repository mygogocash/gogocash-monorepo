import { describe, expect, it } from "vitest";

import {
  COUPON_FRAME_WORDS,
  couponsClearPatch,
  couponsFramePatch,
  couponsPagePatch,
  couponsSizePatch,
  couponsViewCorrection,
  parseCouponsFrame,
  parseCouponsPageSize,
} from "./couponsAddress";

const params = (search: string) => new URLSearchParams(search);

describe("Coupons address words (#5707 S13)", () => {
  it("reads only the three fixed frame words", () => {
    for (const word of COUPON_FRAME_WORDS) {
      expect(parseCouponsFrame(params(`frame=${word}`))).toBe(word);
    }
    expect(parseCouponsFrame(params("frame=Live"))).toBeNull();
    expect(parseCouponsFrame(params("frame=all"))).toBeNull();
    expect(parseCouponsFrame(params("frame=SAVE10"))).toBeNull();
    expect(parseCouponsFrame(params(""))).toBeNull();
  });

  it("reads Show as 10, 25 or 50 and anything else as 25", () => {
    expect(parseCouponsPageSize(params("size=10"))).toBe(10);
    expect(parseCouponsPageSize(params("size=50"))).toBe(50);
    expect(parseCouponsPageSize(params("size=15"))).toBe(25);
    expect(parseCouponsPageSize(params("size=50.0"))).toBe(25);
    expect(parseCouponsPageSize(params(""))).toBe(25);
  });

  it("writes patches with the page back to 1, and never writes 25 or page 1", () => {
    expect(couponsFramePatch("ended")).toEqual({ frame: "ended", page: null });
    expect(couponsFramePatch(null)).toEqual({ frame: null, page: null });
    expect(couponsPagePatch(1)).toEqual({ page: null });
    expect(couponsPagePatch(3)).toEqual({ page: 3 });
    expect(couponsSizePatch(10)).toEqual({ size: 10, page: null });
    expect(couponsSizePatch(25)).toEqual({ size: null, page: null });
    expect(couponsSizePatch(15)).toEqual({ size: null, page: null });
    expect(couponsClearPatch()).toEqual({ frame: null, page: null });
  });

  it("corrects only a frame or size this page would not write", () => {
    expect(couponsViewCorrection(params("frame=live&size=10"))).toEqual({});
    expect(couponsViewCorrection(params("frame=Live"))).toEqual({
      frame: null,
    });
    expect(couponsViewCorrection(params("size=25"))).toEqual({ size: null });
    expect(couponsViewCorrection(params("size=abc&frame=x"))).toEqual({
      frame: null,
      size: null,
    });
    expect(couponsViewCorrection(params("page=2&open=c-live&kept=1"))).toEqual(
      {},
    );
  });
});
