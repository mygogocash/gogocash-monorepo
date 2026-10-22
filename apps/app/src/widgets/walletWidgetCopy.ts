/**
 * English source strings for the GoGoCash Wallet home-screen widget.
 *
 * Same arrangement as `liveactivity/clickoutLiveActivityCopy.ts`: the widget
 * renders in another process with no catalog, so the app translates these with
 * `tc()` and hands finished strings across as props. One exported table lets
 * the i18n test assert Thai and Vietnamese coverage against the exact strings
 * the widget shows.
 *
 * Never reword these in place. `translateCopy` is keyed by the English string,
 * so an edit here silently orphans the Thai and Vietnamese entries in
 * `src/messages/mobile-overlay.{en,th,vi}.json`; add the new English and both
 * translations in the same change instead.
 */

/** Label over the withdrawable amount (`gogocashWithdrawable`). */
export const WALLET_WIDGET_READY = "Cashback ready";

/** Label over the pending amount on the medium card. Reuses the shared catalog entry. */
export const WALLET_WIDGET_PENDING = "Pending";

/** The small card's single pending line. `{amount}` is already formatted or masked. */
export const WALLET_WIDGET_PENDING_AMOUNT = "Pending {amount}";

/** When the figures on the card were read. `{time}` is HH:MM in Asia/Bangkok. */
export const WALLET_WIDGET_UPDATED = "Updated {time}";

/** The medium card's latest cashback line. `{merchant}` is the shop name as the wallet shows it. */
export const WALLET_WIDGET_LATEST = "Latest · {merchant}";

/** The whole signed-out card. */
export const WALLET_WIDGET_SIGN_IN = "Sign in to see your cashback";

/** What a screen reader says in place of a masked amount. */
export const WALLET_WIDGET_AMOUNT_HIDDEN = "Amount hidden";

/** Every English string the widget can display. Drives the i18n tests. */
export const WALLET_WIDGET_ENGLISH_STRINGS = [
  WALLET_WIDGET_READY,
  WALLET_WIDGET_PENDING,
  WALLET_WIDGET_PENDING_AMOUNT,
  WALLET_WIDGET_UPDATED,
  WALLET_WIDGET_LATEST,
  WALLET_WIDGET_SIGN_IN,
  WALLET_WIDGET_AMOUNT_HIDDEN,
] as const;
