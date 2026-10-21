import { createElement } from "react";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  mapBackendTopBrands,
  type TopBrandsPayload,
} from "@mobile/account/topBrandResource";
import { BrandCard } from "@mobile/components/BrandCard";
import { translateCopy } from "@mobile/i18n/messages";

/*
 * #3129 — founder decision (2026-10-21): the API's rate labels follow the
 * app's member-rate rule. A shop with no member rate now comes back from
 * GET /offer/top-brands and GET /offer/landing-rails with `cashback: ""`
 * (it used to be the partner's rate x 70%). The card must then show a
 * no-figure state with existing copy, "Earn cashback": never a bare
 * "Cashback up to", never "0%", never "undefined".
 */

const TOP_BRANDS_PAYLOAD: TopBrandsPayload = {
  dataMobile: [
    {
      _id: "68345f00aa11bb22cc33dd01",
      offer_id: 1,
      brand: "Partner Only",
      cashback: "",
    },
    {
      _id: "68345f00aa11bb22cc33dd02",
      offer_id: 2,
      brand: "Member Rows",
      cashback: "6.66%",
    },
    {
      _id: "68345f00aa11bb22cc33dd03",
      offer_id: 3,
      brand: "Fixed Amount",
      cashback: "USD 17.64",
    },
  ],
};

function topBrandCards() {
  return mapBackendTopBrands(TOP_BRANDS_PAYLOAD, "TH", undefined, "mobile");
}

function renderLarge(card: ReturnType<typeof topBrandCards>[number]) {
  // TopBrandSection spreads the mapped card into a size "L" BrandCard.
  return render(
    createElement(BrandCard, {
      ...card,
      cardHeight: 240,
      cardWidth: 160,
      size: "L",
    } as never),
  );
}

function renderCompact(cashback: string | null) {
  return render(
    createElement(BrandCard, {
      size: "S",
      brand: "Supersports",
      cashback,
      cardHeight: 176,
      cardWidth: 140,
    } as never),
  );
}

describe("BrandCard with no member rate (#3129)", () => {
  it("given a Top Brands card the API sent with no rate > then it says Earn cashback with no figure", () => {
    const card = topBrandCards().find(
      (entry) => entry.brand === "Partner Only",
    );
    expect(card?.cashback).toBe("");

    const { container } = renderLarge(card!);
    const text = container.textContent ?? "";

    expect(text).toContain("Partner Only");
    expect(text).toContain("Earn cashback");
    expect(text).not.toMatch(/Cashback up to|0%|undefined|null|—/);
  });

  it("given a Top Brands card with a member rate > then it still shows Cashback up to and the rate", () => {
    for (const [brand, rate] of [
      ["Member Rows", "6.66%"],
      ["Fixed Amount", "USD 17.64"],
    ] as const) {
      const card = topBrandCards().find((entry) => entry.brand === brand);
      const { container, unmount } = renderLarge(card!);
      const text = container.textContent ?? "";

      expect(text).toContain("Cashback up to");
      expect(text).toContain(rate);
      expect(text).not.toContain("Earn cashback");
      unmount();
    }
  });

  it.each([
    ["an empty label", ""],
    ["a blank label", "  "],
    ["the catalog's 0% sentinel", "0%"],
    ["a dash", "—"],
  ])(
    "given %s on a compact card > then Earn cashback and no figure",
    (_name, cashback) => {
      const { container } = renderCompact(cashback);
      const text = container.textContent ?? "";

      expect(text).toContain("Earn cashback");
      expect(text).not.toMatch(/Cashback up to|0%|undefined|—/);
    },
  );

  it("given null (a surface that leaves the rate out on purpose) > then no rate line at all, as before", () => {
    const { container } = renderCompact(null);
    const text = container.textContent ?? "";

    expect(text).not.toMatch(/Earn cashback|Cashback up to/);
  });

  it("the no-figure caption reuses the existing Earn cashback copy, already translated", () => {
    expect(translateCopy("Earn cashback", "th")).toBe("รับเงินคืน");
    expect(translateCopy("Earn cashback", "vi")).toBe("Nhận hoàn tiền");
  });
});
