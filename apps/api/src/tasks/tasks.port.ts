import type { partnerPaidWordToKeep } from 'src/common/partner-paid';
import type {
  buildReferralBonusHook,
  liveReferralBonusPercent,
} from 'src/point/referral-bonus-hook';
import type { CanonicalConversionAddress } from 'src/quest-task-engine/conversion-provider-identity';
import type { OfferMaxCapIndex } from 'src/withdraw/conversion-offer-identity.util';

import type { awardReconciledPurchaseConversion } from './legacy-purchase-writer';
import type {
  LegacyQuestPayoutConfig,
  LegacyRewardManifest,
} from './legacy-reward-manifest';

/**
 * The tasks module's store calls, as a port of the data-access layer (#6401
 * Parts 10a and 10b). `TasksService` reads and writes only through it: the
 * paid-to-approved sweep (10a), and the purchase points, the pending pull and
 * the special points (10b). `MongoTasksAdapter` is the MongoDB side, and every
 * adapter runs `tasks.port.contract.ts`.
 *
 * A conversion comes back as it is stored: every field the row has, with its
 * values as stored. The sweep hands that row to the conversion lifecycle as the
 * payload it re-ingests, and the purchase points hand it to the purchase
 * writer, so a field left out, or an id turned into text, would change what
 * either writes. A conversion's id is its stored `_id`, and it goes back to the
 * port as it came.
 *
 * Three helpers outside this module's own files read and write the store for
 * the purchase points: the purchase writer (`legacy-purchase-writer.ts`, which
 * `point/tasksService.ts` calls too), the referral bonus hook
 * (`point/referral-bonus-hook.ts`) and the offer cap index
 * (`withdraw/conversion-offer-identity.util.ts`). The adapter hands them its
 * own stores, and the caller hands it everything else they take. They move
 * behind a port with the tickets that own their other callers (#6403, #6405).
 * The purchase writer has: it wraps the stores it is handed in
 * `MongoLegacyPurchaseAdapter` and reaches them only through
 * `LegacyPurchasePort` (#6403 Part 15a).
 *
 * A store failure throws. No read answers an empty list or a missing row for a
 * database that is down, and no write resolves when it failed; the one
 * exception is `offerMaxCaps`, which the batch survives (see there). Nothing
 * here runs in a transaction.
 */

/** A conversion's id as the store keeps it, and nothing else of the row. */
export type ConversionRef = { _id: unknown };

/** A conversion as stored: every field the row has, values as stored. */
export type StoredConversion = { _id: unknown } & Record<string, unknown>;

/** The word the partner's paid status leaves on a row before the fold erases it. */
export type PartnerPaidWord = NonNullable<
  ReturnType<typeof partnerPaidWordToKeep>
>;

/**
 * The fields of one journalled transition that the sweep reads. A field the
 * stored transition lacks is absent.
 */
export type ConversionTransition = {
  transition_version?: number;
  to_status?: string;
  quarantined?: boolean;
};

type PurchaseWriterDependencies = Parameters<
  typeof awardReconciledPurchaseConversion
>[1];

/**
 * What one purchase's award takes from the caller: the ledger, the dollar
 * rate, and the inviter's bonus with its rate and the batch's offer caps. The
 * adapter adds the conversions and the members it reads and writes.
 */
export type PurchasePointsCollaborators = Pick<
  PurchaseWriterDependencies,
  | 'pointService'
  | 'thbPerUsd'
  | 'referralBonus'
  | 'referralBonusPercent'
  | 'offerMaxCaps'
>;

/** What the purchase writer answers for one purchase. */
export type PurchasePointsOutcome = Awaited<
  ReturnType<typeof awardReconciledPurchaseConversion>
>;

type ReferralBonusDependencies = Parameters<typeof buildReferralBonusHook>[0];

/**
 * What the inviter's bonus takes from the caller: the programme's settings
 * (absent in a composition without the admin page, which keeps the shipped
 * defaults), and the member notice and analytics callbacks. The adapter adds
 * the members, the fee rates, the referral payouts and the conversions.
 */
export type ReferralBonusCallbacks = Pick<
  ReferralBonusDependencies,
  'rewardSettings' | 'notify' | 'onAttributed'
>;

/** The inviter's bonus for one purchase, as the referral bonus hook pays it. */
export type ReferralBonusHook = ReturnType<typeof buildReferralBonusHook>;

/** The programme's settings reader the referral rate takes, when there is one. */
export type ReferralRewardSettingsReader = Parameters<
  typeof liveReferralBonusPercent
>[0]['rewardSettings'];

/** A pending conversion's partner id, as stored. */
export type PendingConversionId = { conversion_id: unknown };

/**
 * A quest as the store's quest record presents it: every stored field, with
 * the record's casts and defaults applied (on MongoDB, the hydrated document's
 * `toObject()`, the value the special-point checksum has always been taken
 * over). Ids are the store's own.
 */
export type StoredQuest = LegacyQuestPayoutConfig & {
  legacy_payout_config_checksum?: unknown;
  legacy_payout_reconciliation_version?: unknown;
} & Record<string, unknown>;

/** The manifest a special-point round read, which its completion must still match. */
export type SpecialPointManifestFence = {
  manifest_key: string;
  manifest_hash: string;
  quest_config_checksum: string;
};

