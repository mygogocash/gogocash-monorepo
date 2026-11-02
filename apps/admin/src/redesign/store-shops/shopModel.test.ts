import { describe, expect, it } from "vitest";

import {
  brandOptions,
  draftFromShop,
  draftToPayload,
  emptyDraft,
  hideConsequence,
  hidePayload,
  membersSeeIt,
  shopDateFact,
  shopStatusWord,
  shopsOnly,
} from "./shopModel";
import {
  FIXTURE_BRAND_FOR_MAKE,
  FIXTURE_LIST,
  FIXTURE_SHOPS_RESPONSE,
} from "./shopFixtures";

describe("store shop model", () => {
  it("maps status words Live, Draft, Archived", () => {
    expect(shopStatusWord("published")).toBe("Live");
    expect(shopStatusWord("draft")).toBe("Draft");
    expect(shopStatusWord("archived")).toBe("Archived");
    expect(shopStatusWord(undefined)).toBe("Draft");
  });

  it("maps members see it to Shown or Hidden", () => {
    expect(membersSeeIt(true)).toEqual({ label: "Shown", tone: "positive" });
    expect(membersSeeIt(false)).toEqual({ label: "Hidden", tone: "danger" });
    expect(membersSeeIt(undefined).label).toBe("Shown");
  });

  it("keeps only rows that already have a shop link name", () => {
    expect(shopsOnly(FIXTURE_SHOPS_RESPONSE).map((row) => row._id)).toEqual([
      "cs1",
      "cs2",
    ]);
  });

  it("offers brands without a shop for Make a shop", () => {
    expect(brandOptions(FIXTURE_SHOPS_RESPONSE)).toEqual([
      { value: "cs3", label: "FreshBite VN" },
    ]);
    expect(brandOptions(FIXTURE_LIST).map((row) => row.value)).toEqual([
      "cs1",
      "cs2",
    ]);
  });

  it("builds create/update payloads from the draft", () => {
    const draft = emptyDraft();
    draft.brand_id = FIXTURE_BRAND_FOR_MAKE._id;
    draft.link_name = "  freshbite  ";
    draft.help_email = " help@gogocash.co ";
    draft.help_link = " https://www.gogocash.co/help ";
    draft.shown = true;
    const payload = draftToPayload(draft);
    expect(payload.shop_slug).toBe("freshbite");
    expect(payload.shop_visible).toBe(true);
    expect(payload.shop_status).toBe("published");
    expect(payload.support_email).toBe("help@gogocash.co");
    expect(payload.support_url).toBe("https://www.gogocash.co/help");
  });

  it("round-trips a list row into a draft", () => {
    const draft = draftFromShop(FIXTURE_LIST[0]!);
    expect(draft.brand_name).toBe("GadgetHub TH");
    expect(draft.link_name).toBe("gadgethub");
    expect(draft.shown).toBe(true);
    expect(draft.help_email).toBe("support@gogocash.co");
    expect(shopDateFact(draft.updated_at)).toContain("/");
  });

  it("builds the hide payload and consequence with product names", () => {
    expect(hidePayload()).toEqual({ shop_visible: false });
    expect(hideConsequence("GadgetHub TH", ["Wireless earbuds"])).toContain(
      "Wireless earbuds",
    );
    expect(hideConsequence("StyleMart ID", [])).toContain(
      "No products hide with it",
    );
  });
});
