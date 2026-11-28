import { describe, expect, it } from "vitest";

import {
  mcbPagePatch,
  mcbSizePatch,
  mcbSortPatch,
  mcbStatusPatch,
  mcbViewCorrection,
  parseMcbPageSize,
  parseMcbSort,
  parseMcbStatus,
} from "./myCashbackAddress";

const params = (search: string) => new URLSearchParams(search);

describe("MyCashback users address words (#5707 S13)", () => {
  it("reads only the three frame words", () => {
    expect(parseMcbStatus(params("status=linked"))).toBe("linked");
    expect(parseMcbStatus(params("status=unlinked"))).toBe("unlinked");
    expect(parseMcbStatus(params("status=banned"))).toBe("banned");
    expect(parseMcbStatus(params("status=Linked"))).toBe("");
    expect(parseMcbStatus(params("status=somsak"))).toBe("");
    expect(parseMcbStatus(params(""))).toBe("");
  });

  it("reads sort=balance and anything else as newest first", () => {
    expect(parseMcbSort(params("sort=balance"))).toBe("balance");
    expect(parseMcbSort(params("sort=newest"))).toBe("newest");
    expect(parseMcbSort(params("sort=name"))).toBe("newest");
    expect(parseMcbSort(params(""))).toBe("newest");
  });

  it("reads Show as 10, 25 or 50 and anything else as 25", () => {
    expect(parseMcbPageSize(params("size=10"))).toBe(10);
    expect(parseMcbPageSize(params("size=50"))).toBe(50);
    expect(parseMcbPageSize(params("size=15"))).toBe(25);
    expect(parseMcbPageSize(params(""))).toBe(25);
  });

  it("writes patches with the page back to 1, and never writes 25, newest or page 1", () => {
    expect(mcbStatusPatch("banned")).toEqual({ status: "banned", page: null });
    expect(mcbStatusPatch("")).toEqual({ status: null, page: null });
    expect(mcbSortPatch("balance")).toEqual({ sort: "balance", page: null });
    expect(mcbSortPatch("newest")).toEqual({ sort: null, page: null });
    expect(mcbSizePatch(50)).toEqual({ size: 50, page: null });
    expect(mcbSizePatch(25)).toEqual({ size: null, page: null });
    expect(mcbSizePatch(15)).toEqual({ size: null, page: null });
    expect(mcbPagePatch(1)).toEqual({ page: null });
    expect(mcbPagePatch(3)).toEqual({ page: 3 });
  });

  it("never names an open account, a search or the handoff's ref", () => {
    const keys = [
      ...Object.keys(mcbStatusPatch("linked")),
      ...Object.keys(mcbSortPatch("balance")),
      ...Object.keys(mcbSizePatch(10)),
      ...Object.keys(mcbPagePatch(2)),
      ...Object.keys(
        mcbViewCorrection(
          params("status=x&sort=y&size=7&open=abc&search=bob&ref=1"),
        ),
      ),
    ];
    for (const key of ["open", "search", "ref"]) {
      expect(keys).not.toContain(key);
    }
  });

  it("corrects a bad word and leaves the page, the handoff and the rest alone", () => {
    expect(
      mcbViewCorrection(
        params("status=bad&sort=name&size=25&page=1&search=abc&ref=1&q=a"),
      ),
    ).toEqual({ status: null, sort: null, size: null });
    expect(
      mcbViewCorrection(
        params("status=linked&sort=balance&size=10&search=abc&ref=1"),
      ),
    ).toEqual({});
    expect(mcbViewCorrection(params(""))).toEqual({});
  });
});
