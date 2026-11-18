import type {
  ConversionCapIdentity,
  OfferMaxCapIndex,
} from 'src/withdraw/conversion-offer-identity.util';
import type { PurchaseTermsFields } from 'src/withdraw/withdraw-conversion-cap';

/**
 * The referral digests' reads, as a port of the data-access layer (#6401
 * Part 11). Two services go through it: the daily digest of referral bonuses
 * still waiting for their friend's purchase to be paid
 * (`ReferralBonusPendingDigestService`), and the nightly figure of inviter
 * bonuses owed and unpaid (`ReferralDebtReportService`).
 * `MongoReferralDigestsAdapter` is the MongoDB side, and every adapter runs
 * `referral-digests.port.contract.ts`.
 *
 * Every method is a read. A store failure throws: no method answers an empty
 * list, a zero, a default or a missing row for a database that is down. The
 * digest turns a failure into its `failed` status and the report into null.
 *
 * The conversions, the fee singleton and the offers are records other modules
 * own. This module reads them in its own adapter (#6402 question 2, option A),
 * with the queries it always sent. Three of the reads are made by helpers of
 * those modules that take a model (`readFriendOrders`,
 * `resolveReferralBonusPercent` and `loadOfferMaxCapIndex`): the adapter hands
 * them its own models, so their queries stay theirs.
 *
 * No method returns a store type. A row has exactly the fields its caller
 * reads, each as stored: a field the stored row lacks is absent, and no store
 * id comes back.
 */

/**
 * A referral bonus still pending after the digest's cutoff. Its payout key is
 * always text. The friend's purchase id comes as stored, and only a number
 * pairs the bonus with a friend order.
 */
export type WaitingReferralBonus = {
  referral_bonus_payout_key: string;
  referral_bonus_source_conversion_id?: unknown;
};

/**
 * One stored friend order, with the one field the digest reads: its source,
 * as stored. Absent when the order has none.
 */
export type FriendOrder = { source?: unknown };

/**
 * The friend orders of some bonuses, keyed as `readFriendOrders` keys them
 * (by the network's purchase id and the purchase's payout key, together), so
 * `friendOrderFor` pairs each bonus with its order. A key holds every stored
 * order that matches it: two stored rows for one order stay two.
 */
export type FriendOrders = Map<string, FriendOrder[]>;

/**
 * The fee singleton's two fields the valuation reads, each as stored: the fee
 * percent (`system`) and the global Max cap (`max_cap`).
 */
export type FeeSettings = { system?: unknown; max_cap?: unknown };

/**
 * A purchase the payout writer marked, with exactly the fields the debt
 * report reads, each as stored: the mark, the purchase's status, payout and
 * times (`createdAt` judges an undated purchase, SEC-9), which catalogue row
 * owns its Max cap (#2847), and its saved brand terms (#3106).
 */
export type MarkedPurchase = ConversionCapIdentity &
  PurchaseTermsFields & {
    referral_bonus_dispatch_status?: unknown;
    referral_bonus_dispatch_outcome?: unknown;
    referral_bonus_dispatch_next_attempt_at?: unknown;
    referral_bonus_dispatch_percent?: unknown;
    conversion_status?: unknown;
    payout?: unknown;
    createdAt?: unknown;
    updatedAt?: unknown;
  };

export abstract class ReferralDigestsPort {
  /**
   * Every referral bonus still waiting at `cutoff`: a conversion whose offer
   * name is the referral-bonus name, whose status is `pending`, whose payout
   * key is text, and whose `datetime_conversion` is a date before `cutoff`.
   * A bonus minted exactly at `cutoff` or later, one with no mint date, one in
   * another status, one with no payout key or a key that is not text, and a
   * purchase that is not a bonus are absent. Oldest first, and bonuses minted
   * at the same time in the order of their store ids. There is no limit: the
   * digest counts the whole backlog.
   */
  abstract waitingBonuses(cutoff: Date): Promise<WaitingReferralBonus[]>;

  /**
   * The friend orders `bonuses` name, read in one query as the settle step
   * reads them (`readFriendOrders`): every conversion whose network purchase id
   * is one a bonus names and whose payout key is one a bonus's key was minted
   * from, grouped by both together. A bonus whose purchase id is not a number,
   * or whose payout key is not a bonus key, names no order. With no bonus that
   * names one, the answer is empty.
   */
  abstract friendOrders(
    bonuses: readonly WaitingReferralBonus[],
  ): Promise<FriendOrders>;

  /** The fee singleton's fee percent and global Max cap, or null with no singleton. */
  abstract feeSettings(): Promise<FeeSettings | null>;

  /**
   * The inviter's share in force now (`resolveReferralBonusPercent`): the fee
   * singleton's `referral_bonus_percent` when it is a finite number, and the
   * default share otherwise, a missing singleton included.
   */
  abstract referralBonusPercent(): Promise<number>;

  /**
   * Every conversion the payout writer has marked: one whose
   * `referral_bonus_dispatch_status` is present, a null included. There is no
   * limit and no promised order.
   */
  abstract markedPurchases(): Promise<MarkedPurchase[]>;

  /**
   * How many conversions finished their reconciliation (its status is
   * `completed`) and were last written at or after `since`. A conversion
   * written a millisecond before `since`, or with a write time that is not a
   * date, is not counted; a marked purchase counts like any other.
   */
  abstract countFinishedPurchases(since: Date): Promise<number>;

  /**
   * The live Max cap fields of every partner offer `purchases` join, read in
   * ONE query whatever their number (`loadOfferMaxCapIndex`), keyed as
   * `conversionOfferJoin` joins a purchase to its offer. A manual purchase is
   * valued on its own snapshot and joins none. With no purchase that joins an
   * offer, the answer is empty.
   */
  abstract offerMaxCaps(
    purchases: readonly MarkedPurchase[],
  ): Promise<OfferMaxCapIndex>;
}
