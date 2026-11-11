/**
 * Invite claims in the address (#5707 S13).
 *
 * Waiting omits `tab`. Approved and Rejected are exact. Show writes `size`
 * only for 10 or 50. A claim id is 24 hex characters, exact. Anything else
 * reads as the default and is stripped. This page has no search box, so
 * `search` is not this module's.
 */
import { describe, expect, it } from "vitest";

import {
  inviteClaimCorrection,
  invitePagePatch,
  inviteSizePatch,
  inviteTabPatch,
  parseInviteClaimId,
  parseInvitePageSize,
  parseInviteTab,
} from "./inviteClaimAddress";

const ID = "66f1c2a9e4b07d3a1c5e9a01";

describe("invite claim view in the address", () => {
  it("reads approved and rejected exactly, and everything else as Waiting", () => {
    expect(parseInviteTab(new URLSearchParams("tab=approved"))).toBe(
      "approved",
    );
    expect(parseInviteTab(new URLSearchParams("tab=rejected"))).toBe(
      "rejected",
    );
    expect(parseInviteTab(new URLSearchParams())).toBe("pending");
    for (const raw of [
      "pending",
      "Approved",
      " approved",
      "rejected ",
      "nope",
      "",
    ]) {
      expect(parseInviteTab(new URLSearchParams(`tab=${raw}`))).toBe("pending");
    }
  });

  it("reads Show as 10, 25 or 50 exactly, and anything else as 25", () => {
    expect(parseInvitePageSize(new URLSearchParams("size=10"))).toBe(10);
    expect(parseInvitePageSize(new URLSearchParams("size=25"))).toBe(25);
    expect(parseInvitePageSize(new URLSearchParams("size=50"))).toBe(50);
    expect(parseInvitePageSize(new URLSearchParams())).toBe(25);
    for (const raw of ["15", "050", "10 ", " 25", "all"]) {
      expect(parseInvitePageSize(new URLSearchParams(`size=${raw}`))).toBe(25);
    }
  });

  it("accepts a claim id only as 24 hex characters, with no trim", () => {
    expect(parseInviteClaimId(ID)).toBe(ID);
    expect(parseInviteClaimId(ID.toUpperCase())).toBe(ID.toUpperCase());
    for (const raw of [
      null,
      "",
      `${ID} `,
      ` ${ID}`,
      ID.slice(0, 23),
      `${ID}0`,
      "rsv_longest",
      "not-a-claim",
    ]) {
      expect(parseInviteClaimId(raw)).toBeNull();
    }
  });

  it("writes a tab change as Waiting with the claim closed, and keeps page and Show off the open claim", () => {
    expect(inviteTabPatch("pending")).toEqual({
      tab: null,
      page: null,
      open: null,
    });
    expect(inviteTabPatch("approved")).toEqual({
      tab: "approved",
      page: null,
      open: null,
    });
    expect(inviteTabPatch("rejected")).toEqual({
      tab: "rejected",
      page: null,
      open: null,
    });
    expect(invitePagePatch(1)).toEqual({ page: null });
    expect(invitePagePatch(2)).toEqual({ page: 2 });
    expect(inviteSizePatch(25)).toEqual({ size: null, page: null });
    expect(inviteSizePatch(10)).toEqual({ size: 10, page: null });
    expect(inviteSizePatch(50)).toEqual({ size: 50, page: null });
    expect(inviteSizePatch(15)).toEqual({ size: null, page: null });
  });

  it("strips a tab, Show size or claim id that is present and not exact, and leaves other keys", () => {
    expect(inviteClaimCorrection(new URLSearchParams())).toEqual({});
    expect(
      inviteClaimCorrection(
        new URLSearchParams(`tab=approved&size=10&page=2&open=${ID}`),
      ),
    ).toEqual({});
    expect(
      inviteClaimCorrection(new URLSearchParams("tab=pending&size=25")),
    ).toEqual({ tab: null, size: null });
    expect(
      inviteClaimCorrection(
        new URLSearchParams(
          "tab=Approved&size=15&open=rsv_longest&search=mali",
        ),
      ),
    ).toEqual({ tab: null, size: null, open: null });
    expect(inviteClaimCorrection(new URLSearchParams(`open=${ID} `))).toEqual({
      open: null,
    });
  });
});
