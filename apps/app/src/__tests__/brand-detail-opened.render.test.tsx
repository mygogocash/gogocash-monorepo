import { createElement, type ComponentProps } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BrandCard } from "@mobile/components/BrandCard";
import {
  registerAnalyticsAdapter,
  resetAnalyticsSessionId,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import {
  writeGranularConsent,
  _resetConsentCacheForTesting,
} from "@mobile/pdpa/cookieConsentStorage";
import { scannableAnalyticsPayload } from "../test-support/analyticsPayloadScan";

const capture = vi.fn();

describe("BrandCard brand-detail navigation boundary (#1500)", () => {
  beforeEach(async () => {
    capture.mockReset();
    _resetConsentCacheForTesting();
    resetAnalyticsSessionId();
    unregisterAnalyticsAdapter("PH");
    await writeGranularConsent({ product_analytics: true });
    registerAnalyticsAdapter({
      name: "PH",
      track: (event, props) => capture(event, props),
    });
  });

  afterEach(() => {
    unregisterAnalyticsAdapter("PH");
  });

  function renderCard(extra: Record<string, unknown> = {}) {
    return render(
      createElement(BrandCard, {
        brand: "Shopee",
        brandDetailSourceSection: "home",
        cardHeight: 176,
        cardWidth: 140,
        cashback: "0.29%",
        href: "/shop/offer-shopee",
        size: "S",
        tint: "#EE4D2D",
        ...extra,
      } as ComponentProps<typeof BrandCard>),
    );
  }

  it("emits exactly once when the link-backed card is pressed", () => {
    renderCard();

    fireEvent.click(screen.getByRole("button", { name: "Shopee" }));

    expect(
      capture.mock.calls.filter(([event]) => event === "brand_detail_opened"),
    ).toHaveLength(1);
  });

  it("emits zero brand-detail events when only the favorite heart is pressed", () => {
    renderCard({ showFavoriteHeart: true });

    fireEvent.click(screen.getByRole("button", { name: /Save brand: Shopee/ }));

    expect(
      capture.mock.calls.filter(([event]) => event === "brand_detail_opened"),
    ).toHaveLength(0);
  });

  it("keeps an Xtra card link-backed and never emits the Xtra shop id", () => {
    renderCard({
      brandDetailSourceSection: "xtra",
      href: "/shop/offer-shopee?xtra=1&xtraShopId=9988",
    });
    const card = screen.getByRole("button", { name: "Shopee" });

    expect(card.getAttribute("href")).toBe(
      "/shop/offer-shopee?xtra=1&xtraShopId=9988",
    );
    fireEvent.click(card);

    const opened = capture.mock.calls.find(
      ([event]) => event === "brand_detail_opened",
    );
    expect(opened?.[1]).toMatchObject({
      brand_id: "offer-shopee",
      source_section: "xtra",
    });
    // #1847 — scan everything EXCEPT the ids the bus mints from Math.random()
    // and Date.now(). One of them containing "9988" by chance failed this guard
    // on an unrelated branch; the ids cannot carry a shop id, so nothing is lost.
    expect(scannableAnalyticsPayload(opened?.[1])).not.toContain("9988");
  });
});
