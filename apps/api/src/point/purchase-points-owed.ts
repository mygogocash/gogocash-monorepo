import { legacyPurchaseReadyFilter } from '../tasks/legacy-purchase-writer';
import { legacyPurchasePointKey } from '../tasks/legacy-reward-identity';
import {
  isGuestAffSub,
  parseUserIdFromAffSub1,
} from '../withdraw/conversion-user-id.util';
import { isSyntheticPayoutConversion } from '../withdraw/synthetic-payout-conversion';

/*
 * #3100: what the nightly award would do with ONE stored purchase, and why it
 * would refuse it.
 *
 * This is a read-only mirror of `planPurchasePayoutStamp` (the repair) followed
 * by `awardReconciledPurchaseConversion` (the writer), kept in their order: the
 * first refusal that applies is the reason. It decides nothing and pays nothing.
 * The writer spec runs the real writer on the same rows, so the two cannot drift
 * apart unnoticed.
 *
 * One known difference (#5602): the writer holds a purchase whose member is
 * closed, disabled or frozen, and this audit reads no member state, so it
 * counts such a purchase as payable. Already held rows are
 * `{ purchase_points_held_at: { $exists: true }, add_point: { $ne: true } }`.
 */

export type OwedPurchaseRefusal =
  | 'paid'
  | 'not_a_purchase'
  | 'quarantined'
  | 'no_conversion_identity'
  | 'stale_stamp'
  | 'guest'
  | 'no_member'
  | 'member_conflict'
  | 'invalid_member'
  | 'legacy_point_exists'
  | 'unsupported_currency'
  | 'invalid_amount';

export type OwedPurchaseVerdict =
  | {
      payable: true;
      memberUserId: string;
      currency: 'THB' | 'USD';
      /** `null` for a USD row priced at award time: no rate was given here. */
      pointsDue: number | null;
      payoutKey: string;
      /** The amount was already frozen on the row by an earlier award. */
      frozen: boolean;
    }
  | { payable: false; reason: OwedPurchaseRefusal };

type Currency = 'THB' | 'USD';

/** A member id the writer can turn into an ObjectId: exactly 24 hex characters. */
const MEMBER_ID = /^[0-9a-fA-F]{24}$/;

function refuse(reason: OwedPurchaseRefusal): OwedPurchaseVerdict {
  return { payable: false, reason };
}

