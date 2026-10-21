import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { memberCashbackRate } from "./memberCashbackRate";
import {
  formatOfferCashbackLabel,
  resolveTopBrandCashbackLabel,
} from "./offerDeeplink";

// The API's copy of the rule and the label it sends to the app. Admin code
// must not import the API package, so the parity check lives in this test
// only, and it loads the API files at run time from a computed path: a static
// import is type-checked by `next build`, and the admin image's build context
// has no apps/api (buildContextImports.test.ts).
const apiOfferDir = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../api/src/offer",
);
const { memberCashbackRate: apiMemberCashbackRate } = (await import(
  /* @vite-ignore */ resolve(apiOfferDir, "member-cashback-rate.ts")
)) as { memberCashbackRate: typeof memberCashbackRate };
const { resolveOfferCashbackLabel: apiCashbackLabel } = (await import(
  /* @vite-ignore */ resolve(apiOfferDir, "top-brand.contract.ts")
)) as { resolveOfferCashbackLabel: typeof formatOfferCashbackLabel };

/*
 * #3129 — founder decision (2026-10-21, "Option A"): rate labels show the
 * member rate only, and no member rate means no figure. The admin's rail
 * preview label must be exactly the label the API sends to the app for the
 * same offer, so an admin never previews a figure members will not see. This
 * corpus turns any drift between the two copies into a red build.
 */

const PARTNER = { commissions: [{ Commission: "13.37%" }] };

const PERCENT_ROWS = [
  { name: "Electronics", pay_in: "cashback", commission_info: "4.44" },
  { name: "Fashion", pay_in: "cashback", commission_info: "6.66" },
];

const FIXED_AMOUNT_ROWS = [
  { name: "1-month plan", pay_in: "cash", amount: 6.37, currency: "USD" },
  { name: "12-month plan", pay_in: "cash", amount: 17.64, currency: "USD" },
];

/** Rows as the admin's own offer form saves them (#516 mirrors `minimum`). */
const ADMIN_FORM_ROWS = [
  {
    name: "Groceries",
    pay_in: "cashback",
    commission_info: "2.1",
    minimum: "2.1",
    description: "Fresh food",
    deeplink: "https://app.gogocash.co/shop/abc",
  },
  { name: "Heading", is_tagline: true, commission_info: "" },
];

const CORPUS: ReadonlyArray<Record<string, unknown>> = [
  {},
  { ...PARTNER },
  { ...PARTNER, commission_store: 0 },
  { ...PARTNER, commission_store: null },
  { commissions: [{ Commission: "7.25" }] },
  { commissions: ["3% CPA", "7%"] },
  { commission_store: 5.6, ...PARTNER },
  { commission_store: 9.367, product_type: PERCENT_ROWS },
  { commission_store: 2.958 },
  { commission_store: 6.37 },
  { commission_store: "7" },
  { commission_store: "7%" },
  { commission_store: " 4.5 " },
  { commission_store: "0" },
  { commission_store: "0%" },
  { commission_store: "" },
  { commission_store: null },
  { commission_store: "n/a" },
  { commission_store: 150 },
  { commission_store: "0.49% - 2.45%" },
  { commission_store: "0.49% - 2.45" },
  { commission_store: 0, product_type: PERCENT_ROWS, ...PARTNER },
  { product_type: PERCENT_ROWS },
  { commission_store: 3, product_type: PERCENT_ROWS },
  { commission_store: 0, product_type: FIXED_AMOUNT_ROWS },
  { product_type: [...FIXED_AMOUNT_ROWS, ...PERCENT_ROWS] },
  { product_type: [{ pay_in: "cashback", minimum: "5" }] },
  { product_type: [{ pay_in: "cashback", commission_info: "3.339" }] },
  {
    product_type: [
      { is_tagline: true, pay_in: "cashback", commission_info: "40" },
      { pay_in: "cashback", commission_info: "2" },
    ],
  },
  {
    commission_store: 3,
    product_type: [{ pay_in: "cashback", commission_info: "0.49% - 2.45%" }],
  },
  { product_type: [{ pay_in: "cashback", commission_info: "0.49% - 2.45%" }] },
  {
    product_type: [
      { pay_in: "cashback", commission_info: "0.49% - 2.45%" },
      ...FIXED_AMOUNT_ROWS,
    ],
  },
  {
    product_type: [
      { pay_in: "cash", amount: 1500, currency: "thb" },
      { pay_in: "cash", amount: 50.999, currency: "THB" },
    ],
  },
  { product_type: [{ pay_in: "cash", amount: "50.999", currency: "THB" }] },
  { product_type: [{ pay_in: "cash", amount: 9.1, currency: "EUR" }] },
  { product_type: [{ pay_in: "cash", amount: 9.1 }] },
  { product_type: [{ pay_in: "cash", amount: 0, currency: "USD" }] },
  { product_type: [{ pay_in: "cash", amount: 0.001, currency: "USD" }] },
  {
    product_type: [
      { pay_in: "cash", amount: 6, currency: "USD" },
      { pay_in: "cash", amount: 500, currency: "THB" },
      { pay_in: "cash", amount: 9, currency: "USD" },
    ],
  },
  { commission_store: 0, product_type: ADMIN_FORM_ROWS, ...PARTNER },
  { commission_store: null, product_type: ADMIN_FORM_ROWS },
  { product_type: [] },
  { product_type: null },
  { product_type: "not rows" },
];

type AdminOffer = Parameters<typeof formatOfferCashbackLabel>[0];

describe("admin member-rate rule matches the API's (#3129)", () => {
  it("compares against the API's own functions, not the admin's", () => {
    expect(typeof apiMemberCashbackRate).toBe("function");
    expect(typeof apiCashbackLabel).toBe("function");
    expect(apiMemberCashbackRate).not.toBe(memberCashbackRate);
    expect(apiCashbackLabel).not.toBe(formatOfferCashbackLabel);
  });

  it.each(CORPUS.map((offer) => [JSON.stringify(offer), offer] as const))(
    "given %s > then the admin previews exactly the label the API sends",
    (_label, offer) => {
      const api = apiCashbackLabel(offer as AdminOffer);
      expect(formatOfferCashbackLabel(offer as AdminOffer)).toBe(api);
      expect(resolveTopBrandCashbackLabel(offer as AdminOffer, "")).toBe(api);
      expect(memberCashbackRate(offer)).toBe(apiMemberCashbackRate(offer));
    },
  );

  it("given no offer > then both show no figure", () => {
    expect(formatOfferCashbackLabel(null)).toBe(apiCashbackLabel(null));
    expect(formatOfferCashbackLabel(undefined)).toBe(
      apiCashbackLabel(undefined),
    );
  });

  it("the corpus covers a percent, a fixed amount and no figure", () => {
    const shown = CORPUS.map((offer) =>
      formatOfferCashbackLabel(offer as AdminOffer),
    );
    expect(shown).toContain("");
    expect(shown).toContain("6.66%");
    expect(shown).toContain("USD 17.64");
    expect(shown).toContain("THB 1,500");
  });
});
