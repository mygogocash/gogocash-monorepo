import type { AdminNotificationKind } from '@gogocash/contracts';

/**
 * Inbox item keys: `w:<24-hex>` for a withdrawal, `o:<24-hex>` for an offer.
 *
 * The regex is duplicated from `@gogocash/contracts` on purpose. Per
 * `packages/contracts/package.json` the API consumes that package for TYPES only
 * and never loads it at runtime, so importing the value would put a build-time
 * dependency on the runtime path. `admin-notification-key.contract-parity.spec.ts`
 * pins the two copies together — the same convention as
 * `withdraw/guest-aff-sub.contract-parity.spec.ts` and
 * `offer/offer-display-tags.contract-parity.spec.ts`.
 */
export const ADMIN_NOTIFICATION_KEY_PATTERN = /^[wo]:[0-9a-f]{24}$/;

const PREFIX_BY_KIND: Record<AdminNotificationKind, string> = {
  withdrawal_pending: 'w',
  offer_pending_review: 'o',
};

const KIND_BY_PREFIX: Record<string, AdminNotificationKind> = {
  w: 'withdrawal_pending',
  o: 'offer_pending_review',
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
