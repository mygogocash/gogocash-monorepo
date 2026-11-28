import { describe, expect, it } from "vitest";

import { brandsTabView } from "@/components/offer/brandsTabView";

import {
  BRANDS_STATE_WORDS,
  brandsClearPatch,
  brandsPagePatch,
  brandsProgramsPatch,
  brandsSizePatch,
  brandsStatePatch,
  brandsViewCorrection,
  parseBrandsMulti,
  parseBrandsPageSize,
  parseBrandsState,
} from "./brandsAddress";

const params = (search: string) => new URLSearchParams(search);

describe("Brands address words (#5707 S13)", () => {
  it("reads only the five fixed state words", () => {
    for (const word of BRANDS_STATE_WORDS) {
      expect(parseBrandsState(params(`state=${word}`))).toBe(word);
    }
    expect(parseBrandsState(params("state=all"))).toBeNull();
    expect(parseBrandsState(params("state=Live"))).toBeNull();
    expect(parseBrandsState(params("state=shopee"))).toBeNull();
    expect(parseBrandsState(params(""))).toBeNull();
  });

  it("never uses a key that opens today's link list", () => {
    for (const word of BRANDS_STATE_WORDS) {
      expect(
        brandsTabView(params(`state=${word}&programs=multi&size=10`)),
      ).toBe("brands");
    }
    expect(Object.keys(brandsStatePatch("live"))).not.toContain("status");
  });

  it("reads Programs only as multi", () => {
    expect(parseBrandsMulti(params("programs=multi"))).toBe(true);
    expect(parseBrandsMulti(params("programs=yes"))).toBe(false);
    expect(parseBrandsMulti(params(""))).toBe(false);
  });

  it("reads Show as 10, 25 or 50 and anything else as 25", () => {
    expect(parseBrandsPageSize(params("size=10"))).toBe(10);
    expect(parseBrandsPageSize(params("size=50"))).toBe(50);
    expect(parseBrandsPageSize(params("size=15"))).toBe(25);
    expect(parseBrandsPageSize(params(""))).toBe(25);
  });

  it("writes patches with the page back to 1, and never writes 25 or page 1", () => {
    expect(brandsStatePatch("live")).toEqual({ state: "live", page: null });
    expect(brandsStatePatch(null)).toEqual({ state: null, page: null });
    expect(brandsProgramsPatch(true)).toEqual({
      programs: "multi",
      page: null,
    });
    expect(brandsProgramsPatch(false)).toEqual({ programs: null, page: null });
    expect(brandsSizePatch(50)).toEqual({ size: 50, page: null });
    expect(brandsSizePatch(25)).toEqual({ size: null, page: null });
    expect(brandsSizePatch(15)).toEqual({ size: null, page: null });
    expect(brandsPagePatch(1)).toEqual({ page: null });
    expect(brandsPagePatch(3)).toEqual({ page: 3 });
    expect(brandsClearPatch()).toEqual({
      state: null,
      programs: null,
      page: null,
    });
  });

  it("corrects a bad word and leaves the country, the page and the rest alone", () => {
    expect(
      brandsViewCorrection(
        params("country=SG&state=bad&programs=yes&size=25&page=1&q=a"),
      ),
    ).toEqual({ state: null, programs: null, size: null });
    expect(
      brandsViewCorrection(
        params("country=SG&state=live&programs=multi&size=10&page=2"),
      ),
    ).toEqual({});
    expect(brandsViewCorrection(params(""))).toEqual({});
  });
});
