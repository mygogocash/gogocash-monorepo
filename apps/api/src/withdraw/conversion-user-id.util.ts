import { Types } from 'mongoose';

import { confirmedAfterCutoverMongoMatch } from 'src/common/confirmed-conversion';
import {
  approvedConversionStatusMongoMatch,
  approvedConversionStatusMongoMatchUserScoped,
} from 'src/common/conversion-status';

import {
  heldOrderMongoExclusion,
  isHeldOrderExclusionEnabled,
} from './held-order-withdrawable';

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
 * The single withdrawable-balance predicate.
 *
 * Status is pushed INTO each `$or` branch rather than sitting beside it. With a
 * top-level status and `$or: [{user_id}, {aff_sub1}]`, Mongo needs every branch
 * indexed to build an index-union plan, and production has no `aff_sub1` index
 * until `migrate:conversion-aff-sub1-status-index` creates
 * `{ aff_sub1, conversion_status }`. Without it the whole balance check is a
 * collection scan. Per-branch predicates let each branch be planned on its own:
 *
 *  - user_id branch: seeks `{user_id, conversion_status}` on the user_id prefix,
 *    so the tolerant status pattern only filters that member's own rows. Worth
 *    paying for here: listCheckWithdrawNew and the wallet mapper canonicalise in
 *    JS, so a row stored as 'Paid' is DISPLAYED as settled cashback, and an
 *    exact gate would make that money visible but not withdrawable.
 *  - aff_sub1 branch: legacy rows whose user_id was never backfilled. This
 *    branch keeps the EXACT status match so it can seek both fields of
 *    `{ aff_sub1, conversion_status }`; a case-insensitive regex here would be
 *    unseekable on the status field.
 *
 * The asymmetry is deliberate: an anomalous status AND a missing user_id on the
 * same row is the intersection of two conditions ingest cannot produce.
 */
export function buildApprovedUserConversionsFilter(
  userId: string | Types.ObjectId,
) {
  const oid = toUserObjectId(userId);
  return {
    $or: [
      {
        user_id: oid,
        conversion_status: approvedConversionStatusMongoMatchUserScoped(),
      },
      {
        aff_sub1: affSub1ForUserId(oid),
        conversion_status: approvedConversionStatusMongoMatch(),
      },
    ],
  };
}

/**
 * #3107 D3 and #3108 item 4: the withdrawable predicate. Each branch keeps its
 * seekable prefix and status match and gains residual filters: the Confirmed
 * clauses while a cut-over is set, and the held-order exclusion while its
 * opt-in switch is on (`heldOrdersExcluded` true; off by default). With
 * neither it is `buildApprovedUserConversionsFilter` exactly, and the index
 * plan is the one described above either way.
 */
export function buildWithdrawableUserConversionsFilter(
  userId: string | Types.ObjectId,
  paidOnlyFrom: Date | null,
  heldOrdersExcluded: boolean = isHeldOrderExclusionEnabled(),
) {
  const approved = buildApprovedUserConversionsFilter(userId);
  if (paidOnlyFrom === null && !heldOrdersExcluded) return approved;
  return {
    $or: approved.$or.map((branch) => ({
      ...branch,
      ...(paidOnlyFrom === null
        ? {}
        : confirmedAfterCutoverMongoMatch(paidOnlyFrom)),
      ...(heldOrdersExcluded ? heldOrderMongoExclusion() : {}),
    })),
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

/**
 * #4336: the attribution of a conversion whose owner `from` was merged into
 * `to`. One rule for the merge's move of stored rows and for ingest's
 * forwarding of later partner rows, so the two write the same identity and a
 * re-pull of a moved order matches it (`user_id` and `aff_sub1` are immutable
 * on a stored row, and a mismatch parks the write as a conflict):
 *
 * - `user_id` becomes `to` when it names `from`, or is missing and `aff_sub1`
 *   names `from`;
 * - `aff_sub1` becomes `to`'s tag only when it is `from`'s tag. A row tagged
 *   for anyone else, or not tagged, keeps its `aff_sub1`.
 *
 * Both fields move together because every user-scoped read matches either
 * one (`buildUserConversionScopeFilter`): a row left tagged for `from` would
 * still count on the closed account, and `resolveConversionUserId` refuses a
 * row whose two fields disagree. A postback row keeps the partner's own tag
 * in `raw`, and ingest logs every row it forwards.
 *
 * Review round 1 money M3 (founder rule: a merge pays or takes back no
 * referral bonus): when `user_id` moves, the row is pinned to the account
 * whose tag or click made it, `merged_from_user_id`. The first pin stays
 * through later merges (A into B, then B into C keeps A). The inviter bonus
 * reads the friend from the pin (`referralFriendOf`), never from the moved
 * owner. Slice B2's move writes the same three fields through this rule.
 */
export function mergedConversionAttribution(
  row: { user_id?: unknown; aff_sub1?: unknown; merged_from_user_id?: unknown },
  from: Types.ObjectId,
  to: Types.ObjectId,
): {
  user_id?: Types.ObjectId;
  aff_sub1?: string;
  merged_from_user_id?: Types.ObjectId;
} {
  const fromHex = from.toHexString();
  const direct =
    row.user_id === undefined || row.user_id === null
      ? ''
      : String(row.user_id).trim().toLowerCase();
  const tagged =
    typeof row.aff_sub1 === 'string'
      ? parseUserIdFromAffSub1(row.aff_sub1)?.toLowerCase()
      : undefined;
  const ownsDirect = direct === fromHex || (!direct && tagged === fromHex);
  const pinned =
    row.merged_from_user_id === undefined || row.merged_from_user_id === null
      ? null
      : row.merged_from_user_id;
  return {
    ...(ownsDirect ? { user_id: to } : {}),
    ...(tagged === fromHex ? { aff_sub1: affSub1ForUserId(to) } : {}),
    ...(ownsDirect && pinned === null ? { merged_from_user_id: from } : {}),
  };
}

const OBJECT_ID_HEX_24 = /^[0-9a-f]{24}$/;

/**
 * Review round 1 money M3: the friend a purchase's inviter bonus is decided
 * by. The account whose tag or click made the order: the row's
 * `merged_from_user_id` pin when a merge moved or forwarded it, else its
 * owner (`owner`). So a purchase made on a closed account pays that
 * account's inviter exactly as with no merge, and the kept account's inviter
 * gets nothing extra. A pin that is not an account id throws: the bonus
 * stays owed (fail closed), never paid to a guess.
 */
export function referralFriendOf(
  row: { merged_from_user_id?: unknown },
  owner: string,
): string {
  const pin = row.merged_from_user_id;
  if (pin === undefined || pin === null) return owner;
  const pinned = String(pin).trim().toLowerCase();
  if (!OBJECT_ID_HEX_24.test(pinned)) {
    throw new Error('Purchase conversion merge pin is not an account id');
  }
  return pinned;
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
