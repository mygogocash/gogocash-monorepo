import { resolveProfileCurrency } from "@mobile/account/resolveProfileWalletAmount";

/**
 * #2625 — explain mixed THB/USD rows on the wallet feed.
 *
 * Ledger rows keep the network currency they arrived in (THB or USD). Summary
 * tiles already FX into the country base via list-check `totalTHB` /
 * `totalUSD`, but the transaction list still shows the raw currency — so a
 * Thailand member can see Pending in both THB and USD with no explanation.
 *
 * Payout currency follows country base: Thailand → THB; everywhere else → USD.
 * Foreign-currency pending cashback auto-converts into that base once the
 * conversion is approved, at the exchange rate then in effect.
 */

export type WalletBaseCurrency = "THB" | "USD";

export const WALLET_CURRENCY_FAQ_QUESTION =
  "Why do I see more than one currency in my wallet?";

export const WALLET_CURRENCY_FAQ_ANSWER =
  "Your payout currency follows your country: Thailand pays in THB; everywhere else pays in USD. Cashback recorded in another currency auto-converts to your payout currency once the conversion is approved, at the exchange rate then in effect.";

/** Full English strings so `tc()` can resolve Thai/Vietnamese by exact lookup. */
export const WALLET_CURRENCY_CONVERT_NOTICE_THB =
  "Cashback will auto-convert to THB for you once the conversion is approved, at the present exchange rate.";

export const WALLET_CURRENCY_CONVERT_NOTICE_USD =
  "Cashback will auto-convert to USD for you once the conversion is approved, at the present exchange rate.";

export function resolveWalletBaseCurrency(region: unknown): WalletBaseCurrency {
  return resolveProfileCurrency(region) === "USD" ? "USD" : "THB";
}

export function walletCurrencyConvertNoticeCopy(
  baseCurrency: WalletBaseCurrency,
): string {
  return baseCurrency === "USD"
    ? WALLET_CURRENCY_CONVERT_NOTICE_USD
    : WALLET_CURRENCY_CONVERT_NOTICE_THB;
}

/**
 * Show the notice when a pending earn row is denominated outside the member's
 * country base — the confusing mixed-currency case from #2625. Silent while
 * the feed is still loading so the banner cannot flash and retract.
 */
export function shouldShowWalletCurrencyConvertNotice(args: {
  baseCurrency: WalletBaseCurrency;
  rows: ReadonlyArray<{
    currency?: string;
    kind?: string;
    status?: string;
  }>;
  summaryBlocking: boolean;
}): boolean {
  if (args.summaryBlocking) {
    return false;
  }

  return args.rows.some((row) => {
    if (row.kind !== "earn") return false;
    if (row.status !== "pending") return false;
    const currency = String(row.currency ?? "")
      .trim()
      .toUpperCase();
    return currency.length > 0 && currency !== args.baseCurrency;
  });
}