export abstract class TasksPort {
  /**
   * Every conversion whose status is a spelling of approved other than the
   * canonical `approved`: `approved` or `paid` in any mix of case, with any
   * white space before or after (`paid`, `Paid`, `  PAID  `, `Approved`). The
   * exact `approved`, every other status (`unapproved` and `prepaid`
   * included), a status that is not text and a missing status are absent.
   * Each row holds only the id. No limit and no promised order.
   */
  abstract nonCanonicalApprovedConversionIds(): Promise<ConversionRef[]>;

  /**
   * The conversion with this id, as stored, while its status is still a
   * spelling `nonCanonicalApprovedConversionIds` lists. Null when its status
   * has moved to `approved` or anything else, and when no row has the id.
   */
  abstract nonCanonicalApprovedConversion(
    id: unknown,
  ): Promise<StoredConversion | null>;

  /**
   * Writes `word` onto the conversion with this id, only while its status is
   * still exactly `statusAsRead`, the spelling the sweep read. A row whose
   * status has changed since is left as it is, and so is every other row. The
   * write sets the word's fields and, where the store keeps one, the row's
   * update stamp; no other field changes.
   */
  abstract keepPartnerPaidWord(
    id: unknown,
    statusAsRead: string,
    word: PartnerPaidWord,
  ): Promise<void>;

  /**
   * The transitions journalled for the conversion at `address`: those whose
   * source, provider account and provider conversion id all equal the
   * address's. A transition that differs in any one of the three is absent.
   * No promised order.
   */
  abstract conversionTransitions(
    address: CanonicalConversionAddress,
  ): Promise<ConversionTransition[]>;

  /**
   * Every conversion ready for its purchase points (#6401 Part 10b): its
   * status is exactly `approved` or `paid` (a padded or other-case spelling is
   * absent); `add_point` is not `true`; its payout is a number above 0; its
   * legacy point reconciliation is exactly `ready` at version 1, with a payout
   * key that is text and not empty; it is no payout GoGoCash minted (not
   * flagged a quest reward, and not named as a quest reward or a referral
   * bonus); it names its member, by a `user_id` that is present and not null
   * or by an `aff_sub1` that starts `user_id:`; and it was bought at or after
   * `from` and before `until`, or a run before held it for its member (#5602),
   * whatever its date. Each row as stored. No limit and no promised order.
   */
  abstract purchasesDueForPoints(
    from: Date,
    until: Date,
  ): Promise<StoredConversion[]>;

  /**
   * The live cap fields of every partner offer these conversions join (each
   * as the scan handed it over; its offer, source and catalogue fields are
   * read), keyed by the offer's join key, read once for the batch; a manual
   * catalogue row's offer is not read. It never throws: when the store fails, it calls
   * `warn` once, naming the error's class, and answers undefined, so each
   * partner purchase's inviter bonus fails closed and the nightly sweep comes
   * back for it while the members' own points are still paid.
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
   * store failure rejects.
   */
  abstract awardPurchasePoints(
    conversion: StoredConversion,
    collaborators: PurchasePointsCollaborators,
  ): Promise<PurchasePointsOutcome>;

  /**
   * The partner id of every conversion whose status is exactly `pending`,
   * whose source is `involve`, null or absent, and whose `conversion_id` is a
   * number above 0. One entry per row, holding only its `conversion_id` as
   * stored, so an id two rows share comes twice. No limit and no promised
   * order.
   */
  abstract pendingPartnerConversionIds(): Promise<PendingConversionId[]>;

  /**
   * A quest whose special-point round is due at `now`, or null: closed
   * (`status` exactly `close`); its legacy payout reconciliation exactly
   * `ready` at version 1; no special-point completion stamp; a monthly quest
   * (`quest_type` `ggq`, null or absent) on the legacy reward model
   * (`reward_model` `legacy_v1` or absent); and paid at the campaign's end
   * (`reward_distribution_mode` `campaign_end` or absent), or after its days
   * with its scheduled time at or before `now`. With more than one due, which
   * comes back is not promised: the read has no sort.
   */
  abstract dueSpecialPointQuest(now: Date): Promise<StoredQuest | null>;

  /** The manifest stored under this key, every field as stored, or null. */
  abstract specialPointManifest(
    manifestKey: string,
  ): Promise<LegacyRewardManifest | null>;

  /**
   * Marks the manifest under the fence's key completed at `completedAt`, only
   * while it still has the fence's hash and quest checksum and its status is
   * `ready` or `completed` (a round run again completes it again, and its
   * `completed_at` moves). Writes `status` and `completed_at` and nothing
   * else. Answers `'completed'` when exactly one manifest matched, and
   * `'fence_lost'` when none did: another holder replaced its hash or its
   * checksum, or it was quarantined. Then no row changes.
   */
  abstract completeSpecialPointManifest(
    fence: SpecialPointManifestFence,
    completedAt: Date,
  ): Promise<'completed' | 'fence_lost'>;

  /**
   * Stamps the quest's special points as paid at `paidAt`, only while the
   * quest with this id is still `ready` at version 1, has this config
   * checksum and has no stamp: a quest stamped before keeps its first stamp,
   * and every other quest is left as it is. Writes the stamp and, where the
   * store keeps one, the row's update stamp; no other field changes.
   */
  abstract markSpecialPointsPaid(
    questId: unknown,
    configChecksum: string,
    paidAt: Date,
  ): Promise<void>;
}
