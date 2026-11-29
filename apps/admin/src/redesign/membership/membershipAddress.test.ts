import { describe, expect, it } from "vitest";

import {
  membersPagePatch,
  membersSizePatch,
  membersStatusPatch,
  membersViewCorrection,
  parseMembersPageSize,
  parseMembersStatus,
} from "./membershipAddress";

const params = (search: string) => new URLSearchParams(search);

describe("Membership address words (#5707 S13, 1B)", () => {
  it("reads only the three fixed status words", () => {
    expect(parseMembersStatus(params("status=active"))).toBe("active");
    expect(parseMembersStatus(params("status=cancelled"))).toBe("cancelled");
    expect(parseMembersStatus(params("status=expired"))).toBe("expired");
    expect(parseMembersStatus(params("status=Active"))).toBe("");
    expect(parseMembersStatus(params("status=somchai"))).toBe("");
    expect(parseMembersStatus(params(""))).toBe("");
  });

  it("reads Show as 10, 25 or 50 and anything else as 25", () => {
    expect(parseMembersPageSize(params("size=10"))).toBe(10);
    expect(parseMembersPageSize(params("size=50"))).toBe(50);
    expect(parseMembersPageSize(params("size=15"))).toBe(25);
    expect(parseMembersPageSize(params(""))).toBe(25);
  });

  it("writes patches with the page back to 1, and never writes 25 or page 1", () => {
    expect(membersStatusPatch("active")).toEqual({
      status: "active",
      page: null,
    });
    expect(membersStatusPatch("")).toEqual({ status: null, page: null });
    expect(membersSizePatch(50)).toEqual({ size: 50, page: null });
    expect(membersSizePatch(25)).toEqual({ size: null, page: null });
    expect(membersSizePatch(15)).toEqual({ size: null, page: null });
    expect(membersPagePatch(1)).toEqual({ page: null });
    expect(membersPagePatch(3)).toEqual({ page: 3 });
  });

  it("never names an open member or a search", () => {
    const keys = [
      ...Object.keys(membersStatusPatch("active")),
      ...Object.keys(membersSizePatch(10)),
      ...Object.keys(membersPagePatch(2)),
      ...Object.keys(
        membersViewCorrection(params("status=x&size=7&open=abc&search=bob")),
      ),
    ];
    expect(keys).not.toContain("open");
    expect(keys).not.toContain("search");
  });

  it("corrects a bad word and leaves the page and the rest alone", () => {
    expect(
      membersViewCorrection(params("status=bad&size=25&page=1&q=a")),
    ).toEqual({ status: null, size: null });
    expect(membersViewCorrection(params("status=all"))).toEqual({
      status: null,
    });
    expect(
      membersViewCorrection(params("status=active&size=10&page=2")),
    ).toEqual({});
    expect(membersViewCorrection(params(""))).toEqual({});
  });
});
