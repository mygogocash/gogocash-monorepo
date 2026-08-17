import { createHash } from 'node:crypto';
import { Types } from 'mongoose';

/**
 * How many ACCOUNT_LINK rows the #1465 bridge will scan for one account.
 *
 * Historical auth versions appended a row on every login and nothing pruned
 * them. Current writes are idempotent, but the cap remains a migration-safe
 * bound for old duplicates and accounts with many distinct installs.
 */
export const MAX_LINKED_INSTALL_SCAN = 25;
export const MAX_CONSENT_ID_LENGTH = 200;
export const ACCOUNT_LINK_METHOD = 'ACCOUNT_LINK';

export function accountLinkObjectId(
  consentId: string,
  userId: string,
): Types.ObjectId {
  // The built-in `_id` unique index is available on every collection, unlike a
  // new compound unique index that historical duplicate ACCOUNT_LINK rows would
  // prevent us from creating safely. A deterministic id makes concurrent
  // first-writes for the same exact tuple race on `_id` across API replicas.
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        'pdpa-account-link:v1',
        new Types.ObjectId(userId).toHexString(),
        consentId,
      ]),
    )
    .digest('hex')
    .slice(0, 24);
  return new Types.ObjectId(digest);
}

export function isUsableConsentId(consentId: unknown): consentId is string {
  if (typeof consentId !== 'string') return false;
  const trimmed = consentId.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_CONSENT_ID_LENGTH;
}

export function isUsableUserId(userId: unknown): userId is string {
  const raw = String(userId ?? '');
  return Types.ObjectId.isValid(raw);
}
