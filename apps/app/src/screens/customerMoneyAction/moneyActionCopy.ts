/**
 * Withdraw form copy (English source strings; the render sites wrap them in tc()).
 *
 * GoGoCash 2.0 moved this out of CustomerMoneyActionScreen; here only the design
 * mix's Withdraw page (WithdrawGuide) reads it. The screen keeps its own identical
 * copy, which its source-parity tests pin, so change both together.
 */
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
  helpLines: [
    "Total is your lifetime confirmed cashback.",
    "Pending cashback is still being validated by the store.",
    "Withdrawn is what you have already cashed out.",
  ],
} as const;
