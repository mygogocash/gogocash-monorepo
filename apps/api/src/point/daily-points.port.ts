import type {
  PurchasePointsCollaborators,
  PurchasePointsOutcome,
  ReferralBonusCallbacks,
  ReferralBonusHook,
  ReferralRewardSettingsReader,
  StoredConversion,
} from 'src/tasks/tasks.port';
import type { OfferMaxCapIndex } from 'src/withdraw/conversion-offer-identity.util';

import type {
  ReferralBonusClawbackDeps,
  ReferralBonusClawbackMode,
  ReferralBonusClawbackReport,
} from './referral-bonus-clawback';
import type {
  ReferralBonusSettleDeps,
  ReferralBonusSettleMode,
  ReferralBonusSettleReport,
} from './referral-bonus-settle';
import type { ReferralSweepPlan } from './referral-bonus-sweep';

/**
 * The daily points run (#6403 Parts 2b-1 and 2b-2), as a port of the
 * data-access layer. The points half: the payout repair, which stamps
 * approved purchases payable, and the purchase award, which pays them. The
 * cash half: the sweep of inviter bonuses still owed, the settle step and the
 * clawback. `TasksService` (`point/tasksService.ts`) reads and writes all of
 * them only through it. `MongoDailyPointsAdapter` is the MongoDB side, and
 * every adapter runs `daily-points.port.contract.ts`.
 *
 * A conversion comes back as it is stored: every field the row has, with its
 * values as stored. The repair computes the purchase's payout key from that
 * row, and the purchase writer derives it again before it pays, so a field
 * left out, or an id turned into text, would change what either writes. A
 * conversion's id is its stored `_id`, and it goes back to the port as it
 * came.
 *
 * Five helpers outside this module's own files read and write the store: the
 * purchase writer (`tasks/legacy-purchase-writer.ts`), the referral bonus hook
 * (`point/referral-bonus-hook.ts`), the offer cap index
 * (`withdraw/conversion-offer-identity.util.ts`), the settle step
 * (`point/referral-bonus-settle.ts`) and the clawback
 * (`point/referral-bonus-clawback.ts`). The adapter hands them its own stores,
 * and the caller hands it everything else they take. Who moves them behind a
 * port is still open (#6403 Plan step 2b, question 1). The shapes they share
 * with the tasks module's purchase points are that port's own
 * (`tasks/tasks.port.ts`, #6401 Part 10b).
 *
 * A store failure throws the store's own error. No read answers an empty list
 * for a database that is down, and no write resolves when it failed. The
 * exceptions are `offerMaxCaps`, which the batch survives, and the settle step
 * and the clawback, which count and log a failure by its kind and go on (see
 * each). Nothing here runs in a transaction.
 */

/**
 * The repaired window (`purchaseAwardWindow`): from `windowDays` days of 24
 * hours before `now`, inclusive, up to `now`, exclusive. `windowDays` counts
 * whole days, and at least one.
 */
export type PurchaseAwardWindow = { now: Date; windowDays: number };

/**
 * What the payout repair writes onto a purchase it makes payable: the fields
 * `planPurchasePayoutStamp` plans (the reconciliation status, its version,
 * the payout key, when it was stamped, and the balance-only mark), written as
 * given.
 */
export type PurchasePayableStamp = Readonly<Record<string, unknown>>;

/**
 * Which purchases the award scan reads, by the payout repair's mode
 * (`purchasePayoutRepairMode`).
 *
 * - `purchase_date`, the repair off: bought at or after `from` and before
 *   `until`. This is the scan as it was before the repair existed.
 * - `approval`, the repair on: approved by the network inside the repaired
 *   window or, for a row with no approval date at all, bought inside it.
 *
 * In both, a purchase a run held for its member (#5602) is read whatever its
 * dates, so it is paid once the member is open again.
 */
export type PurchasePointsScan =
  | { window: 'purchase_date'; from: Date; until: Date }
  | ({ window: 'approval' } & PurchaseAwardWindow);

