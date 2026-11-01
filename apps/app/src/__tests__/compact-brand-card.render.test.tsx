import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { BrandCard } from "@mobile/components/BrandCard";

// #496 — compact (size="S") cards should carry the same affordances as the large card.
// The heart already existed; the offer/tag chip did not, and the S prop union had no
// `label`/`showGrabCoupon` to pass one.
//
// Scope note: compact cards no longer appear on home (that moved to size="L" and
// home-design-parity actively forbids size="S" there). They survive on five screens —
// Shop detail, Category detail, Favorites, Search suggestions, Explore-other-shops.
function renderCompact(extra: Record<string, unknown> = {}) {
  return render(
    createElement(BrandCard, {
      size: "S",
      brand: "Supersports",
      cashback: "4.1%",
      cardHeight: 176,
      cardWidth: 140,
      ...extra,
    } as never),
  );
}

describe("compact BrandCard (#496)", () => {
  it("given a coupon label > then the compact card renders the same tag chip as the large card", () => {
    renderCompact({ label: "Grab Coupon", showGrabCoupon: true });

    expect(screen.getByText("Grab Coupon")).toBeTruthy();
  });

  it("given no coupon label > then no chip is rendered", () => {
    renderCompact();

    expect(screen.queryByText("Grab Coupon")).toBeNull();
    expect(screen.getByText("Cashback up to")).toBeTruthy();
  });

  it("given a surface-specific caption > then it overrides the shared default", () => {
    // #1090 made "Cashback up to" the shared default (it used to be the search
    // screen's override against a "Cashback upto" default), so this needs a
    // genuinely different string to prove the override path still works.
    renderCompact({ cashbackCaption: "Cashback rate" });

    expect(screen.getByText("Cashback rate")).toBeTruthy();
    expect(screen.queryByText("Cashback up to")).toBeNull();
  });

  it("given the favorite heart is requested > then it renders alongside the chip", () => {
    renderCompact({ label: "Grab Coupon", showGrabCoupon: true, showFavoriteHeart: true });

    expect(screen.getByText("Grab Coupon")).toBeTruthy();
    expect(screen.getByLabelText(/Save brand: Supersports/)).toBeTruthy();
  });

  it("given the favorite heart > then it is not a button nested inside the card button", () => {
    const { container } = renderCompact({ showFavoriteHeart: true });
    const nested = container.querySelector("button button");
    expect(nested).toBeNull();
  });

  // #3885 — Platform / Top brand tags under the name; nothing when flags are off.
  it("given isPlatform and isTopBrand on > then renders both Brand info tags", () => {
    renderCompact({ isPlatform: true, isTopBrand: true });

    expect(screen.getByTestId("brand-card-platform-brand-tag").textContent).toBe(
      "Platform brand",
    );
    expect(screen.getByTestId("brand-card-top-brand-tag").textContent).toBe(
      "Top brand",
    );
  });

  it("given Brand info flags off > then invents no Platform or Top brand tag", () => {
    renderCompact();

    expect(screen.queryByTestId("brand-card-platform-brand-tag")).toBeNull();
    expect(screen.queryByTestId("brand-card-top-brand-tag")).toBeNull();
  });
});
