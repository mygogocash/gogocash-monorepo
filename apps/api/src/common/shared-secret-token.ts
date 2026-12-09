import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

import { Logger, UnauthorizedException } from '@nestjs/common';

/**
 * #5862 W-2: the one shared-secret check for routes a partner or a server
 * calls with a configured secret (the Impact, Accesstrade, Optimise and
 * Involve postbacks, and the Involve AI key).
 */

/** What a caller sees while the secret is unset; it never names the setting. */
export const SHARED_SECRET_UNAVAILABLE =
  'This service is temporarily unavailable. Please try again later.';

/** The configured secret, trimmed; empty when unset or only spaces. */
export function configuredSharedSecret(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return env[name]?.trim() ?? '';
}

const HMAC_DIGEST_KEY = randomBytes(32);

const keyedDigest = (value: string): Buffer =>
  createHmac('sha256', HMAC_DIGEST_KEY).update(value).digest();

/**
 * True only when `provided` equals `expected`. Both are mapped to fixed 32-byte
 * keyed HMAC-SHA256 digests and compared through `timingSafeEqual`, so neither
 * the comparison time nor a length check tells a caller anything about the
 * secret, its length included. An empty value on either side never matches.
 */
export function sharedSecretMatches(
  provided: string,
  expected: string,
): boolean {
  if (!expected || !provided) return false;
  return timingSafeEqual(keyedDigest(provided), keyedDigest(expected));
}

/** The first string value of a query parameter; empty otherwise. */
export function firstQueryValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const first: unknown = value[0];
    return typeof first === 'string' ? first : '';
  }
  return '';
}

/** Names whose unset warning this process has already logged. */
const unsetWarned = new Set<string>();

/** Test seam: forget which unset warnings were logged. */
export function resetSharedSecretWarningsForTests(): void {
  unsetWarned.clear();
}

/**
 * The trimmed secret named `name`. FAIL-CLOSED: when it is unset, empty or
 * only spaces, the request is refused with 401 and copy that never names the
 * setting, so an unconfigured deploy never accepts an unsigned call. The cause
 * is logged once per process per name at warn level, never on every anonymous
 * request, so anonymous hits cannot flood the alerts.
 */
export function requireSharedSecret(
  name: string,
  logger: Logger,
  rejected: 'Postback' | 'Request' = 'Postback',
): string {
  const secret = configuredSharedSecret(name);
  if (secret) return secret;
  if (!unsetWarned.has(name)) {
    unsetWarned.add(name);
    logger.warn(`${rejected} rejected: ${name} is not configured.`);
  }
  throw new UnauthorizedException({ message: SHARED_SECRET_UNAVAILABLE });
}
