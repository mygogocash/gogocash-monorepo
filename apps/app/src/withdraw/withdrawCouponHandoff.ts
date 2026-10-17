/**
 * A one-shot, in-memory handoff of a withdraw-fee coupon code to the withdraw
 * screen.
 *
 * A member-bound coupon (the Daily Rewards Day-7 free withdrawal) is a bearer
 * secret, so it never travels in a URL: on web the router writes query params
 * into `window.location`, and analytics attach the full page URL to every
 * event. The caller stores the code here and navigates to plain `/withdraw`;
 * the withdraw screen takes it once on mount to prefill the coupon field.
 *
 * The code lives only in this module's memory. It is never persisted, logged
 * or sent anywhere, it is cleared on the first read, and it expires after
 * {@link WITHDRAW_COUPON_HANDOFF_TTL_MS} so a handoff that never reached the
 * screen cannot prefill a later, unrelated visit.
 */

/** Long enough for a route transition (including a lazy web chunk). */
export const WITHDRAW_COUPON_HANDOFF_TTL_MS = 60_000;

let pending: { readonly code: string; readonly expiresAtMs: number } | null = null;

/** Store `code` for the next withdraw screen mount. A blank code clears it. */
export function handOffWithdrawCoupon(code: string, nowMs: number = Date.now()): void {
  const trimmed = code.trim();
  pending = trimmed ? { code: trimmed, expiresAtMs: nowMs + WITHDRAW_COUPON_HANDOFF_TTL_MS } : null;
}

/**
 * Drop any pending code. The session bridge calls this on every session write
 * (sign-in, sign-out, account switch, token refresh), so a code handed off by
 * one member never prefills the withdraw screen for the next. A refresh that
 * lands mid-transition only costs the prefill; tapping Use again restores it.
 */
export function clearWithdrawCouponHandoff(): void {
  pending = null;
}

/** The handed-off code, at most once; null when none is pending or it expired. */
export function takeWithdrawCouponHandoff(nowMs: number = Date.now()): string | null {
  const current = pending;
  pending = null;
  if (!current || nowMs > current.expiresAtMs) return null;
  return current.code;
}
