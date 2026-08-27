import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  COMPARE_KIT_SLUGS,
  compareKitHasFlightRow,
  compareKitMintUrls,
  getCompareKit,
  listCompareKits,
} from "@mobile/screens/compare/kitCatalog";
import { compareCopy } from "@mobile/screens/compareCopy";

const ALLOWED_HOST_NEEDLES = [
  "shopee.co.th",
  "lazada.co.th",
  "klook.com",
  "trip.com",
  "agoda.com",
];

describe("Compare P1 kit catalog (#2122)", () => {
  it("lists exactly the eight locked kits", () => {
    expect([...COMPARE_KIT_SLUGS]).toEqual([
      "seoul-5d-summer",
      "osaka-4d",
      "singapore-3d",
      "bali-4d",
      "phuket-3d",
      "chiangmai-3d",
      "pattaya-2d",
      "bangkok-weekend",
    ]);
    expect(listCompareKits().map((kit) => kit.slug)).toEqual([...COMPARE_KIT_SLUGS]);
  });

  it("every kit covers leave-home through return-home", () => {
    for (const kit of listCompareKits()) {
      expect(kit.rows.some((row) => row.kind === "leave_home"), kit.slug).toBe(true);
      expect(kit.rows.some((row) => row.kind === "return_home"), kit.slug).toBe(true);
      expect(kit.rows.some((row) => row.kind === "packing"), kit.slug).toBe(true);
    }
  });

  it("omits flight rows on Pattaya and Bangkok weekend", () => {
    expect(compareKitHasFlightRow(getCompareKit("pattaya-2d")!)).toBe(false);
    expect(compareKitHasFlightRow(getCompareKit("bangkok-weekend")!)).toBe(false);
    expect(compareKitHasFlightRow(getCompareKit("seoul-5d-summer")!)).toBe(true);
  });

  it("does not attach a mint URL to Osaka USJ/Disney/JR", () => {
    const osaka = getCompareKit("osaka-4d")!;
    const exclusions = osaka.rows.filter((row) => row.kind === "exclusion");
    expect(exclusions.length).toBeGreaterThan(0);
    expect(exclusions.every((row) => row.url == null)).toBe(true);
    expect(osaka.rows.some((row) => /usj|disney|\bjr\b/i.test(row.title))).toBe(true);
  });

  it("only mints https URLs on GoLink-allowlisted hosts — never Involve links", () => {
    for (const kit of listCompareKits()) {
      for (const url of compareKitMintUrls(kit)) {
        expect(url.startsWith("https://"), url).toBe(true);
        expect(url.includes("involve.asia"), url).toBe(false);
        expect(
          ALLOWED_HOST_NEEDLES.some((host) => url.includes(host)),
          url,
        ).toBe(true);
      }
    }
  });

  it("unknown slugs do not invent a ninth city", () => {
    expect(getCompareKit("tokyo-5d")).toBeNull();
    expect(getCompareKit("paris-4d")).toBeNull();
  });
});

describe("Compare P1 overlay copy", () => {
  it("translates hub and kit playbook strings to Thai and Vietnamese", () => {
    const english = new Set<string>([
      compareCopy.kitsHeading,
      compareCopy.openKit,
      compareCopy.noMint,
      compareCopy.shareKit,
      compareCopy.packingHeading,
    ]);
    for (const kit of listCompareKits()) {
      english.add(kit.title);
      english.add(kit.subtitle);
      for (const item of kit.rows) {
        english.add(item.window);
        english.add(item.title);
      }
    }
    for (const value of english) {
      expect(translateCopy(value, "th"), value).not.toBe(value);
      expect(translateCopy(value, "vi"), value).not.toBe(value);
    }
  });
});
