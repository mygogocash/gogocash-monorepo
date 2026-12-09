import type { ReferralSweepPlan } from 'src/point/referral-bonus-sweep';

/**
 * #6403 Part 15a: the legacy purchase writer (`legacy-purchase-writer.ts`)
 * reads and writes the purchase row and reads its member only through this
 * port. The writer still decides everything: whether to pay, hold or skip,
 * the amount, the order of its steps and what each answer means. Each method
 * here is one read or one write it sent before the move. #6403 Part 15b: the
 * reversal (`legacy-purchase-reversal.ts`) claims its row through
 * `claimReversal` and reads the claim's winner through `purchaseRow`, and it
 * too keeps every decision.
 *
 * A purchase row is addressed by its `_id`, matched by equality exactly as
 * given (an `ObjectId` matches only an equal `ObjectId`). No method creates a
 * row: a write whose row is gone, or no longer matches its conditions,
 * changes nothing. A store failure rejects; no method answers empty, null or
 * a refusal when the database fails.
 */

/** The reconciliation version a payable purchase row carries. */
export const LEGACY_PURCHASE_RECONCILIATION_VERSION = 1;

/** A purchase row as a plain object, exactly as stored (ids stay `ObjectId`). */
export type LegacyPurchaseRow = Record<string, unknown>;

/**
 * The member fields the writer's hold reads, as stored, and the member's
 * `_id`; any field the member does not store is absent.
 */
export type MemberCreditStateRow = {
  _id?: unknown;
  wallet_frozen?: unknown;
  anonymized_at?: unknown;
  deletion_scheduled_for?: unknown;
  disabled?: unknown;
};

/** Why a purchase is held for its member (#5602). */
export type PurchasePointsHoldReason = 'closed' | 'disabled' | 'frozen';

/** The conditions every fenced write names besides the row's `_id`. */
type PurchaseFence = {
  id: unknown;
  /** The payout key the writer derived from the row's identity. */
  payoutKey: string;
};

export type PurchaseHold = PurchaseFence & {
  reason: PurchasePointsHoldReason;
  /** The hold time to keep when the row has none or a later one. */
  heldAt: Date;
};

export type PurchaseAmountFreeze = PurchaseFence & {
  /** The whole-number Point amount to freeze. */
  amount: number;
};

export type PurchaseCompletion = PurchaseFence & {
  /** The frozen amount the row must still hold. */
  amount: number;
  completedAt: Date;
  /**
   * The inviter's bonus owed from this completion, or null when no bonus
   * hook is wired (the completion then writes no dispatch field).
   * `pinnedPercent` is the referral rate in force now, when it was read.
   */
  referralBonus: { pinnedPercent?: number } | null;
};

export type PurchaseReversalClaim = PurchaseFence & {
  /**
   * The network status the reversal checked, exactly as its snapshot holds it
   * (padding and case kept): the row must still store this very value.
   */
  conversionStatus: string;
  /** The frozen amount the row must still hold. */
  amount: number;
  /** The reversal's own key, written on the row it claims. */
  reversalKey: string;
  reversedAt: Date;
};

export abstract class LegacyPurchasePort {
  /**
   * The member with this id (a 24-character hex id), reading only the
   * credit-state fields of `MemberCreditStateRow` and `_id`, as stored (no
   * casts, no defaults); null when no member has that id.
   */
  abstract memberCreditState(
    userId: string,
  ): Promise<MemberCreditStateRow | null>;

  /**
   * Records the member hold on a purchase that is still unpaid (`add_point`
   * not `true`, which a missing field also is), still `ready` and still under
   * this payout key: the hold time becomes the earlier of the stored one and
   * `heldAt` (a row without one takes `heldAt`), and the reason becomes
   * `reason`. A row that fails a condition, or is gone, changes nothing, and
   * the caller is not told which.
   */
  abstract recordPurchaseHold(hold: PurchaseHold): Promise<void>;

  /**
   * Freezes the amount of a purchase that is still `ready`, at
   * `LEGACY_PURCHASE_RECONCILIATION_VERSION`, under this payout key, and has
   * no stored amount (a stored null is an amount). Answers `'frozen'` when
   * this call stored it, and `'lost'` otherwise: a rival froze it first, a
   * condition no longer holds, or the row is gone. `'lost'` changes nothing.
   */
  abstract freezePurchaseAmount(
    freeze: PurchaseAmountFreeze,
  ): Promise<'frozen' | 'lost'>;

  /** The purchase row with this `_id`, every field as stored; null when none. */
  abstract purchaseRow(id: unknown): Promise<LegacyPurchaseRow | null>;

  /**
   * Completes a purchase that is still `ready`, at
   * `LEGACY_PURCHASE_RECONCILIATION_VERSION`, under this payout key, holding
   * exactly this amount: it becomes `add_point: true` and `completed` at
   * `completedAt`, and when a bonus is owed it is marked `pending` with no
   * attempt spent (and the pinned rate, when there is one). Answers
   * `'completed'` when a row matched, and `'lost'` when none did; `'lost'`
   * changes nothing.
   */
  abstract completePurchase(
    completion: PurchaseCompletion,
  ): Promise<'completed' | 'lost'>;

  /**
   * Writes the inviter's bonus dispatch plan on the purchase with this `_id`:
   * the plan's `$set` fields as given, and its `$inc` counters raised by the
   * given step (a missing counter counts from 0). An id no row has writes
   * nothing: no row is created.
   */
  abstract recordReferralBonusDispatch(
    id: unknown,
    plan: ReferralSweepPlan,
  ): Promise<void>;

  /**
   * Claims the reversal of a purchase that is still `completed`, still
   * credited (`add_point: true`), still under `conversionStatus`, still frozen
   * at exactly `amount` and still under this payout key: it becomes
   * `quarantined` and stores `reversalKey` and `reversedAt`. Answers
   * `'claimed'` when a row matched, and `'lost'` when none did: a condition no
   * longer holds, an earlier claim already quarantined it, or the row is
   * gone. `'lost'` changes nothing, and the caller is not told which.
   */
  abstract claimReversal(
    claim: PurchaseReversalClaim,
  ): Promise<'claimed' | 'lost'>;
}
