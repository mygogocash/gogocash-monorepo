/**
 * Pseudonymous analytics actor identity for first-party telemetry.
 *
 * PDPA notes:
 * - Prefer `u:` (signed-in) when a bearer resolves. The `c:` (anonymous via
 *   `X-PDPA-Consent-ID`) branch is intentionally one early return — drop that
 *   branch to force signed-in-only telemetry without touching call sites.
 * - Rotating `ANALYTICS_ACTOR_HMAC_SECRET` orphans historical `actor_key`s.
 * - Deletion / purge recomputes HMAC(userId) (or consent id) with the current
 *   secret and deletes matching `actor_key` rows — raw identifiers are never stored.
 */
import { createHmac } from 'node:crypto';
import { Logger } from '@nestjs/common';

export type AnalyticsActorKind = 'user' | 'anonymous';

export type AnalyticsActor = {
  actorKey: string;
  actorKind: AnalyticsActorKind;
};

type ActorRequest = {
  headers?: Record<string, unknown>;
  user?: { sub?: unknown } | null;
};

const logger = new Logger('AnalyticsActorKey');
let cachedSecret: string | null = null;
let derivedWarned = false;

/** Client ids look like `c_<ts36>_<entropy>` from cookieConsentStorage.generateConsentId. */
const PDPA_CONSENT_ID_RE = /^c_[A-Za-z0-9]{2,24}_[A-Za-z0-9]{6,80}$/;
const PDPA_CONSENT_ID_MAX_LEN = 96;

function headerValue(
  headers: Record<string, unknown> | undefined,
  name: string,
): string {
  if (!headers) return '';
  const raw = headers[name] ?? headers[name.toLowerCase()];
  if (typeof raw === 'string') return raw.trim();
  if (Array.isArray(raw) && typeof raw[0] === 'string') return raw[0].trim();
  return '';
}

function resolveHmacSecret(): string {
  if (cachedSecret) return cachedSecret;

  const dedicated = process.env.ANALYTICS_ACTOR_HMAC_SECRET?.trim();
  if (dedicated) {
    cachedSecret = dedicated;
    return cachedSecret;
  }

  const jwtSecret =
    process.env.JWT_SECRET?.trim() || 'analytics-actor-missing-secret';
  if (process.env.NODE_ENV === 'production' && !derivedWarned) {
    derivedWarned = true;
    // Prefer console.warn so unit tests can assert without Nest Logger plumbing.
    console.warn(
      '[AnalyticsActorKey] ANALYTICS_ACTOR_HMAC_SECRET unset; deriving from JWT_SECRET with domain analytics-actor-v1',
    );
    logger.warn(
      'ANALYTICS_ACTOR_HMAC_SECRET unset; deriving from JWT_SECRET with domain analytics-actor-v1',
    );
  }

  cachedSecret = createHmac('sha256', jwtSecret)
    .update('analytics-actor-v1')
    .digest('hex');
  return cachedSecret;
}

function hmacActorSlice(input: string): string {
  return createHmac('sha256', resolveHmacSecret())
    .update(input)
    .digest('hex')
    .slice(0, 32);
}

/** Test-only: clear secret cache between cases that mutate env. */
export function __resetAnalyticsActorSecretCacheForTests(): void {
  cachedSecret = null;
  derivedWarned = false;
}

/**
 * Recompute the signed-in `actor_key` for DSAR / account-purge deletes.
 * Raw user ids are never stored on `quest_task_activities`.
 */
export function actorKeyForUserId(userId: string): string {
  const trimmed = userId.trim();
  if (!trimmed) {
    throw new Error('actorKeyForUserId requires a non-empty user id');
  }
  return `u:${hmacActorSlice(`user:${trimmed}`)}`;
}

/**
 * Domains for {@link hashAnalyticsId}. Each domain is HMAC-mixed into the
 * input so the same raw id hashed under two kinds never collides — a
 * `conversion_id_hash` can never be confused for a `withdrawal_id_hash`.
 */
export type AnalyticsIdKind =
  'activation' | 'affiliate_click' | 'conversion' | 'withdrawal';

/**
 * Pseudonymize a network/order-adjacent id (affiliate click id, conversion
 * id, withdrawal id, …) for analytics payloads. Reuses the same HMAC secret
 * and slicing as the actor key so rotation and derivation behave identically;
 * never pass a raw network/order/email/phone/payment id to PostHog directly.
 */
export function hashAnalyticsId(kind: AnalyticsIdKind, rawId: string): string {
  const trimmed = rawId.trim();
  if (!trimmed) {
    throw new Error('hashAnalyticsId requires a non-empty id');
  }
  return hmacActorSlice(`${kind}:${trimmed}`);
}

export function resolveAnalyticsActor(
  req: ActorRequest,
): AnalyticsActor | null {
  const userSub = typeof req.user?.sub === 'string' ? req.user.sub.trim() : '';
  if (userSub) {
    return {
      actorKey: actorKeyForUserId(userSub),
      actorKind: 'user',
    };
  }

  // Drop this branch to force signed-in-only first-party telemetry.
  const consentId = headerValue(req.headers, 'x-pdpa-consent-id');
  if (
    consentId &&
    consentId.length <= PDPA_CONSENT_ID_MAX_LEN &&
    PDPA_CONSENT_ID_RE.test(consentId)
  ) {
    return {
      actorKey: `c:${hmacActorSlice(`consent:${consentId}`)}`,
      actorKind: 'anonymous',
    };
  }

  return null;
}
