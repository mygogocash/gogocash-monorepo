import { describe, expect, it } from "vitest";

import { mapExploreDealsToCards } from "@mobile/account/exploreDealsResource";

describe("mapExploreDealsToCards (#503 platform products rail)", () => {
  it("maps campaign rows into the BrandDirectoryStore shape, routing to the parent platform offer", () => {
    const cards = mapExploreDealsToCards({
      data: [
        {
          campaignBannerId: 77,
          campaignName: "Mega Sale Voucher",
          offerName: "Shopee",
          bannerImageUrl: "https://cf/deal.jpg",
          trackingLink: "https://invl.me/deal",
          offerId: "offer-shopee",
        },
      ],
    });
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      brand: "Mega Sale Voucher",
      cashback: "",
      href: "/shop/offer-shopee",
      id: "deal-77",
      isXtra: true,
      logoUri: "https://cf/deal.jpg",
    });
  });

  it("prefers campaignName, falls back to offerName, then to the affiliate link when no parent offer", () => {
    const [card] = mapExploreDealsToCards({
      data: [
        {
          campaignBannerId: 9,
          offerName: "Lazada Deal",
          trackingLink: "https://invl.me/lz",
          offerId: null,
        },
      ],
    });
    expect(card.brand).toBe("Lazada Deal");
    expect(card.href).toBe("https://invl.me/lz");
  });

  it("skips rows with no name or no usable href; empty/null payload -> []", () => {
    expect(mapExploreDealsToCards(null)).toEqual([]);
    expect(mapExploreDealsToCards({ data: [] })).toEqual([]);
    const cards = mapExploreDealsToCards({
      data: [
        { campaignBannerId: 1, offerId: "x" }, // no name
        { campaignBannerId: 2, campaignName: "No Href" }, // no offerId + no trackingLink
      ],
    });
    expect(cards).toEqual([]);
  });
});
