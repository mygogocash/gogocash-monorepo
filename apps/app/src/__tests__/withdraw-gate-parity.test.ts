import { describe, expect, it } from "vitest";

import {
  isWithdrawAmountAboveAvailableBalance as apiAboveBalance,
  resolveWithdrawFeePreview as apiPreview,
} from "../../../api/src/withdraw/resolve-withdraw-fee";
import {
  isWithdrawAmountAboveAvailableBalance as appAboveBalance,
  localWithdrawFeePreview as appPreview,
} from "@mobile/withdraw/withdrawFeePreview";

/**
 * The withdrawal balance gate runs twice: the API refuses the request, and the
 * app mirrors it so the form can say why before anything is sent. #3106
 * (founder approval 2026-10-21) made both cut a THB balance instead of
 * rounding it, so a member can withdraw at most the balance they are shown.
 *
 * This suite is the guard that the two copies agree on the most a member can
 * withdraw for the same balance. A divergence means the app approves an amount
 * the server refuses, or blocks one the server would pay. Add a case here
 * whenever either gate changes.
 */
const ONE_MINOR = { THB: 0.01, USDC: 0.000001 } as const;

const CASES: Array<{
  balance: number;
  currency: keyof typeof ONE_MINOR;
  max: number;
}> = [
  { balance: 10.555, currency: "THB", max: 10.55 },
  { balance: 10.55, currency: "THB", max: 10.55 },
  { balance: 10.559, currency: "THB", max: 10.55 },
  { balance: 0.005, currency: "THB", max: 0 },
  { balance: 49.999, currency: "THB", max: 49.99 },
  { balance: 70.555, currency: "THB", max: 70.55 },
  { balance: 88.386, currency: "THB", max: 88.38 },
  { balance: 0.1 + 0.2, currency: "THB", max: 0.3 },
  { balance: 6.37, currency: "THB", max: 6.37 },
  { balance: 1000, currency: "THB", max: 1000 },
  { balance: 1234567.891, currency: "THB", max: 1234567.89 },
  // Token lanes keep the exact six-decimal comparison.
  { balance: 1.0000009, currency: "USDC", max: 1.000001 },
  { balance: 10.555, currency: "USDC", max: 10.555 },
  { balance: 12345.000007, currency: "USDC", max: 12345.000007 },
  { balance: 4096.19, currency: "USDC", max: 4096.19 },
];

describe("withdrawal balance gate parity (API and app, #3106)", () => {
  for (const { balance, currency, max } of CASES) {
    it(`given ${balance} ${currency} > then both allow at most ${max}`, () => {
      const over = max + ONE_MINOR[currency];
      const api = (amount: number) =>
        apiAboveBalance({ amount, availableBalance: balance, currency });
      const app = (amount: number) =>
        appAboveBalance(amount, balance, currency);

      expect([api(max), app(max)]).toEqual([false, false]);
      expect([api(over), app(over)]).toEqual([true, true]);
    });
  }

  const THB_QUOTES = CASES.filter(
    (row) => row.currency === "THB" && row.max >= 20,
  );
  for (const { balance, max } of THB_QUOTES) {
    it(`given ${balance} THB and a 20 THB fee > then both quote the full ${max} the same way`, () => {
      const api = apiPreview({
        feeRate: { fee_withdraw_thb: 20, minimum_withdraw_thb: 0 },
        amount: max,
        availableBalance: balance,
        currency: "THB",
        method: "bank_transfer",
      });
      const app = appPreview({
        amount: max,
        availableBalance: balance,
        baseFee: 20,
        minWithdraw: 0,
      });

      expect(api.ok).toBe(true);
      expect("ok" in app).toBe(false);
      const pick = (quote: Record<string, unknown>) => ({
        available_balance: quote.available_balance,
        final_fee: quote.final_fee,
        you_will_receive: quote.you_will_receive,
        remaining_cashback: quote.remaining_cashback,
      });
      expect(pick(app as Record<string, unknown>)).toEqual(
        pick(api as Record<string, unknown>),
      );
      expect(pick(api as Record<string, unknown>).available_balance).toBe(max);
    });
  }
});
