import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Linking, Text } from "react-native";

const { trackPromotionSelect } = vi.hoisted(() => ({
  trackPromotionSelect: vi.fn(),
}));

vi.mock("@mobile/analytics/events", () => ({ trackPromotionSelect }));

import type { HomeHeroBanner } from "@mobile/account/homeBannerResource";
import { HeroBannerLink } from "@mobile/screens/home/HeroBannerLink";

function renderBanner(href: string) {
  const banner: HomeHeroBanner = {
    href,
    id: "partner-promo",
    linkKind: "external",
    placement: "main",
  };
  render(
    createElement(HeroBannerLink, {
      banner,
      children: createElement(Text, null, "Partner promo"),
      style: undefined,
    }),
  );
}

describe("HeroBannerLink external destinations", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    trackPromotionSelect.mockClear();
  });

  it("external banner > given a plain-http partner url > then the browser opens the https url", () => {
    const openUrl = vi.spyOn(Linking, "openURL").mockResolvedValue(true);
    renderBanner("http://partner.example/promo?utm_campaign=home");

    fireEvent.click(screen.getByRole("link"));

    expect(trackPromotionSelect).toHaveBeenCalledTimes(1);
    expect(openUrl).toHaveBeenCalledWith(
      "https://partner.example/promo?utm_campaign=home",
    );
  });

  it("external banner > given an https partner url > then it opens unchanged", () => {
    const openUrl = vi.spyOn(Linking, "openURL").mockResolvedValue(true);
    renderBanner("https://partner.example/promo");

    fireEvent.click(screen.getByRole("link"));

    expect(openUrl).toHaveBeenCalledWith("https://partner.example/promo");
  });

  it("external banner > given a url carrying credentials > then nothing opens", () => {
    const openUrl = vi.spyOn(Linking, "openURL").mockResolvedValue(true);
    renderBanner("https://user:pw@partner.example/promo");

    expect(screen.queryByRole("link")).toBeNull();
    fireEvent.click(screen.getByText("Partner promo"));

    expect(openUrl).not.toHaveBeenCalled();
  });
});
