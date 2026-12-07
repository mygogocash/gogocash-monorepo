import { Model, Types, isValidObjectId } from 'mongoose';
import { normalizeReferralCode } from 'src/common/referral-code';
import {
  createMongoReferrerCardStore,
  type ReferrerCardStore,
} from './referrer-card.mongo.adapter';
import type { User } from './schemas/user.schema';

/**
 * The only thing an invited friend is shown about the person who invited them:
 * a profile picture and a username (founder decision 2026-08-31 — deliberately
 * no reward promise, no counts, no contact details).
 */
export interface ReferrerCard {
  avatar_url: string | null;
  username: string | null;
}

/** The raw referrer id form, straight off a legacy `?referral_id=` link. */
const REFERRAL_ID_PATTERN = /^[0-9a-f]{24}$/i;

/**
 * Resolve an invite value — either link shape — to the card shown on the
 * landing page, or null when there is nothing safe to show.
 *
 * This is the ONLY pre-authentication read of another member's row in the API,
 * so the projection below is a security boundary, not an optimisation: whatever
 * it selects is visible to anyone holding an invite link, and a six-character
 * code is short enough to try at random. Select explicitly and never widen this
 * to the whole document.
 *
 * Junk is rejected before it reaches Mongo, so a malformed or oversized value
 * costs a string comparison rather than a query.
 */
function referrerCardStoreOf(
  userModelOrStore: Pick<Model<User>, 'findOne'> | ReferrerCardStore,
): ReferrerCardStore {
  const candidate = userModelOrStore as Partial<ReferrerCardStore>;
  if (typeof candidate.findReferrerByFilter === 'function') {
    return candidate as ReferrerCardStore;
  }
  return createMongoReferrerCardStore(
    userModelOrStore as Pick<Model<User>, 'findOne'>,
  );
}

export async function resolveReferrerCard(
  userModelOrStore: Pick<Model<User>, 'findOne'> | ReferrerCardStore,
  value?: string | null,
): Promise<ReferrerCard | null> {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) {
    return null;
  }

  // `referral_id` links carry the raw id; `ref` links carry the short code.
  // Both reach this one endpoint, because both are live in the wild.
  let filter: Record<string, unknown> | null = null;
  if (REFERRAL_ID_PATTERN.test(raw) && isValidObjectId(raw)) {
    filter = { _id: new Types.ObjectId(raw) };
  } else {
    const code = normalizeReferralCode(raw);
    if (code.length === 6) {
      filter = { referral_code: code };
    }
  }
  if (!filter) {
    return null;
  }

  const row =
    await referrerCardStoreOf(userModelOrStore).findReferrerByFilter(filter);

  // A disabled account must not be advertised on a landing page — the referral
  // itself is still recorded server-side, this only governs what is displayed.
  if (!row || row.disabled === true) {
    return null;
  }

  return {
    avatar_url: typeof row.avatar_url === 'string' ? row.avatar_url : null,
    username: typeof row.username === 'string' ? row.username : null,
  };
}
