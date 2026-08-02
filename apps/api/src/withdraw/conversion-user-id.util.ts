import { Types } from 'mongoose';

import { approvedConversionStatusMongoMatchUserScoped } from 'src/common/conversion-status';

/**
 * P1-COLLSCAN helper: extract the 24-hex Mongo ObjectId a conversion's legacy
 * `aff_sub1` string encodes ("user_id:<hex24>"). Used by the backfill script
 * (scripts/backfill-conversion-userid.ts) to populate the indexed
 * `conversions.user_id` field, so the hot balance read can eventually query an
 * index instead of a $regex collection scan.
 */
const AFF_SUB1_USER_ID = /^user_id:([0-9a-fA-F]{24})$/;

export function parseUserIdFromAffSub1(
  affSub1: string | null | undefined,
): string | null {
  if (!affSub1) return null;
  const match = AFF_SUB1_USER_ID.exec(affSub1.trim());
  return match ? match[1] : null;
}

/**
 * Runtime copy of `GUEST_AFF_SUB_ID` from @gogocash/contracts. Duplicated on
 * purpose: the API's SWC build cannot load that source-consumed package (same
 * reason `CATEGORY_ICON_KEYS` lives twice). `guest-aff-sub.contract-parity.spec.ts`
 * turns drift between the two into a red build.
 */
const GUEST_AFF_SUB = 'user_id:guest';

/**
 * True for the sentinel the app writes when a logged-out user clicks out
 * (`appendUserAffSub`, #711 REQ-OPEN-3).
 *
 * Distinct from "aff_sub did not parse": both are unattributable, but a guest
 * click is EXPECTED anonymous traffic, while an unparsable aff_sub means either
 * a hand-pasted partner link or a malformed/forged claim. They get different
 * quarantine reasons so ops isn't chasing brand config for ordinary logged-out
 * volume, which is the higher-cardinality of the two.
 */
export function isGuestAffSub(affSub: string | null | undefined): boolean {
  return typeof affSub === 'string' && affSub.trim() === GUEST_AFF_SUB;
}

function toUserObjectId(userId: string | Types.ObjectId): Types.ObjectId {
  return typeof userId === 'string' ? new Types.ObjectId(userId) : userId;
}

/** Canonical aff_sub1 token written by deeplink + reward flows. */
export function affSub1ForUserId(userId: string | Types.ObjectId): string {
  return `user_id:${toUserObjectId(userId).toString()}`;
}

/**
 * Indexed read path for user-scoped conversion queries. Uses `user_id` when
 * populated and falls back to an exact `aff_sub1` match for legacy rows — never
 * `$regex`, which forces a collection scan on every balance check.
 */
export function buildUserConversionScopeFilter(
  userId: string | Types.ObjectId,
) {
  const oid = toUserObjectId(userId);
  return {
    $or: [{ user_id: oid }, { aff_sub1: affSub1ForUserId(oid) }],
  };
}

/**
 * The single withdrawable-balance predicate. Matches every stored spelling of
 * approved, not just the canonical one — a legacy row written as `paid` is
 * money the member earned, and matching only `approved` silently withholds it.
 *
 * The `{ user_id: 1, conversion_status: 1 }` index still serves the `$in`.
 */
export function buildApprovedUserConversionsFilter(
  userId: string | Types.ObjectId,
) {
  return {
    // Tolerant: this predicate is always user-scoped, so `user_id` is the index
    // prefix and the regex only filters that member's rows. Matching exactly
    // here would show settled cashback in the wallet that the gate withholds.
    conversion_status: approvedConversionStatusMongoMatchUserScoped(),
    ...buildUserConversionScopeFilter(userId),
  };
}

/** Populate indexed `user_id` on ingest when Involve only sends aff_sub1. */
export function enrichConversionWithUserId<
  T extends { aff_sub1?: string; user_id?: Types.ObjectId },
>(conversion: T): T {
  if (conversion.user_id) {
    return conversion;
  }
  const parsed = parseUserIdFromAffSub1(conversion.aff_sub1);
  if (!parsed) {
    return conversion;
  }
  return { ...conversion, user_id: new Types.ObjectId(parsed) };
}

/** Backfill helper: derive indexed user_id from a legacy conversion row. */
export function resolveBackfillUserObjectId(
  affSub1: string | null | undefined,
): Types.ObjectId | null {
  const parsed = parseUserIdFromAffSub1(affSub1);
  return parsed ? new Types.ObjectId(parsed) : null;
}

/**
 * Shared by the legacy purchase writer and its reversal: resolves which user
 * a money movement belongs to, from either the indexed `user_id` or the
 * legacy `aff_sub1` encoding. Kept in one place so a future edit to the
 * conflict rule cannot make the payout and its reversal resolve different
 * users for the same conversion.
 */
export function resolveConversionUserId(conversion: {
  user_id?: { toString(): string } | string;
  aff_sub1?: string;
}): string {
  const direct = conversion.user_id?.toString().trim() ?? '';
  const affiliate = parseUserIdFromAffSub1(conversion.aff_sub1) ?? '';
  if (direct && affiliate && direct !== affiliate) {
    throw new Error('Purchase conversion user identity conflicts');
  }
  const userId = direct || affiliate;
  if (!userId) throw new Error('Purchase conversion user identity is missing');
  return userId;
}
