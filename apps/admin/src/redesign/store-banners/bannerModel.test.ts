import { describe, expect, it } from "vitest";

import {
  bannerDateSub,
  bannerStatusWord,
  bannerTieBreak,
  draftFromBanner,
  draftToPayload,
  emptyDraft,
  opensCell,
  opensLabel,
  placementLabel,
  STORE_BANNER_MAX_BYTES,
} from "./bannerModel";
import { FIXTURE_LIST } from "./bannerFixtures";

describe("store banner model", () => {
  it("maps status words Live, Draft, Archived", () => {
    expect(bannerStatusWord("published")).toBe("Live");
    expect(bannerStatusWord("draft")).toBe("Draft");
    expect(bannerStatusWord("archived")).toBe("Archived");
  });

  it("tells banners with one title apart by place, device and language, leaving out a language it lacks (review round 1, L1)", () => {
    expect(bannerTieBreak(FIXTURE_LIST[0])).toBe(
      "Home, top, All devices, Thai",
    );
    // No language set: place and device only.
    expect(bannerTieBreak(FIXTURE_LIST[1])).toBe("Home, grid, Mobile");
    // A language the form does not list keeps the server's code.
    expect(bannerTieBreak({ ...FIXTURE_LIST[1], locale: " ms " })).toBe(
      "Home, grid, Mobile, ms",
    );
  });

  it("maps place words to the board labels", () => {
    expect(placementLabel("home_hero")).toBe("Home, top");
    expect(placementLabel("home_grid")).toBe("Home, grid");
    expect(placementLabel("shop_list")).toBe("Shop list");
    expect(placementLabel("product_detail")).toBe("Product page");
    expect(placementLabel("modal")).toBe("Pop-up");
  });

  it("maps opens words and shows the target under the type", () => {
    expect(opensLabel("none")).toBe("Nothing");
    expect(opensLabel("url")).toBe("Outside link");
    expect(opensCell(FIXTURE_LIST[0]!)).toEqual({
      primary: "Shop",
      secondary: "gadgethub-th",
    });
  });

  it("prints date ranges under status", () => {
    const withDates = bannerDateSub(FIXTURE_LIST[0]!);
    expect(withDates).toContain("–");
    expect(bannerDateSub(FIXTURE_LIST[1]!)).toBe("—");
  });

  it("builds create/update payloads from the draft", () => {
    const draft = emptyDraft();
    draft.title = "  Sale  ";
    draft.live = true;
    draft.cta_type = "shop";
    draft.cta_value = "gadgethub-th";
    draft.priority = "3";
    const payload = draftToPayload(draft);
    expect(payload.title).toBe("Sale");
    expect(payload.status).toBe("published");
    expect(payload.placement).toBe("home_hero");
    expect(payload.priority).toBe(3);
    expect(payload.cta_type).toBe("shop");
    expect(payload.cta_value).toBe("gadgethub-th");
  });

  it("round-trips a list row into a draft", () => {
    const draft = draftFromBanner(FIXTURE_LIST[0]!);
    expect(draft.title).toBe("Songkran double cashback");
    expect(draft.live).toBe(true);
    expect(draft.placement).toBe("home_hero");
    expect(STORE_BANNER_MAX_BYTES).toBe(5_242_880);
  });
});
