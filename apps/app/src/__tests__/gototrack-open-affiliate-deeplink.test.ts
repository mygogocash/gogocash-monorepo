import { describe, expect, it, vi } from "vitest";

const { openURL, canOpenURL } = vi.hoisted(() => ({
  openURL: vi.fn(async () => undefined),
  canOpenURL: vi.fn(async () => true),
}));

vi.mock("react-native", () => ({
  Linking: { openURL, canOpenURL },
}));

import { openAffiliateDeeplink } from "@mobile/gototrack/openAffiliateDeeplink";

describe("openAffiliateDeeplink", () => {
  it("openAffiliateDeeplink > given https affiliate url > then opens via Linking", async () => {
    openURL.mockClear();
    canOpenURL.mockResolvedValueOnce(true);

    await openAffiliateDeeplink("https://track.gogocash.co/shopee");

    expect(canOpenURL).toHaveBeenCalledWith("https://track.gogocash.co/shopee");
    expect(openURL).toHaveBeenCalledWith("https://track.gogocash.co/shopee");
  });

  it("openAffiliateDeeplink > given canOpenURL false > then still attempts openURL", async () => {
    openURL.mockClear();
    canOpenURL.mockResolvedValueOnce(false);

    await openAffiliateDeeplink("https://involve.asia/r/123");

    expect(openURL).toHaveBeenCalledWith("https://involve.asia/r/123");
  });

  it("openAffiliateDeeplink > given empty url > then throws", async () => {
    await expect(openAffiliateDeeplink("  ")).rejects.toThrow("Missing affiliate link");
  });

  it("openAffiliateDeeplink > given a plain-http tracking url > then only the scheme is upgraded", async () => {
    openURL.mockClear();
    canOpenURL.mockClear();
    canOpenURL.mockResolvedValueOnce(true);

    await openAffiliateDeeplink(
      " http://invol.co/aff_m?offer_id=7&aff_id=9&aff_sub=evt_1 ",
    );

    const upgraded = "https://invol.co/aff_m?offer_id=7&aff_id=9&aff_sub=evt_1";
    expect(canOpenURL).toHaveBeenCalledWith(upgraded);
    expect(openURL).toHaveBeenCalledWith(upgraded);
  });

  it("openAffiliateDeeplink > given a merchant app scheme > then it is opened exactly as minted", async () => {
    openURL.mockClear();
    canOpenURL.mockResolvedValueOnce(true);

    await openAffiliateDeeplink("shopeeth://open?url=http%3A%2F%2Fshopee.co.th%2Fx");

    expect(openURL).toHaveBeenCalledWith(
      "shopeeth://open?url=http%3A%2F%2Fshopee.co.th%2Fx",
    );
  });

  it("openAffiliateDeeplink > given a web url carrying credentials > then it refuses to open", async () => {
    openURL.mockClear();

    await expect(
      openAffiliateDeeplink("https://user:pw@invol.co/aff_m?offer_id=7"),
    ).rejects.toThrow("Unsafe affiliate link");
    expect(openURL).not.toHaveBeenCalled();
  });
});