/** A whole number of points the writer accepts: a safe integer, 0 or more. */
function isWholePoints(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

/** The writer's currency rule: a missing currency is THB, anything else is upper-cased. */
function currencyOf(row: Record<string, unknown>): Currency | null {
  const currency = String(row.currency || 'THB').toUpperCase();
  if (currency === 'THB') return 'THB';
  if (currency === 'USD') return 'USD';
  return null;
}

/**
 * The member the writer pays, by `resolveConversionUserId`'s rule: a direct
 * `user_id` and an `aff_sub1` naming a member must agree, and either alone will
 * do. Neither is a guest click when the sentinel says so, and otherwise nobody.
 */
function memberOf(
  row: Record<string, unknown>,
): { userId: string } | { refusal: OwedPurchaseRefusal } {
  let direct = '';
  let affiliate = '';
  try {
    direct =
      (row.user_id as { toString(): string } | null | undefined)
        ?.toString()
        .trim() ?? '';
    affiliate =
      parseUserIdFromAffSub1(row.aff_sub1 as string | undefined) ?? '';
  } catch {
    return { refusal: 'no_member' };
  }
  if (direct && affiliate && direct !== affiliate) {
    return { refusal: 'member_conflict' };
  }
  const userId = direct || affiliate;
  if (userId) {
    // The writer builds `new Types.ObjectId(userId)`, which throws on anything but 24 hex characters.
    return MEMBER_ID.test(userId) ? { userId } : { refusal: 'invalid_member' };
  }
  return {
    refusal: isGuestAffSub(row.aff_sub1 as string | undefined)
      ? 'guest'
      : 'no_member',
  };
}

/**
 * The key a purchase and its ledger row share: its conversion id and member.
 * The retired job wrote one `points` row per purchase with these two fields and
 * no idempotency key. `null` when the purchase has no conversion id to match on.
 */
export function legacyPointLedgerKey(
  conversionId: unknown,
  memberUserId: string,
): string | null {
  if (
    conversionId === undefined ||
    conversionId === null ||
    conversionId === ''
  ) {
    return null;
  }
  return `${String(conversionId)}|${memberUserId}`;
}

export type LegacyPointLookup = {
  conversionId: unknown;
  memberUserId: string;
};

/**
 * What the ledger check needs from one purchase. `null` when the purchase names
 * no member, or no conversion id, so there is nothing to look up.
 */
export function legacyPointLookupOf(
  row: Record<string, unknown>,
): LegacyPointLookup | null {
  const member = memberOf(row);
  if ('refusal' in member) return null;
  if (legacyPointLedgerKey(row.conversion_id, member.userId) === null) {
    return null;
  }
  return { conversionId: row.conversion_id, memberUserId: member.userId };
}

/**
 * The points the writer would credit. A frozen amount wins and is taken only
 * when it is a whole number of points (anything else the writer refuses). THB
 * floors the sale. USD is priced only with a usable rate; with none the row is
 * payable but its figure is left to the writer, never a made-up rate.
 */
function amountOf(
  row: Record<string, unknown>,
  currency: Currency,
  thbPerUsd: number | undefined,
):
  | { pointsDue: number | null; frozen: boolean }
  | { refusal: OwedPurchaseRefusal } {
  const frozen = row.legacy_point_amount;
  if (frozen !== undefined) {
    return typeof frozen === 'number' && isWholePoints(frozen)
      ? { pointsDue: frozen, frozen: true }
      : { refusal: 'invalid_amount' };
  }
  const sale = Number(row.sale_amount);
  if (currency === 'THB') {
    const points = Math.floor(sale);
    return isWholePoints(points)
      ? { pointsDue: points, frozen: false }
      : { refusal: 'invalid_amount' };
  }
  const hasRate =
    typeof thbPerUsd === 'number' &&
    Number.isFinite(thbPerUsd) &&
    thbPerUsd > 0;
  if (hasRate) {
    const points = Math.floor(sale * thbPerUsd);
    return isWholePoints(points)
      ? { pointsDue: points, frozen: false }
      : { refusal: 'invalid_amount' };
  }
  return Number.isFinite(sale) && sale >= 0
    ? { pointsDue: null, frozen: false }
    : { refusal: 'invalid_amount' };
}

export function classifyOwedPurchase(
  row: Record<string, unknown>,
  options: {
    thbPerUsd?: number;
    /** Keys from `legacyPointLedgerKey` for the purchases the retired job already credited. */
    legacyPointKeys?: ReadonlySet<string>;
  } = {},
): OwedPurchaseVerdict {
  // The repair's own refusals, in its order. A paid row is never reopened.
  if (row.add_point === true) return refuse('paid');
  if (isSyntheticPayoutConversion(row)) return refuse('not_a_purchase');
  if (row.legacy_point_reconciliation_status === 'quarantined') {
    return refuse('quarantined');
  }

  // The payout key. Both the repair and the writer throw on a row with no
  // provider id, so such a row can never be stamped or paid.
  let payoutKey: string;
  try {
    payoutKey = legacyPurchasePointKey(row);
  } catch {
    return refuse('no_conversion_identity');
  }

  // A stamp the writer's `assertReadyIdentity` would refuse.
  if (
    row.legacy_point_reconciliation_status === 'ready' &&
    (row.legacy_point_reconciliation_version !==
      legacyPurchaseReadyFilter.legacy_point_reconciliation_version ||
      row.legacy_point_payout_key !== payoutKey)
  ) {
    return refuse('stale_stamp');
  }

  const member = memberOf(row);
  if ('refusal' in member) return refuse(member.refusal);

  // #3100: the retired job credited with no idempotency key, so a ledger row for
  // this purchase means it is paid already. The writer would pay it again.
  const ledgerKey = legacyPointLedgerKey(row.conversion_id, member.userId);
  if (ledgerKey !== null && options.legacyPointKeys?.has(ledgerKey)) {
    return refuse('legacy_point_exists');
  }

  const currency = currencyOf(row);
  if (currency === null) return refuse('unsupported_currency');

  const amount = amountOf(row, currency, options.thbPerUsd);
  if ('refusal' in amount) return refuse(amount.refusal);

  return {
    payable: true,
    memberUserId: member.userId,
    currency,
    pointsDue: amount.pointsDue,
    payoutKey,
    frozen: amount.frozen,
  };
}
