/**
 * #3095, the owner's rule "GGC gets paid = member gets paid" (20 Oct, restated
 * 4 Nov 2026): our own "Shop now" click record is nice to have, not a reason to
 * hold a member's money once the partner itself reports the order for that
 * member.
 *
 * Until now an order that names a member (`aff_sub1` is `user_id:<id>`) but
 * has no click record on our side (`hasIssuedMint` finds no mint) was held as
 * `unmatched_attribution`, by the pull and the postback alike. This is the
 * pull's half of the fix. The partner's own daily report, read through
 * `upsertFromAuthoritativePull`, no longer holds such an order when ALL of
 * these are true:
 *
 * - the switch is on (`PULL_ACCEPTS_NO_CLICK_ORDERS_ENABLED=1`). It is off by
 *   default, and while it is off every write is exactly what it was;
 * - it is the Involve pull. Impact keeps its mint-receipt-only rule (#3111).
 *   The Optimise and AccessTrade pulls run only behind their own switches,
 *   which the founder keeps off (R54), and the evidence and the owner's rule
 *   are about Involve orders;
 * - the report names a member, by a tag we can read (`user_id:<24 hex>`). A
 *   hand-pasted partner link (`unattributed_manual_link`) and a guest
 *   (`unattributed_guest_click`) stay held;
 * - that member is live (`isLiveMember`): the account exists and is not
 *   disabled, anonymized, scheduled for deletion, asked to be deleted or
 *   merged into another account;
 * - the partner has not turned the order down (rejected, cancelled, reversed,
 *   declined): a rejection pays nobody, so it keeps today's hold;
 * - no person has Kept the stored order (`isHoldKept`). A Keep is a reviewer's
 *   decision to keep it held, with a written reason (#3095 allows it as an
 *   outcome); until now the pull only left it held because it always held an
 *   unmatched order, so a rule that stops holding must not undo it.
 *
 * Everything else keeps its hold, and no guard that follows is skipped: the
 * integrity guard (an out-of-range amount, a forged reward name), the
 * compensated-order, flagged-programme and cap-currency holds all still run on
 * the accepted payload. A postback alone is never enough (SEC-9, D35, D36): the
 * postback lane does not call this at all, so a postback still holds a new
 * order until the daily pull confirms it, which is what this lets the pull do.
 *
 * THE RECEIPT. The pull writes the same receipt a reviewed release does
 * (`hold_release`, `by: authoritative_pull`, `reason: unmatched_attribution`),
 * on a top-level field no partner payload can set. It does two jobs. It makes
 * every later write count the order as attributed, so the decision outlives the
 * switch: a pending order is not held again, and a partner rejection of an
 * approved one still lands instead of being refused as a backwards move
 * (#4085 fixed exactly that for reviewed releases). And it is the trusted way
 * to count the orders accepted without a click:
 * `db.conversions.countDocuments({ 'hold_release.by': 'authoritative_pull',
 * 'hold_release.reason': 'unmatched_attribution' })`. `raw` carries the same
 * fact as `attribution_receipt_source`, for reading a row; it is the partner's
 * to write, so nothing decides from it.
 */
import {
  isAccountClosed,
  isAccountDisabled,
} from 'src/admin/wallets/frozen-wallet-refusal';
import { isRejectedConversionStatus } from 'src/common/conversion-status';
import { readMergedPointer } from 'src/user/merged-account';

import {
  AUTHORITATIVE_PULL_RELEASER,
  type HoldReleaseReceipt,
} from './hold-release-receipt';
import { UNMATCHED_ATTRIBUTION_REASON } from './postback-attribution';

/** `raw.attribution_receipt_source` of an order the pull accepted for lack of a click. */
export const NO_CLICK_RECEIPT_SOURCE = 'authoritative_pull_no_click';

/**
 * The member fields `isLiveMember` reads, as an inclusion projection. Read the
 * member lean: a hydrated document drops a merge pointer it cannot cast and
 * reads as "not merged" (money-write skill, section 6).
 */
export const NO_CLICK_MEMBER_PROJECTION = {
  _id: 1,
  disabled: 1,
  anonymized_at: 1,
  deletion_scheduled_for: 1,
  deletion_requested_at: 1,
  merged_into_user_id: 1,
} as const;

/**
 * Whether the switch is on. Only the literal `1` turns it on: unset, `0`,
 * `true`, `' 1'` and any other value keep it off. Read on every ingest write,
 * never at module load, so set the same value on `gogocash-api` (the admin
 * Refresh from partner) and `gogocash-worker` (the nightly pull).
 */
export function noClickAcceptanceEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.PULL_ACCEPTS_NO_CLICK_ORDERS_ENABLED === '1';
}

/**
 * Whether this write could be accepted without a click record, before the
 * member is read: the switch, the network, the adapter, a readable member tag,
 * a status the partner has not turned down and an order no person Kept. Only a
 * write that passes this and would otherwise be held pays for the member read.
 */
export function mayAcceptNoClickOrder(input: {
  enabled: boolean;
  source: string;
  adapter: string | undefined;
  authoritative: boolean | undefined;
  claimedUserId: string | null;
  conversionStatus: unknown;
  /** A person Kept the stored order (`isHoldKept`): their decision stands. */
  kept: boolean;
}): boolean {
  return (
    input.enabled &&
    input.source === 'involve' &&
    input.adapter === 'authoritative_pull' &&
    input.authoritative === true &&
    input.claimedUserId !== null &&
    !isRejectedConversionStatus(input.conversionStatus) &&
    !input.kept
  );
}

/**
 * Whether a member row read through {@link NO_CLICK_MEMBER_PROJECTION} is a
 * live account the partner's order can be credited to. Missing, disabled,
 * closed (anonymized, or a deletion scheduled: `isAccountClosed`), asked to be
 * deleted (the claim attach refuses these too) and merged all say no. A merge
 * pointer that is present but not an id (a blank, a number, a name) says no as
 * well: a merge that cannot be followed is never a live account.
 */
export function isLiveMember(member: unknown): boolean {
  if (!member || typeof member !== 'object' || Array.isArray(member)) {
    return false;
  }
  const row = member as Record<string, unknown>;
  return (
    !isAccountDisabled(row) &&
    !isAccountClosed(row) &&
    row.deletion_requested_at == null &&
    readMergedPointer(row.merged_into_user_id).state === 'none'
  );
}

/** The receipt an accepted order carries from now on. */
export function noClickReceipt(now: Date): HoldReleaseReceipt {
  return {
    at: now,
    by: AUTHORITATIVE_PULL_RELEASER,
    reason: UNMATCHED_ATTRIBUTION_REASON,
  };
}

/**
 * Whether a receipt is the one {@link noClickReceipt} writes. The pull's other
 * receipt (`confirmsHold`, for a SEC-9 hold) has a different reason, and a
 * reviewed release names the person who made it.
 */
export function isNoClickReceipt(receipt: HoldReleaseReceipt | null): boolean {
  return (
    receipt !== null &&
    receipt.by === AUTHORITATIVE_PULL_RELEASER &&
    receipt.reason === UNMATCHED_ATTRIBUTION_REASON
  );
}
