import type { AdminNotificationKind } from '@gogocash/contracts';

/**
 * Inbox item keys: `<prefix>:<hex id>` — `w` withdrawal, `o` offer, `s` stuck
 * affiliate reservation, `c` on-hold conversion, `m` missing-order claim.
 *
 * Two id shapes, both hex: 24 for a Mongo ObjectId, 64 for a stuck reservation,
 * whose id is a sha256 of its identity rather than a document id. The rule stays
 * TIGHT — this key is accepted from the client on mark-read and written into the
 * shared read-state collection, so a permissive pattern is an injection surface.
 *
 * The regex is duplicated from `@gogocash/contracts` on purpose. Per
 * `packages/contracts/package.json` the API consumes that package for TYPES only
 * and never loads it at runtime, so importing the value would put a build-time
 * dependency on the runtime path. `admin-notification-key.contract-parity.spec.ts`
 * pins the two copies together — the same convention as
 * `withdraw/guest-aff-sub.contract-parity.spec.ts` and
 * `offer/offer-display-tags.contract-parity.spec.ts`.
 */
export const ADMIN_NOTIFICATION_KEY_PATTERN =
  /^[wocms]:(?:[0-9a-f]{24}|[0-9a-f]{64})$/;

const PREFIX_BY_KIND: Record<AdminNotificationKind, string> = {
  withdrawal_pending: 'w',
  offer_pending_review: 'o',
  affiliate_reservation_stuck: 's',
  conversion_on_hold: 'c',
  missing_order_claim: 'm',
};

const KIND_BY_PREFIX: Record<string, AdminNotificationKind> = {
  w: 'withdrawal_pending',
  o: 'offer_pending_review',
  s: 'affiliate_reservation_stuck',
  c: 'conversion_on_hold',
  m: 'missing_order_claim',
};

export function formatAdminNotificationKey(
  kind: AdminNotificationKind,
  entityId: string,
): string {
  return `${PREFIX_BY_KIND[kind]}:${entityId}`;
}

export interface ParsedAdminNotificationKey {
  readonly kind: AdminNotificationKind;
  readonly entityId: string;
}

/** Returns null for anything that is not a well-formed key. */
export function parseAdminNotificationKey(
  value: unknown,
): ParsedAdminNotificationKey | null {
  if (typeof value !== 'string') return null;
  if (!ADMIN_NOTIFICATION_KEY_PATTERN.test(value)) return null;
  const [prefix, entityId] = value.split(':');
  const kind = KIND_BY_PREFIX[prefix];
  return kind ? { kind, entityId } : null;
}
