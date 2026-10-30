/**
 * Inbound attribution guard.
 *
 * A postback tells us "user X bought something". The only thing binding that
 * claim to a real click is the `aff_sub` we baked into the tracking link at
 * mint time — and the caller controls that string. The `Deeplink` collection
 * is the record of every mint we actually issued, so a postback whose
 * (user, offer) pair has no mint is unattributable: either the mint predates
 * this check, or the claim is forged.
 *
 * Such rows are QUARANTINED, not dropped: the row persists for ops review but
 * carries a `conversion_status` that no balance query matches, so it can never
 * reach a withdrawable balance on its own.
 */
import {
  isRejectedConversionStatus,
  isReleasableQuarantineReason,
} from 'src/common/conversion-status';
import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';

export const QUARANTINE_STATUS = 'quarantined';
/** aff_sub parsed to a user, but we never minted a link for that user+offer. */
export const UNMATCHED_ATTRIBUTION_REASON = 'unmatched_attribution';
/** aff_sub carried no user at all — the signature of a hand-pasted partner
 * link (see "Interaction with admin-pasted tracking links"). Split from the
 * above so ops can triage "possible forgery" apart from "brand has no
 * mintable link yet", which are very different follow-ups. */
export const UNATTRIBUTED_LINK_REASON = 'unattributed_manual_link';
/**
 * aff_sub was the explicit guest sentinel (`user_id:guest`) the app writes for a
 * logged-out click-out. Also unattributable, but EXPECTED — there is no account
 * to credit and no bug to chase. Kept apart from UNATTRIBUTED_LINK_REASON
 * because guest volume is ordinary traffic and would otherwise bury the
 * brand-has-no-mintable-link signal that reason exists to raise.
 */
export const UNATTRIBUTED_GUEST_REASON = 'unattributed_guest_click';
/**
 * Mapper soft-flag for absurd payout/sale magnitudes. Attribution leaves a
 * matched mint through with only `flagged: true`; integrity must still
 * quarantine it. The flag alone keeps the row out of the withdrawable balance
 * only while the #3108 item 4 switch is on (off by default), and other readers,
 * such as purchase points, read `conversion_status` alone.
 */
export const OUT_OF_RANGE_AMOUNT_QUARANTINE_REASON = 'amount_out_of_range';
export const MAX_CONVERSION_AMOUNT = 10_000_000;
/**
 * Postback query strings control `offer_name`. Quest rewards are fee-exempt /
 * uncapped on the balance path when that reserved name is present — they are
 * never minted by Involve postbacks (admin/quest writers set
 * `quest_synthetic_reward: true`). Treat the reserved name on this surface as
 * forged.
 */
export const FORGED_QUEST_REWARD_NAME_REASON = 'forged_quest_reward_name';
const QUEST_REWARD_OFFER_NAME = 'reward_conversion_quest';
/**
 * #3484: the referral bonus row is minted by GoGoCash alone (fee-exempt and
 * uncapped on withdrawal), so a feed row that names it is held like a quest
 * name is.
 */
const FORGED_REFERRAL_BONUS_NAME_REASON = 'forged_referral_bonus_name';
/**
 * SEC-9 — the postback is dated more than a day before the member's first
 * tracking link for that offer. A purchase cannot precede its click, and a
 * backdated purchase time is how a row escaped Max cap (the disclosure cutoff
 * is judged on it).
 */
export const PREDATES_MINT_REASON = 'predates_mint';
/**
 * SEC-9 — an Involve conversion we had never seen arrived already `approved`.
 * Real approvals follow a pending postback; one that does not is held until
 * the daily authoritative pull (Involve's own API) confirms it.
 */
export const UNCONFIRMED_FIRST_APPROVAL_REASON = 'unconfirmed_first_approval';
/**
 * Postback-trust holds. A later POSTBACK cannot lift them, or replaying the
 * forged postback once would release it; the authoritative pull or a reviewed
 * admin release can.
 */
export const POSTBACK_TRUST_QUARANTINE_REASONS: ReadonlySet<string> = new Set([
  PREDATES_MINT_REASON,
  UNCONFIRMED_FIRST_APPROVAL_REASON,
]);

function quarantineConversion(
  payload: Record<string, unknown>,
  reason: string,
): Record<string, unknown> {
  const rawBase =
    payload.raw &&
    typeof payload.raw === 'object' &&
    !Array.isArray(payload.raw)
      ? (payload.raw as Record<string, unknown>)
      : {};
  // The mapper may have already set flag_reason (e.g. 'amount_out_of_range',
  // 'missing_merchant_id') before this guard runs. The quarantine reason always
  // wins as the primary `flag_reason`, but the prior reason is preserved for ops
  // review, exactly parallel to how `original_conversion_status` preserves the
  // pre-quarantine status. Only added when a prior reason actually existed, so
  // unflagged rows don't gain an undefined-valued key.
  //
  // `flag_reason` IS machine-read — two consumers depend on its exact value:
  // `applyPostbackIntegrityQuarantine` below equality-matches it against
  // OUT_OF_RANGE_AMOUNT_QUARANTINE_REASON, and the provisional score hashes it
  // into `source_payload_hash`. #1714: admin free text used to be $set over it
  // by `TransactionsService.flagTransaction`, destroying the forensic record
  // and changing the score hash on a routine note; admin notes now live in the
  // separate additive `admin_flag_reason`, and nothing outside the machine
  // paths writes `flag_reason`. The machine verdict survives regardless,
  // because the admin path never touches `conversion_status`, which stays
  // 'quarantined' and keeps the row out of every balance query.
  const hasOriginalFlagReason = typeof payload.flag_reason === 'string';
  return {
    ...payload,
    conversion_status: QUARANTINE_STATUS,
    flagged: true,
    flag_reason: reason,
    raw: {
      ...rawBase,
      original_conversion_status: payload.conversion_status,
      ...(hasOriginalFlagReason
        ? { original_flag_reason: payload.flag_reason }
        : {}),
    },
  };
}

