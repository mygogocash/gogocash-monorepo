import * as bcrypt from 'bcrypt';

/**
 * OTP hashing shared by every OTP flow (legacy login OTP, withdraw
 * contact-change OTP, MyCashback claim OTP).
 *
 * bcrypt, not bare SHA-256: a 6-digit code has only 900,000 possibilities,
 * so an unsalted fast hash lets anyone with read access to the collection
 * (backup, replica, log dump) recover the live code offline in milliseconds.
 * Cost 10 matches the EmailOtpVerification flow that already got this right.
 *
 * Switching a flow to these helpers invalidates its in-flight codes on
 * deploy; every OTP here lives 5-10 minutes, so callers simply re-request
 * (same tradeoff as the #1467 expiry hardening).
 */
const BCRYPT_ROUNDS = 10;

export async function hashOtp(otp: string): Promise<string> {
  return bcrypt.hash(otp, BCRYPT_ROUNDS);
}

/**
 * Constant-time by construction (bcrypt.compare). Any stored value that is
 * not a bcrypt hash — a legacy SHA-256 digest or a consumed-OTP sentinel —
 * fails verification instead of throwing.
 */
export async function verifyOtpHash(
  otp: string,
  storedHash: string,
): Promise<boolean> {
  if (
    typeof otp !== 'string' ||
    typeof storedHash !== 'string' ||
    !storedHash.startsWith('$2')
  ) {
    return false;
  }
  return bcrypt.compare(otp, storedHash);
}
