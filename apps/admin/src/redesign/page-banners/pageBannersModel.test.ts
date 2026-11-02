import { describe, expect, it } from "vitest";

import type { BannerData } from "@/types/banner";

import {
  buildPageBannerRows,
  pageBannerOpensLabel,
  pageBannerStatusWords,
} from "./pageBannersModel";

describe("pageBannersModel", () => {
  it("maps shared slot statuses to board words", () => {
    expect(pageBannerStatusWords("Active")).toBe("Showing");
    expect(pageBannerStatusWords("Scheduled")).toBe("Starts later");
    expect(pageBannerStatusWords("Empty")).toBe("Empty slot");
    expect(pageBannerStatusWords("Needs image")).toBe("Needs a picture");
    expect(pageBannerStatusWords("Disabled")).toBe("Off");
    expect(pageBannerStatusWords("Ended")).toBe("Ended");
  });

  it("names where a banner opens", () => {
    expect(pageBannerOpensLabel("", "external")).toBe("—");
    expect(pageBannerOpensLabel("https://example.com", "external")).toBe(
      "https://example.com",
    );
    expect(pageBannerOpensLabel("quest", "app")).toMatch(/quest/i);
  });

  it("builds nine rows across the three customer pages", () => {
    const data: BannerData = {
      image_1: "uploads/banner-1.png",
      link_1: "https://gogocash.co",
      link_kind_1: "external",
      enabled_1: true,
      start_date_1: "",
      end_date_1: "",
    } as BannerData;
    const rows = buildPageBannerRows({
      "all-brands": data,
      "all-shops": undefined,
      "product-discovery": undefined,
    });
    expect(rows).toHaveLength(9);
    expect(rows[0]?.pageLabel).toBe("All Brands");
    expect(rows[0]?.status).toBe("Showing");
    expect(rows[0]?.opens).toBe("https://gogocash.co");
    expect(rows[3]?.pageLabel).toBe("All Shops");
    expect(rows[3]?.status).toBe("Empty slot");
  });
});
