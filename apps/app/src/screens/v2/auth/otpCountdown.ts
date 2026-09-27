/*
 * Pure geometry for the v2 OTP resend ring (Gojek P7, SEEN
 * gojek-otp-countdown-ring): a small ring that empties as the resend lock
 * counts down beside "Resend code in 00:43".
 *
 * The ring never owns a timer. The screen already counts the lock down
 * (useDeadlineCountdown in CustomerAuthScreen); the ring only turns
 * "seconds remaining out of seconds total" into how much of the arc to draw.
 */

/**
 * Share of the resend lock still to run, clamped to 0..1.
 *
 * A total of zero or less (or any non-finite input) means there is no lock to
 * draw, so the ring is empty rather than dividing by zero.
 */
export function otpCountdownFraction(remaining: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  if (!Number.isFinite(remaining)) return 0;
  return Math.min(1, Math.max(0, remaining / total));
}

/** Circle geometry for a ring of `size` dp drawn with a `strokeWidth` dp stroke. */
export function otpRingGeometry(size: number, strokeWidth: number) {
  const radius = Math.max(0, (size - strokeWidth) / 2);
  return {
    center: size / 2,
    radius,
    circumference: 2 * Math.PI * radius,
  };
}

/** Dash offset that leaves `fraction` of the circumference drawn. */
export function otpRingDashOffset(circumference: number, fraction: number): number {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 0));
  return circumference * (1 - clamped);
}
