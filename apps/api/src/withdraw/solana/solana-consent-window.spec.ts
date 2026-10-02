import {
  SOLANA_CONSENT_ISSUED_AT_SLACK_MS,
  isWithinSolanaConsentWindow,
} from './solana-consent-window';

/** 2026-10-02T03:04:05.678Z, the §4.6 fixture's Issued At. */
const ISSUED_AT_MS = Date.parse('2026-10-02T03:04:05.678Z');
/** Devnet TTL (§4.4): Expiration Time = Issued At + 300 s. */
const EXPIRATION_MS = ISSUED_AT_MS + 300_000;

function check(
  nowMs: number,
  issuedAtMs = ISSUED_AT_MS,
  expirationMs = EXPIRATION_MS,
) {
  return isWithinSolanaConsentWindow({ issuedAtMs, expirationMs, nowMs });
}

describe('isWithinSolanaConsentWindow (contract §4.5)', () => {
  it('uses the contract slack of 5 s before Issued At', () => {
    expect(SOLANA_CONSENT_ISSUED_AT_SLACK_MS).toBe(5_000);
  });

  it.each([
    [
      'exactly 5 s before Issued At (inclusive lower end)',
      ISSUED_AT_MS - 5_000,
    ],
    ['inside the slack', ISSUED_AT_MS - 1],
    ['at Issued At', ISSUED_AT_MS],
    ['inside the window', ISSUED_AT_MS + 150_000],
    ['exactly at Expiration Time (inclusive upper end)', EXPIRATION_MS],
  ])(
    'isWithinSolanaConsentWindow > given now %s > then accepted',
    (_label, nowMs) => {
      expect(check(nowMs)).toBe(true);
    },
  );

  it.each([
    ['5.001 s before Issued At', ISSUED_AT_MS - 5_001],
    ['1 ms after Expiration Time', EXPIRATION_MS + 1],
    ['long after Expiration Time', EXPIRATION_MS + 86_400_000],
  ])(
    'isWithinSolanaConsentWindow > given now %s > then refused',
    (_label, nowMs) => {
      expect(check(nowMs)).toBe(false);
    },
  );

  it.each([
    ['a fractional now', ISSUED_AT_MS + 0.5, ISSUED_AT_MS, EXPIRATION_MS],
    ['a NaN now', Number.NaN, ISSUED_AT_MS, EXPIRATION_MS],
    [
      'an unsafe Issued At',
      ISSUED_AT_MS,
      Number.MAX_SAFE_INTEGER + 1,
      EXPIRATION_MS,
    ],
    [
      'an infinite Expiration Time',
      ISSUED_AT_MS,
      ISSUED_AT_MS,
      Number.POSITIVE_INFINITY,
    ],
    [
      'a string Issued At',
      ISSUED_AT_MS,
      String(ISSUED_AT_MS) as never,
      EXPIRATION_MS,
    ],
  ])(
    'isWithinSolanaConsentWindow > given %s > then it fails closed',
    (_label, nowMs, issuedAtMs, expirationMs) => {
      expect(check(nowMs, issuedAtMs, expirationMs)).toBe(false);
    },
  );
});