/**
 * What the bonus sweep writes onto an owed purchase after one attempt
 * (`planReferralBonusSweep`): the fields to set and, after a failure, the
 * attempt count to raise. Written as given.
 */
export type ReferralBonusAttempt = ReferralSweepPlan;

/** One settle step: its mode (`off` reads and writes nothing) and the run's clock. */
export type ReferralBonusSettleRun = {
  mode: ReferralBonusSettleMode;
  now: Date;
  batchSize?: number;
};

/**
 * The caller's half of the settle step: the inviter's credit notice and the
 * analytics event, each sent once per promoted bonus, and the logger.
 */
export type ReferralBonusSettleCallbacks = Pick<
  ReferralBonusSettleDeps,
  'notify' | 'analytics' | 'logger'
>;

/** One clawback: its mode and the run's clock. */
export type ReferralBonusClawbackRun = {
  mode: ReferralBonusClawbackMode;
  now: Date;
  batchSize?: number;
};

/** The caller's half of the clawback: the logger and the inviter's notice of a line. */
export type ReferralBonusClawbackCallbacks = Pick<
  ReferralBonusClawbackDeps,
  'logger' | 'notify'
>;

export abstract class DailyPointsPort {
  /**
   * Every conversion the payout repair may stamp payable: its status is
   * exactly `approved` or `paid` (a padded or other-case spelling is
   * absent); `add_point` is not `true`; its payout is a number above 0; its
   * legacy point reconciliation is not exactly `ready` (absent, null, or any
   * other word, `quarantined` included); and the network approved it inside
   * `window` or, for a row with no approval date at all, it was bought inside
   * `window`. A row whose approval date is null matches neither. Each row as
   * stored. No limit and no promised order.
   */
  abstract purchasesToMakePayable(
    window: PurchaseAwardWindow,
  ): Promise<StoredConversion[]>;

  /**
   * Writes `stamp` onto the conversion with this id, only while its
   * `add_point` is not `true` and its reconciliation is not `quarantined`: a
   * purchase paid or quarantined since the repair read it is left as it is,
   * and so is every other row. Writes the stamp's fields and, where the store
   * keeps one, the row's update stamp; no other field changes. An id no row
   * has writes nothing: no row is created.
   */
  abstract makePurchasePayable(
    id: unknown,
    stamp: PurchasePayableStamp,
  ): Promise<void>;

  /**
   * Every conversion ready for its purchase points: its status is exactly
   * `approved` or `paid` (a padded or other-case spelling is absent);
   * `add_point` is not `true`; its payout is a number above 0; its legacy
   * point reconciliation is exactly `ready` at version 1, with a payout key
   * that is text and not empty; it is no payout GoGoCash minted (not flagged
   * a quest reward, and not named as a quest reward or a referral bonus); it
   * names its member, by a `user_id` that is present and not null or by an
   * `aff_sub1` that starts `user_id:`; and it is inside `scan`'s window, or a
   * run held it for its member (#5602), whatever its dates. Each row as
   * stored. No limit and no promised order.
   */
  abstract purchasesDueForPoints(
    scan: PurchasePointsScan,
  ): Promise<StoredConversion[]>;

  /**
   * The live cap fields of every partner offer these conversions join (each
   * as the scan handed it over; its offer, source and catalogue fields are
   * read), keyed by the offer's join key, read once for the batch; a manual
   * catalogue row's offer is not read. It never throws: when the store fails,
   * it calls `warn` once, naming the error's class, and answers undefined, so
   * each partner purchase's inviter bonus fails closed and the nightly sweep
   * comes back for it while the members' own points are still paid. A store
   * that keeps no offers answers undefined the same way, and warns nothing.
   */
  abstract offerMaxCaps(
    conversions: readonly Record<string, unknown>[],
    warn: (message: string) => void,
  ): Promise<OfferMaxCapIndex | undefined>;

