import { describe, expect, it } from "vitest";

import {
  FIXTURE_HOME_BANNER_1A,
  HOME_BANNER_FIXTURE_NOW,
} from "./homeBannerFixtures";
import {
  homeBannerOpensLabel,
  homeBannerOpensMode,
  homeBannerSlotRows,
  homeBannerStatusLabel,
} from "./homeBannerModel";

describe("homeBannerModel", () => {
  it("maps contract statuses to board words", () => {
    expect(homeBannerStatusLabel("Active")).toBe("Showing");
    expect(homeBannerStatusLabel("Scheduled")).toBe("Starts later");
    expect(homeBannerStatusLabel("Empty")).toBe("Empty slot");
    expect(homeBannerStatusLabel("Needs image")).toBe("Needs a picture");
    expect(homeBannerStatusLabel("Disabled")).toBe("Off");
    expect(homeBannerStatusLabel("Ended")).toBe("Ended");
  });

  it("reads opens mode from link kind and shop key", () => {
    expect(homeBannerOpensMode("https://x.test", "external")).toBe("external");
    expect(homeBannerOpensMode("quest", "app")).toBe("app");
    expect(homeBannerOpensMode("shop:abc", "app")).toBe("brand");
  });

  it("labels destinations for the list", () => {
    expect(homeBannerOpensLabel("quest", "app")).toBe("Quest");
    expect(homeBannerOpensLabel("shop:offer-1", "app")).toBe(
      "Specific brand · offer-1",
    );
    expect(homeBannerOpensLabel("https://example.com", "external")).toBe(
      "https://example.com",
    );
  });

  it("builds five home rows with board status words (1A fixture)", () => {
    const rows = homeBannerSlotRows(
      FIXTURE_HOME_BANNER_1A,
      HOME_BANNER_FIXTURE_NOW,
    );
    expect(rows).toHaveLength(5);
    expect(rows.map((row) => row.status)).toEqual([
      "Showing",
      "Starts later",
      "Empty slot",
      "Needs a picture",
      "Off",
    ]);
    expect(rows.filter((row) => row.outlined).map((row) => row.slot)).toEqual([
      1, 2, 5,
    ]);
  });
});
