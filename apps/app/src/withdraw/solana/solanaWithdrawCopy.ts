import type { SolanaWithdrawErrorKind } from "./solanaWithdrawMachine";

/**
 * English source copy for the Solana USDC withdraw surface (#2997). `tc()` is
 * keyed by these exact strings (gogocash-i18n): Thai and Vietnamese live in
 * `mobile-overlay.{th,vi}.json`. Rewording a line here deletes its
 * translation unless the overlay changes in the same edit.
 *
 * Placeholders are filled after the lookup: `tc(line, { amount })`.
 */
export const solanaWithdrawCopy = {
  methodLabel: "Solana wallet (USDC)",
  historyDestination: "Solana wallet · {address}",
  devnetBadge: "Devnet · test network",

  connectTitle: "Withdraw USDC to your Solana wallet",
  connectBody:
    "Enter the amount in THB above, then connect your Solana wallet to see your USDC quote.",
  connectCta: "Connect wallet",
  differentWallet: "Use a different wallet",
  bounds: "Between {min} and {max} USDC per withdrawal",

  connecting: "Opening your wallet…",
  quoting: "Getting your quote…",

  confirmTitle: "Confirm your withdrawal",
  walletLabel: "Wallet",
  addressLabel: "Address",
  receiveLabel: "You receive",
  feeLabel: "Fee",
  deductedLabel: "Deducted from your balance",
  rateLabel: "Rate",
  rateValue: "1 USDC = {rate} THB",
  countdown: "Quote expires in {seconds}s",
  confirmCta: "Confirm and sign",
  cancel: "Cancel",
  unnamedWallet: "Solana wallet",

  tapAgainBody:
    "Your wallet needs one more tap. Continue to review and sign the withdrawal in your wallet.",
  tapAgainCta: "Continue in wallet",

  signing: "Approve the message in your wallet",
  submitting: "Sending your withdrawal…",
  recovering: "Checking your withdrawal…",
  locating: "Finding your withdrawal in progress…",

  pendingTitle: "Withdrawal processing",
  pendingBody: "We're sending {amount} USDC to your wallet.",
  pendingResumed: "You already have a Solana withdrawal in progress.",
  stillProcessing:
    "Still processing. Your balance stays reserved until the transfer finishes.",

  paidTitle: "USDC sent",
  paidBody: "{amount} USDC is in your wallet.",
  explorerCta: "View on Solana Explorer",
  copyTxCta: "Copy transaction ID",
  copied: "Copied",
  done: "Done",

  releasedTitle: "Withdrawal cancelled",
  releasedBody:
    "The transfer did not go through. Your balance has been returned.",

  retry: "Retry",
  tryAgain: "Try again",
  retryIn: "Try again in {seconds}s",
  newQuote: "Get a new quote",
  connectAgain: "Connect again",
} as const;

export const solanaWithdrawErrorCopy: Readonly<
  Record<SolanaWithdrawErrorKind, string>
> = {
  no_wallet: "Install a Solana wallet app, then try again.",
  declined: "You declined the request in your wallet.",
  not_signed: "You declined to sign in your wallet. Nothing was sent.",
  timeout: "Your wallet didn't respond in time.",
  identity_unverified:
    "Your wallet couldn't verify GoGoCash. Try again or use another wallet.",
  wallet_not_supported:
    "This wallet doesn't support this network. Use another Solana wallet.",
  cancelled: "Cancelled. Nothing was sent.",
  address_changed: "Your wallet switched accounts. Connect again to continue.",
  reconnect: "Your wallet needs you to connect again. Nothing was sent.",
  wallet_error: "Something went wrong in your wallet.",
  expired: "This quote expired. Get a new quote to continue.",
  quote_changed: "This quote is no longer valid. Get a new quote to continue.",
  recipient_invalid: "This wallet can't receive USDC. Use a different wallet.",
  recipient_in_use:
    "This wallet can't be used with your account. Use a different wallet.",
  paused: "Solana withdrawals are paused for now. Try again later.",
  unavailable: "Solana withdrawals are unavailable right now. Try again later.",
  insufficient_balance: "Insufficient available balance.",
  below_minimum: "This amount is below the minimum. Enter a larger amount.",
  above_maximum: "This amount is above the maximum. Enter a smaller amount.",
  amount_invalid: "Enter a valid amount in THB.",
  fee_exceeds_amount:
    "This amount doesn't cover the withdrawal fee. Enter a larger amount.",
  quote_unavailable:
    "The exchange rate is unavailable. Try again in a few seconds.",
  daily_limit:
    "You've reached today's Solana withdrawal limit. Try again tomorrow.",
  wallet_frozen:
    "Withdrawals are on hold for your account. Contact support for help.",
  rate_limited: "Too many attempts. Wait a moment, then try again.",
  terms_required: "Accept the updated terms to continue.",
  session_expired: "Your session expired. Sign in again to continue.",
  play_integrity: "This device couldn't be verified. Try again.",
  network: "Couldn't reach GoGoCash. Check your connection and try again.",
  network_uncertain:
    "We couldn't confirm your withdrawal. Check your connection, then tap Retry. You won't be charged twice.",
  generic: "Something went wrong. Please try again.",
};

/**
 * With the bound from the refusal body, the amount copy names it. Only the
 * maximum: a below_minimum refusal may come from the FeeRate THB minimum as
 * well as the USDC bound (§6.4), so it uses the generic line, with the USDC
 * range beside it and the THB minimum already on the screen.
 */
export const solanaWithdrawBoundCopy = {
  aboveMaximum: "The maximum is {max} USDC. Enter a smaller amount.",
} as const;

/** Every English line above, for the translation pins. */
export const SOLANA_WITHDRAW_COPY_STRINGS: readonly string[] = [
  ...Object.values(solanaWithdrawCopy),
  ...Object.values(solanaWithdrawErrorCopy),
  ...Object.values(solanaWithdrawBoundCopy),
];
