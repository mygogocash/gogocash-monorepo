import { describe, expect, it } from "vitest";
import {
  brandSectionSaveBlockedMessage,
  isBrandSectionDirty,
  type BrandSectionEditValues,
} from "./brandSectionEdit";
import { DEFAULT_OFFER_DISPLAY_TAGS } from "@/types/api";

const baseSnapshot: BrandSectionEditValues = {
  offer_name_display: "Shopee",
  lookup_value: "shopee_th",
  disabled: false,
  extra_store: true,
  offer_display_tags: { ...DEFAULT_OFFER_DISPLAY_TAGS },
  syncLookup: false,
};

describe("isBrandSectionDirty", () => {
  it("isBrandSectionDirty > given null snapshot > then false", () => {
    expect(isBrandSectionDirty(baseSnapshot, null)).toBe(false);
  });

  it("isBrandSectionDirty > given unchanged values > then false", () => {
    expect(isBrandSectionDirty(baseSnapshot, { ...baseSnapshot })).toBe(false);
  });

  it("isBrandSectionDirty > given trimmed display name change > then true", () => {
    expect(
      isBrandSectionDirty(
        { ...baseSnapshot, offer_name_display: " Shopee TH " },
        baseSnapshot,
      ),
    ).toBe(true);
  });

  it("isBrandSectionDirty > given top brands toggle change > then true", () => {
    expect(
      isBrandSectionDirty(
        { ...baseSnapshot, extra_store: false },
        baseSnapshot,
      ),
    ).toBe(true);
  });

  // #503 PR-B — flipping the platform-brand flag marks the section dirty.
  it("isBrandSectionDirty > given platform toggle change > then true", () => {
    const snapshot = { ...baseSnapshot, is_platform: false };
    expect(
      isBrandSectionDirty({ ...snapshot, is_platform: true }, snapshot),
    ).toBe(true);
  });
});

describe("brandSectionSaveBlockedMessage", () => {
  it("brandSectionSaveBlockedMessage > given blank display name > then validation message", () => {
    expect(brandSectionSaveBlockedMessage("   ")).toBe(
      "Enter a display name for this offer before saving.",
    );
  });

  it("brandSectionSaveBlockedMessage > given display name > then null", () => {
    expect(brandSectionSaveBlockedMessage("Shopee")).toBeNull();
  });
});

// #2885 — a synced Involve draft can reach Brand Info → Edit with no name or
// lookup slug at all; opening Edit threw `reading 'trim'` and hid the only
// place a draft can be named and switched on.
describe("unnamed synced drafts", () => {
  const draft = {
    ...baseSnapshot,
    offer_name_display: undefined,
    lookup_value: undefined,
  } as unknown as BrandSectionEditValues;

  it("isBrandSectionDirty > given a draft with no name or slug > then compares without throwing", () => {
    expect(() => isBrandSectionDirty(draft, draft)).not.toThrow();
    expect(isBrandSectionDirty(draft, draft)).toBe(false);
    expect(
      isBrandSectionDirty({ ...draft, offer_name_display: "Big C" }, draft),
    ).toBe(true);
  });

  it("brandSectionSaveBlockedMessage > given no name at all > then asks for one instead of throwing", () => {
    expect(brandSectionSaveBlockedMessage(undefined as unknown as string)).toBe(
      "Enter a display name for this offer before saving.",
    );
  });
});
