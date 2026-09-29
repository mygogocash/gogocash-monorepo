/**
 * Country-filter mapping for Brands Management.
 *
 * Extracted verbatim from the former `data/mockPendingOffers.ts`. It was never
 * mock data — `lib/mockApiCore.ts` uses it to serve real country filtering — so it
 * outlived the fixtures it happened to share a file with.
 */

/** Maps Brands Management country dropdown values to ISO codes in `Offer.countries`. */
export const COUNTRY_FILTER_TO_CODES: Record<string, string[]> = {
  Thailand: ["TH"],
  Indonesia: ["ID"],
  Vietnam: ["VN"],
  Philippines: ["PH"],
  India: ["IN"],
  Malaysia: ["MY"],
  Brazil: ["BR"],
  "United States of America": ["US"],
  "United Kingdom": ["GB"],
  Singapore: ["SG"],
  Myanmar: ["MM"],
};
