/**
 * The consent intake window of contract v0 §4.5 (decision D-C7).
 *
 * Only the time window lives here. Rendering the SIWS message, verifying the
 * Ed25519 signature and classifying program errors must be the vendored SDK
 * code (§4.7, A0 / #2984), not a second implementation.
 */

/** Lower slack before Issued At that absorbs clock skew between API instances. */
export const SOLANA_CONSENT_ISSUED_AT_SLACK_MS = 5000;

/**
 * True when `issued_at_ms - 5000 <= now_ms <= expiration_ms`, both ends
 * inclusive. `issuedAtMs` and `expirationMs` are the challenge's stored
 * integer epoch milliseconds; `nowMs` is the API server clock read once at the
 * start of the request. The device clock is never an input. A value that is
 * not a safe integer fails closed (the submit answers `410`).
 */
export function isWithinSolanaConsentWindow(input: {
  issuedAtMs: number;
  expirationMs: number;
  nowMs: number;
}): boolean {
  const { issuedAtMs, expirationMs, nowMs } = input;
  if (
    !Number.isSafeInteger(issuedAtMs) ||
    !Number.isSafeInteger(expirationMs) ||
    !Number.isSafeInteger(nowMs)
  ) {
    return false;
  }
  return (
    issuedAtMs - SOLANA_CONSENT_ISSUED_AT_SLACK_MS <= nowMs &&
    nowMs <= expirationMs
  );
}
