import {
  SEEDED_COUNTRIES,
  countryByIso2,
  parseIso2,
  type CountryRecord,
} from "@gogocash/contracts";

/** Withdraw form copy (English source strings; the render sites wrap them in tc()). */
export const withdrawCopy = {
  screenTitle: "Withdraw",
  cardHeading: "Withdraw your Cashback",
  amountLabel: "Enter Amount to Withdraw",
  availableLabel: "Available Amount",
  // Said the moment the amount becomes unusable, not after the customer
  // presses Withdraw and is bounced.
  amountAboveBalanceLabel: "You only have {amount} THB available",
  amountBelowMinimumLabel: "The minimum withdrawal is {amount} THB",
  methodLabel: "Withdrawal Method",
  bankTransfer: "Bank Transfer",
  bankPlaceholder: "Select your bank",
  minWithdrawLabel: "Minimum withdrawal",
  manageMethod: "Manage Method",
  totalLabel: "Total Withdrawal Amount",
  activeBalanceLabel: "Active Balance",
  feeLabel: "Withdraw fee",
  couponLabel: "Coupon code",
  couponPlaceholder: "Enter coupon code",
  couponApply: "Apply",
  couponRemove: "Remove",
  couponDiscountLabel: "Coupon discount",
  remainingLabel: "Remaining cashback",
  receiveLabel: "You will receive",
  myCashbackToggleLabel: "Withdraw from MyCashback",
  myCashbackSummaryLabel: "MyCashback amount",
  myCashbackEarnHint:
    "Earn available GoGoCash cashback first (min 50 THB available, withdraw at least 25 THB GGC + 25 THB MyCashback).",
  gogocashAmountLabel: "GoGoCash amount",
  withdrawCta: "Withdraw",
  helpAria: "Explain total, pending, and withdrawn cashback",
  // #2998: a market with no payout rail on this build (a crypto-only market on
  // a Solana dApp Store build). Thai and Vietnamese are newly composed: FLAGGED
  // for native review.
  unavailableTitle: "Withdrawals unavailable",
  unavailableBodyMarket:
    "Withdrawals for your country ({market}) aren't available in this version of GoGoCash.",
  unavailableBody:
    "Withdrawals for your country aren't available in this version of GoGoCash.",
  helpLines: [
    "Total is your lifetime confirmed cashback.",
    "Pending cashback is still being validated by the store.",
    "Withdrawn is what you have already cashed out.",
  ],
} as const;

/**
 * The member's market as the registry names it (English, a `tc()` key), for
 * the withdrawals-unavailable state. An empty registry means "not loaded", so
 * the compiled seeds answer; an unknown market gets null and the generic line.
 */
export function payoutUnavailableMarketName(
  market: string | undefined,
  countries: readonly CountryRecord[],
): string | null {
  const iso2 = parseIso2(market);
  if (!iso2) return null;
  const registry = countries.length > 0 ? countries : SEEDED_COUNTRIES;
  return countryByIso2(iso2, registry)?.name ?? null;
}

export function formatThb(value: number): string {
  return value.toLocaleString("en-US", {
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  });
}
