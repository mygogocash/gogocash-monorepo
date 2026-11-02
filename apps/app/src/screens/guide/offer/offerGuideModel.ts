import type { MyOfferRow } from "@mobile/api/offersMapper";

/** Fixtures-only demo rows. Live mode must never show these (#3673). */
export const MY_OFFER_FIXTURE_ROWS: readonly MyOfferRow[] = [
  {
    createdAt: "28 Mar 2026",
    deeplink: "https://gogoca.sh/offer/agoda-summer",
    id: "row-1",
    offer_id: "OFFER-1024",
    offer_name: "Agoda Summer Cashback",
    shareRestricted: false,
  },
  {
    createdAt: "22 Mar 2026",
    deeplink: "https://gogoca.sh/offer/shopee-daily",
    id: "row-2",
    offer_id: "OFFER-1008",
    offer_name: "Shopee Daily Deal",
    shareRestricted: false,
  },
];
