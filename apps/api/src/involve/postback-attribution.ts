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
import { systemFlag } from 'src/common/transaction-flag-source';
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
  //
  // #5305: the hold is the system's own flag (`systemFlag` stamps
  // `flag_source`), so the Transactions row says so and an admin's Remove flag
  // can be refused for it.
  const hasOriginalFlagReason = typeof payload.flag_reason === 'string';
  return {
    ...payload,
    conversion_status: QUARANTINE_STATUS,
    ...systemFlag(reason),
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
    // #5305: the system's own flag.
    ...systemFlag(reason),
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

/**
 * #3118 item 5 (founder decision, 30 Oct 2026): a purchase through a link a
 * member already holds, to a programme later marked "Partner allows cashback:
 * No", is held for review. It is neither credited nor rejected. Only an order
 * first stored while the programme is marked No is held, so an order stored
 * before the flag keeps paying (`holdFlaggedProgrammeOrder`,
 * conversion-ingest.service.ts). The hold runs only while the opt-in switch is
 * on (`programmeNoCashbackHoldEnabled`); off, every write is today's.
 *
 * Not in RELEASABLE_QUARANTINE_REASONS yet: the admin keeps its own copy of that
 * list, and an admin test pins the two lists together, so Release and Keep for
 * this hold come with the admin change. Until then a held order stays held while
 * the switch is on, and its member sees it as On hold.
 */
export const PROGRAMME_CASHBACK_NOT_ALLOWED_REASON =
  'programme_cashback_not_allowed';

/**
 * #3118 item 5: when the flagged-programme hold was first applied. A top-level
 * field written once, by the ingest only (INTERNAL_ATTRIBUTION_FIELDS strips it
 * from every partner payload), so the hold survives a later write that changes
 * the status or the reason: a partner rejection, another guard's hold, or the
 * flag being removed.
 */
export const PROGRAMME_HOLD_FIELD = 'programme_cashback_held_at';

/**
 * #3118 item 5: the opt-in switch for the flagged-programme hold
 * (knowledge/delivery/kill-switches.md). Only the literal `1` or `true` turns
 * it on; unset, or any other value, keeps today's crediting. Read on every
 * ingest write, so set the same value on gogocash-api and gogocash-worker.
 */
export function programmeNoCashbackHoldEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = env.PROGRAMME_NO_CASHBACK_HOLD_ENABLED;
  return raw === '1' || raw === 'true';
}

/** A hold time stored on a row, or null when it is absent or not a time. */
function holdTimeOf(row: unknown, field: string): Date | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const value = (row as Record<string, unknown>)[field];
  const at =
    value instanceof Date
      ? value
      : typeof value === 'string'
        ? new Date(value)
        : null;
  return at && Number.isFinite(at.getTime()) ? at : null;
}

/** #3118 item 5: when the hold was first applied, or null when it never was. */
export function programmeHoldOf(row: unknown): Date | null {
  return holdTimeOf(row, PROGRAMME_HOLD_FIELD);
}

/**
 * #5438 slice 2 (founder decision C, 4 Nov 2026): a new purchase whose
 * currency is not the one its program's caps were typed in is held for
 * review, as the #3118 hold is. A program's Max cap and upsize Max cap are
 * bare numbers, typed in THB on a THB or blank program and in USD on any
 * other (`adminV2MaxCapCurrency`), and the payout caps each purchase in its
 * own stored currency. So a USD purchase on a THB program with a 1,000 cap
 * would be capped at 1,000 USD. The hold runs only while
 * PROGRAM_CAP_CURRENCY_GUARD_ENABLED is the literal `1`
 * (`holdCapCurrencyOrder`, conversion-ingest.service.ts). Not releasable:
 * Release and Keep for this hold are a later change.
 */
export const CAP_CURRENCY_MISMATCH_REASON = 'cap_currency_mismatch';

/**
 * #5438 slice 2: when the cap-currency hold was first applied. Written once,
 * by the ingest only (INTERNAL_ATTRIBUTION_FIELDS strips it from every partner
 * payload), so the hold follows the row through a later write that changes
 * its status or reason, as `programme_cashback_held_at` does.
 */
export const CAP_CURRENCY_HOLD_FIELD = 'cap_currency_held_at';

/** #5438 slice 2: when the cap-currency hold was first applied, or null. */
export function capCurrencyHoldOf(row: unknown): Date | null {
  return holdTimeOf(row, CAP_CURRENCY_HOLD_FIELD);
}

/**
 * #3118 item 5: hold a partner row for a programme marked "Partner allows
 * cashback: No".
 *
 * A rejection is returned unchanged: it pays nobody. A row held for a reason
 * another review could lift (a releasable reason, or an untagged order a
 * claim-attach could hand to a member) is held as
 * `programme_cashback_not_allowed` instead, and the other reason is kept at
 * `raw.original_flag_reason`, so neither path can pay it before this review. A
 * row held for any other reason (an out-of-range amount, a forged reward name,
 * an activation mismatch, an order already compensated) keeps that reason.
 */
export function applyFlaggedProgrammeHold(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  return applyProgrammeReviewHold(
    payload,
    PROGRAMME_CASHBACK_NOT_ALLOWED_REASON,
  );
}

/**
 * #5438 slice 2: hold a partner row whose currency is not the one its
 * program's caps were typed in, by the rules `applyFlaggedProgrammeHold`
 * uses: a rejection is unchanged, a releasable or untagged hold is taken
 * over (its reason kept at `raw.original_flag_reason`), and any other hold
 * keeps its reason.
 */
export function applyCapCurrencyHold(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  return applyProgrammeReviewHold(payload, CAP_CURRENCY_MISMATCH_REASON);
}

function applyProgrammeReviewHold(
  payload: Record<string, unknown>,
  reason: string,
): Record<string, unknown> {
  if (isRejectedConversionStatus(payload.conversion_status)) return payload;
  if (
    payload.conversion_status === QUARANTINE_STATUS &&
    payload.flag_reason !== reason &&
    !isReleasableQuarantineReason(payload.flag_reason) &&
    payload.flag_reason !== UNATTRIBUTED_LINK_REASON
  ) {
    return payload;
  }
  return applyPostbackTrustQuarantine(payload, reason);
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
