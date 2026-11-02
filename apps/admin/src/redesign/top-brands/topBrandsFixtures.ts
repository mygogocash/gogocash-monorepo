/**
 * Drawn-state fixtures for Top brands (#4218): 1A–1F.
 */

import type { Offer, TopBrandsAdminResponse } from "@/types/api";

function offer(
  id: string,
  name: string,
  opts: { disabled?: boolean; status?: string } = {},
): Offer {
  return {
    _id: id,
    offer_name: name,
    offer_name_display: name,
    logo_desktop: `https://cdn.example/${id}.png`,
    logo_mobile: `https://cdn.example/${id}-m.png`,
    disabled: opts.disabled ?? false,
    status: opts.status ?? "approved",
    countries: "TH",
    categories: "Shopping",
  } as Offer;
}

export const FIXTURE_OFFERS: Offer[] = [
  offer("o-shopee", "Shopee TH"),
  offer("o-lazada", "Lazada TH"),
  offer("o-banana", "Banana Store"),
  offer("o-quiet", "Quiet Brand", { disabled: true }),
  offer("o-extra", "Extra Mart"),
];

export const FIXTURE_TOP_BRANDS_1A: TopBrandsAdminResponse = {
  order: ["o-shopee", "o-lazada", "o-banana"],
  orderDesktop: ["o-shopee", "o-lazada", "o-banana"],
  orderMobile: ["o-shopee", "o-lazada", "o-banana"],
  brands: [
    { offerId: "o-shopee", cashback: "Up to 5%" },
    { offerId: "o-lazada", cashback: "3%" },
    { offerId: "o-banana", cashback: "2%" },
  ],
  brandsDesktop: [
    { offerId: "o-shopee", cashback: "Up to 5%" },
    { offerId: "o-lazada", cashback: "3%" },
    { offerId: "o-banana", cashback: "2%" },
  ],
  brandsMobile: [
    { offerId: "o-shopee", cashback: "Up to 5%" },
    { offerId: "o-lazada", cashback: "3%" },
    { offerId: "o-banana", cashback: "2%" },
  ],
  items: FIXTURE_OFFERS.slice(0, 3),
  maxBrands: 30,
};

export const FIXTURE_TOP_BRANDS_EMPTY: TopBrandsAdminResponse = {
  order: [],
  orderDesktop: [],
  orderMobile: [],
  brands: [],
  brandsDesktop: [],
  brandsMobile: [],
  items: [],
  maxBrands: 30,
};

/** Full list of 30 for board 1D. */
export const FIXTURE_TOP_BRANDS_FULL: TopBrandsAdminResponse = (() => {
  const items = Array.from({ length: 30 }, (_, index) =>
    offer(`o-full-${index + 1}`, `Brand ${index + 1}`),
  );
  const order = items.map((item) => item._id);
  const brands = order.map((offerId) => ({ offerId, cashback: "1%" }));
  return {
    order,
    orderDesktop: order,
    orderMobile: order,
    brands,
    brandsDesktop: brands,
    brandsMobile: brands,
    items,
    maxBrands: 30,
  };
})();
