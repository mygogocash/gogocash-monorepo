import { describe, expect, it } from "vitest";
import { QUEST_MEDIA_SLOTS } from "@gogocash/contracts";

import {
  QUEST_BANNER_FIELDS,
  questBannerFieldsForSurface,
} from "./questBannerFields";

/**
 * Parity fence. The campaign editor used to carry an inline tuple restating
 * every slot, so a slot added to the registry rendered nowhere and nothing
 * failed. These make that loud.
 */
describe("QUEST_BANNER_FIELDS", () => {
  it("given the media registry > then every slot has an editor field, in registry order", () => {
    expect(QUEST_BANNER_FIELDS.map((field) => field.slotKey)).toEqual(
      QUEST_MEDIA_SLOTS.map((slot) => slot.key),
    );
  });

  it("given a slot key > then the draft key is its camelCase form", () => {
    expect(
      Object.fromEntries(
        QUEST_BANNER_FIELDS.map((field) => [field.slotKey, field.draftKey]),
      ),
    ).toEqual({
      banner_en: "bannerEn",
      banner_th: "bannerTh",
      sub_banner_en: "subBannerEn",
      sub_banner_th: "subBannerTh",
      sub_banner_right_en: "subBannerRightEn",
      sub_banner_right_th: "subBannerRightTh",
      card_banner_en: "cardBannerEn",
      card_banner_th: "cardBannerTh",
    });
  });

  it("given the registry > then required-ness is carried through, not re-decided", () => {
    expect(
      QUEST_BANNER_FIELDS.filter((field) => field.required).map(
        (field) => field.slotKey,
      ),
    ).toEqual(
      QUEST_MEDIA_SLOTS.filter((slot) => slot.required).map((slot) => slot.key),
    );
    // The right-hand pair is the optional one; quests predating it render
    // without that card.
    expect(
      QUEST_BANNER_FIELDS.filter((field) => !field.required).map(
        (field) => field.slotKey,
      ),
    ).toEqual([
      "sub_banner_right_en",
      "sub_banner_right_th",
      // The quest card. Optional for the same reason: every quest that exists
      // predates the slot and falls back to its hero banner.
      "card_banner_en",
      "card_banner_th",
    ]);
  });

  it("given a surface > then it groups the pair that renders there", () => {
    expect(questBannerFieldsForSurface("hero").map((f) => f.slotKey)).toEqual([
      "banner_en",
      "banner_th",
    ]);
    expect(
      questBannerFieldsForSurface("howToEarn").map((f) => f.slotKey),
    ).toEqual(["sub_banner_en", "sub_banner_th"]);
    expect(questBannerFieldsForSurface("promo").map((f) => f.slotKey)).toEqual([
      "sub_banner_right_en",
      "sub_banner_right_th",
    ]);
    expect(questBannerFieldsForSurface("card").map((f) => f.slotKey)).toEqual([
      "card_banner_en",
      "card_banner_th",
    ]);
  });

  it("given every field > then each surface pair is complete, so no slot is orphaned", () => {
    const grouped = (["hero", "howToEarn", "promo", "card"] as const).flatMap(
      (surface) => questBannerFieldsForSurface(surface),
    );
    expect(grouped).toHaveLength(QUEST_BANNER_FIELDS.length);
  });
});
