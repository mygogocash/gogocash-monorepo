import { describe, expect, it } from "vitest";

import { FIXTURE_RAILS } from "./landingRailsFixtures";
import {
  draftsEqual,
  memberFacingTitle,
  railFromServer,
  seeAllCaption,
  slugifyRailId,
  toSavePayload,
} from "./landingRailsModel";

describe("landingRailsModel", () => {
  it("memberFacingTitle joins emoji and title", () => {
    expect(memberFacingTitle({ emoji: "🔥", title: "Hot deals" })).toBe(
      "🔥 Hot deals",
    );
    expect(memberFacingTitle({ emoji: "", title: "Travel" })).toBe("Travel");
    expect(memberFacingTitle({ emoji: "", title: "" })).toBe("Untitled rail");
  });

  it("seeAllCaption names the destination", () => {
    expect(seeAllCaption("/brand")).toBe("See all → /brand");
    expect(seeAllCaption("  ")).toBe("No See all link yet");
  });

  it("railFromServer prefers desktop order, falls back to mobile", () => {
    const dual = railFromServer(FIXTURE_RAILS[0]);
    expect(dual.brandIds).toEqual(FIXTURE_RAILS[0].orderDesktop);

    const mobileOnly = railFromServer({
      ...FIXTURE_RAILS[0],
      orderDesktop: [],
      brandsDesktop: [],
      orderMobile: ["offer-a"],
      brandsMobile: [{ offerId: "offer-a", cashback: "" }],
    });
    expect(mobileOnly.brandIds).toEqual(["offer-a"]);
  });

  it("toSavePayload dual-writes the same brand order", () => {
    const draft = railFromServer(FIXTURE_RAILS[0]);
    const payload = toSavePayload([draft]);
    expect(payload.rails).toHaveLength(1);
    expect(payload.rails[0].brandsDesktop).toEqual(
      payload.rails[0].brandsMobile,
    );
    expect(payload.rails[0].brandsDesktop?.map((b) => b.offerId)).toEqual(
      draft.brandIds,
    );
    expect(payload.rails[0].position).toBe(0);
  });

  it("draftsEqual ignores key and trims strings", () => {
    const a = railFromServer(FIXTURE_RAILS[0]);
    const b = { ...a, key: "other", title: ` ${a.title} ` };
    expect(draftsEqual([a], [b])).toBe(true);
    expect(draftsEqual([a], [{ ...a, enabled: false }])).toBe(false);
  });

  it("slugifyRailId normalizes identity", () => {
    expect(slugifyRailId("Hot Deals!", "rail-1")).toBe("hot-deals");
    expect(slugifyRailId("   ", "rail-1")).toBe("rail-1");
  });
});
