import { describe, expect, it, vi } from "vitest";

import { memberCashbackRate } from "@mobile/api/memberCashbackRate";
// The API's copy of the rule, imported by relative path (no build step). The
// API cannot import the app's module (React Native aliases), so the parity
// check lives on this side.
import { memberCashbackRate as apiMemberCashbackRate } from "../../../api/src/offer/member-cashback-rate";

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ apiUrl: "https://api-staging.gogocash.co" }),
}));

/*
 * #3129 — founder decision (2026-10-21): the API's rate labels (top brands,
 * landing rails, home feed, flash sale, GoGoTrack, share cards, GoGoCompare)
 * follow the same member-rate rule as the app. The API holds a line-for-line
 * port in `apps/api/src/offer/member-cashback-rate.ts`; this corpus turns any
 * drift between the two into a red build.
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

const CORPUS: ReadonlyArray<Record<string, unknown>> = [
  {},
  { ...PARTNER },
  { ...PARTNER, commission_store: 0 },
  { commissions: [{ Commission: "7.25" }] },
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
  { product_type: [] },
  { product_type: null },
];

describe("API member-rate rule matches the app's (#3129)", () => {
  it.each(CORPUS.map((offer) => [JSON.stringify(offer), offer] as const))(
    "given %s > then the API shows exactly what the app shows",
    (_label, offer) => {
      const app = memberCashbackRate(
        offer as Parameters<typeof memberCashbackRate>[0],
      );
      const api = apiMemberCashbackRate(
        offer as Parameters<typeof apiMemberCashbackRate>[0],
      );
      expect(api).toBe(app);
    },
  );

  it("the corpus covers both a figure and no figure", () => {
    const shown = CORPUS.map((offer) =>
      memberCashbackRate(offer as Parameters<typeof memberCashbackRate>[0]),
    );
    expect(shown).toContain(null);
    expect(shown).toContain("6.66%");
    expect(shown).toContain("USD 17.64");
  });
});