/**
 * SEC-9 — hold a postback for one of {@link POSTBACK_TRUST_QUARANTINE_REASONS}.
 *
 * A payload another guard already quarantined keeps its recorded original
 * status (that is what a release restores); only the primary reason changes,
 * and the other guard's reason is kept at `raw.original_flag_reason`.
 */
export function applyPostbackTrustQuarantine(
  payload: Record<string, unknown>,
  reason: string | null,
): Record<string, unknown> {
  if (!reason) return payload;
  if (payload.conversion_status !== QUARANTINE_STATUS) {
    return quarantineConversion(payload, reason);
  }
  if (payload.flag_reason === reason) return payload;
  const rawBase =
    payload.raw &&
    typeof payload.raw === 'object' &&
    !Array.isArray(payload.raw)
      ? (payload.raw as Record<string, unknown>)
      : {};
  return {
    ...payload,
    flagged: true,
    flag_reason: reason,
    raw: {
      ...rawBase,
      ...(typeof payload.flag_reason === 'string'
        ? { original_flag_reason: payload.flag_reason }
        : {}),
    },
  };
}

/**
 * #3114: the member was compensated for this order, so the partner's money for
 * it is already paid. Held here, never releasable: `order_compensated` must
 * never be added to RELEASABLE_QUARANTINE_REASONS, and Release refuses it.
 */
export const ORDER_COMPENSATED_REASON = 'order_compensated';

/**
 * #3114: hold a partner row for an order the member was compensated for.
 *
 * Returns the payload unchanged when a rejection (it pays nobody). Otherwise the
 * row is held as `order_compensated`, except a row already held for a reason that
 * is neither ours nor releasable (an out-of-range amount, a forged reward name):
 * that row keeps its reason. Either way the compensation is recorded on `raw`, so
 * a later write that does not name the order still finds the hold
 * (heldCompensationOf). The writer replaces `raw` wholesale, so every write has
 * to record it again.
 */
export function applyCompensatedOrderHold(
  payload: Record<string, unknown>,
  compensation: { adjustmentId: string | null; compensatedAt: string | null },
): Record<string, unknown> {
  if (isRejectedConversionStatus(payload.conversion_status)) return payload;
  const keepsOwnReason =
    payload.conversion_status === QUARANTINE_STATUS &&
    payload.flag_reason !== ORDER_COMPENSATED_REASON &&
    !isReleasableQuarantineReason(payload.flag_reason);
  const held = keepsOwnReason
    ? payload
    : applyPostbackTrustQuarantine(payload, ORDER_COMPENSATED_REASON);
  const rawBase =
    held.raw && typeof held.raw === 'object' && !Array.isArray(held.raw)
      ? (held.raw as Record<string, unknown>)
      : {};
  return {
    ...held,
    raw: {
      ...rawBase,
      compensation_adjustment_id: compensation.adjustmentId,
      compensated_at: compensation.compensatedAt,
    },
  };
}

export function applyAttributionQuarantine(
  payload: Record<string, unknown>,
  matched: boolean,
  reason: string = UNMATCHED_ATTRIBUTION_REASON,
): Record<string, unknown> {
  if (matched) {
    return payload;
  }
  return quarantineConversion(payload, reason);
}

/**
 * Second gate after attribution. Soft mapper flags and forgeable offer_name
 * values must not remain `approved` when a mint matched: the withdraw gate reads
 * the flag only while the #3108 item 4 switch is on (off by default), and other
 * readers, such as purchase points, key on `conversion_status` alone.
 */
export function applyPostbackIntegrityQuarantine(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (payload.conversion_status === QUARANTINE_STATUS) {
    return payload;
  }
  const amountIsOutOfRange = (value: unknown): boolean => {
    if (value === undefined || value === null || value === '') return false;
    const parsed = typeof value === 'number' ? value : Number(value);
    return !Number.isFinite(parsed) || Math.abs(parsed) > MAX_CONVERSION_AMOUNT;
  };
  if (
    payload.flag_reason === OUT_OF_RANGE_AMOUNT_QUARANTINE_REASON ||
    amountIsOutOfRange(payload.payout) ||
    amountIsOutOfRange(payload.sale_amount)
  ) {
    return quarantineConversion(payload, OUT_OF_RANGE_AMOUNT_QUARANTINE_REASON);
  }
  if (payload.offer_name === QUEST_REWARD_OFFER_NAME) {
    return quarantineConversion(payload, FORGED_QUEST_REWARD_NAME_REASON);
  }
  if (payload.offer_name === REFERRAL_BONUS_OFFER_NAME) {
    return quarantineConversion(payload, FORGED_REFERRAL_BONUS_NAME_REASON);
  }
  return payload;
}