  /**
   * The inviter's bonus for one purchase, paid over this store's members, fee
   * rates, referral payouts and conversions, with the caller's callbacks.
   */
  abstract referralBonusHook(
    callbacks: ReferralBonusCallbacks,
  ): ReferralBonusHook;

  /**
   * The referral rate in force each time the answer is called: the settings'
   * inviter percent, or, with no settings reader, the referral percent of
   * this store's fee rates.
   */
  abstract referralBonusPercent(
    rewardSettings: ReferralRewardSettingsReader,
  ): () => Promise<number>;

  /**
   * Awards one purchase's points with the purchase writer, over this store's
   * conversions and members: the hold for a closed, disabled or frozen member,
   * the frozen amount, the credit through the caller's ledger, the completion
   * fence and the inviter's bonus. Answers what the writer answers, and a
   * store failure rejects, as does a failure of the caller's ledger.
   */
  abstract awardPurchasePoints(
    conversion: StoredConversion,
    collaborators: PurchasePointsCollaborators,
  ): Promise<PurchasePointsOutcome>;

  /**
   * The purchases whose inviter bonus is still owed and due another attempt:
   * its status is exactly `approved` or `paid` (a padded or other-case
   * spelling is absent); `add_point` is `true`; its legacy point
   * reconciliation is exactly `completed`; its bonus dispatch is `pending` or
   * `failed`; it has spent fewer than eight attempts
   * (`REFERRAL_DISPATCH_MAX_ATTEMPTS`) or has no attempt count at all; its next
   * attempt is at or before `now`, or it has none at all (a null count or a
   * null next attempt is neither); and its id, as text, is not one of
   * `tried`. At most 200 (`REFERRAL_DISPATCH_SWEEP_LIMIT`), in no promised
   * order. Each row as stored.
   */
  abstract owedReferralBonuses(
    now: Date,
    tried: ReadonlySet<string>,
  ): Promise<StoredConversion[]>;

  /**
   * Writes `attempt` onto the conversion with this id, whatever its state:
   * its fields to set and, where it has one, its count to raise (a row with
   * no count starts from 0). Writes those fields and, where the store keeps
   * one, the row's update stamp; no other field changes, and no other row.
   * An id no row has writes nothing: no row is created.
   */
  abstract recordReferralBonusAttempt(
    id: unknown,
    attempt: ReferralBonusAttempt,
  ): Promise<void>;

  /**
   * One settle step over this store's pending inviter bonuses, their friend
   * orders and their payout rows, by the settle helper
   * (`point/referral-bonus-settle.ts`), with the caller's callbacks: a bonus
   * whose friend order is partner-paid and approved is promoted (the notice
   * and the analytics event once each), one whose order was rejected is voided
   * and its slot freed, and the rest wait. Answers the helper's report. `off`
   * reads and writes nothing. A store failure does not throw: it is counted in
   * `failed` and logged by its kind, and the step goes on.
   */
  abstract settleReferralBonuses(
    callbacks: ReferralBonusSettleCallbacks,
    run: ReferralBonusSettleRun,
  ): Promise<ReferralBonusSettleReport>;

  /**
   * Whether this store keeps the inviters' wallet lines, which the clawback
   * writes. The clawback is asked to run only when this answers true.
   */
  abstract clawbackWired(): boolean;

  /**
   * One clawback over this store's paid inviter bonuses, their friend orders,
   * payout rows and the inviters' wallet lines, by the clawback helper
   * (`point/referral-bonus-clawback.ts`), with the caller's callbacks: a bonus
   * whose friend order ended rejected or carries an open partner reversal is
   * taken back with a debit line (`apply` only), and one whose reversal was
   * restored is given back with a credit line (every mode but `dry-run`).
   * Answers the helper's report. A store failure does not throw: it is counted
   * in `failed` and logged by its kind, and the clawback goes on. Ask it only
   * when `clawbackWired()` answers true.
   */
  abstract clawBackReferralBonuses(
    callbacks: ReferralBonusClawbackCallbacks,
    run: ReferralBonusClawbackRun,
  ): Promise<ReferralBonusClawbackReport>;
}
