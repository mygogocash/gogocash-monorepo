import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, QueryFilter } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import {
  anomalousApprovedConversionStatusMongoMatch,
  approvedConversionStatusMongoMatch,
  CANONICAL_APPROVED_CONVERSION_STATUS,
} from 'src/common/conversion-status';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  buildReferralBonusHook,
  liveReferralBonusPercent,
} from 'src/point/referral-bonus-hook';
import {
  Quest,
  QuestRewardDistributionMode,
} from 'src/point/schemas/quest.schema';
import { ReferralPayout } from 'src/point/schemas/referral-payout.schema';
import type { CanonicalConversionAddress } from 'src/quest-task-engine/conversion-provider-identity';
import { QuestConversionTransition } from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
import { User } from 'src/user/schemas/user.schema';
import {
  type ConversionCapIdentity,
  type OfferMaxCapIndex,
  tryLoadOfferMaxCapIndex,
} from 'src/withdraw/conversion-offer-identity.util';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  awardReconciledPurchaseConversion,
  legacyPurchaseReadyFilter,
  purchaseWindowOrHeld,
} from './legacy-purchase-writer';
import { legacyQuestRewardFilter } from './legacy-reward-identity';
import type { LegacyRewardManifest } from './legacy-reward-manifest';
import { PostgresTasksAdapter } from './tasks.postgres.adapter';
import {
  TasksPort,
  type ConversionRef,
  type ConversionTransition,
  type PartnerPaidWord,
  type PendingConversionId,
  type PurchasePointsCollaborators,
  type PurchasePointsOutcome,
  type ReferralBonusCallbacks,
  type ReferralBonusHook,
  type ReferralRewardSettingsReader,
  type SpecialPointManifestFence,
  type StoredConversion,
  type StoredQuest,
} from './tasks.port';

type StoredRow = Record<string, unknown>;

/**
 * Every stored spelling of approved that is NOT already canonical, as the
 * backfill migration scopes it. A fresh object on every call, because Mongoose
 * changes the filter it is given.
 *
 * TOLERANT here on purpose: this is the remediation sweep, not a hot read.
 * With the exact read matcher it could never find a 'Paid' or '  PAID  ' row,
 * so those rows could never be journaled, and the backfill would then skip
 * them for lacking a transition. Deadlock. The `$ne` is load-bearing: without
 * it the sweep would re-ingest every already-canonical row through the
 * lifecycle.
 */
const nonCanonicalApprovedStatus = () => ({
  ...anomalousApprovedConversionStatusMongoMatch(),
  $ne: CANONICAL_APPROVED_CONVERSION_STATUS,
});

/**
 * The closed legacy quests whose special-point round is due at `now`, moved
 * from `TasksService` (#6401 Part 10b) unchanged.
 */
function rewardDistributionDueFilter(now: Date): QueryFilter<Quest> {
  return {
    status: 'close',
    legacy_payout_reconciliation_status: 'ready',
    legacy_payout_reconciliation_version: 1,
    legacy_special_point_completed_at: { $exists: false },
    $and: [
      legacyQuestRewardFilter(),
      {
        $or: [
          { reward_distribution_mode: { $exists: false } },
          {
            reward_distribution_mode:
              'campaign_end' as QuestRewardDistributionMode,
          },
          {
            reward_distribution_mode:
              'after_days' as QuestRewardDistributionMode,
            reward_distribution_scheduled_at: { $lte: now },
          },
        ],
      },
    ],
  } as QueryFilter<Quest>;
}

/** The listed fields a row has. A field it lacks stays absent. */
function present<K extends string>(
  row: StoredRow,
  fields: readonly K[],
): Partial<Record<K, unknown>> {
  const copy: Partial<Record<K, unknown>> = {};
  for (const field of fields) {
    if (field in row) copy[field] = row[field];
  }
  return copy;
}

/**
 * `TasksPort` on MongoDB (#6401 Parts 10a and 10b). The commands are the ones
 * `TasksService` sent before the move, call for call: the same filters,
 * selections, options and lean or hydrated reads, no sort, no limit beyond
 * `findOne`'s, no `maxTimeMS` and no `.exec()`. A conversion comes back as the
 * lean row, so the payload the sweep re-ingests, and the purchase the writer
 * pays, are the stored rows they were before, ObjectIds and all, and an id goes
 * back into a filter as it came. The paid word and the quest stamp are written
 * through the models, so the schemas' timestamps still stamp `updatedAt`; the
 * special-point manifest is read and fenced on the raw collection, as before.
 * The purchase writer, the referral bonus hook and the offer cap index get this
 * adapter's models, in the slots the service filled before. A store error
 * reaches the caller as it came, except where the offer cap index catches it,
 * as it always did.
 */
@Injectable()
export class MongoTasksAdapter extends TasksPort {
  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(QuestConversionTransition.name)
    private readonly questConversionTransitionModel: Model<QuestConversionTransition>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
    @InjectModel(Quest.name)
    private readonly questModel: Model<Quest>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(FeeRate.name)
    private readonly feeRateModel: Model<FeeRate>,
    @InjectModel(ReferralPayout.name)
    private readonly referralPayoutModel: Model<ReferralPayout>,
  ) {
    super();
  }

  async nonCanonicalApprovedConversionIds(): Promise<ConversionRef[]> {
    const rows = (await this.conversionModel
      .find({ conversion_status: nonCanonicalApprovedStatus() }, { _id: 1 })
      .lean()) as unknown as StoredRow[];
    return rows.map((row) => ({ _id: row._id }));
  }

  async nonCanonicalApprovedConversion(
    id: unknown,
  ): Promise<StoredConversion | null> {
    return (await this.conversionModel
      .findOne({
        _id: id,
        conversion_status: nonCanonicalApprovedStatus(),
      } as never)
      .lean()) as unknown as StoredConversion | null;
  }

  async keepPartnerPaidWord(
    id: unknown,
    statusAsRead: string,
    word: PartnerPaidWord,
  ): Promise<void> {
    await this.conversionModel.updateOne(
      { _id: id, conversion_status: statusAsRead } as never,
      { $set: word },
    );
  }

  async conversionTransitions(
    address: CanonicalConversionAddress,
  ): Promise<ConversionTransition[]> {
    const rows = (await this.questConversionTransitionModel
      .find(
        {
          source: address.source,
          provider_account: address.provider_account,
          provider_conversion_id: address.provider_conversion_id,
        },
        { transition_version: 1, to_status: 1, quarantined: 1 },
      )
      .lean()) as unknown as StoredRow[];
    return rows.map(
      (row) =>
        present(row, [
          'transition_version',
          'to_status',
          'quarantined',
        ]) as ConversionTransition,
    );
  }

  async purchasesDueForPoints(
    from: Date,
    until: Date,
  ): Promise<StoredConversion[]> {
    return (await this.conversionModel
      .find({
        // Every stored spelling: see tasksService.handleCron. A legacy `paid`
        // row missed here never receives purchase points.
        conversion_status: approvedConversionStatusMongoMatch(),
        add_point: { $ne: true },
        payout: { $gt: 0 },
        ...legacyPurchaseReadyFilter,
        $and: [
          {
            $or: [
              { user_id: { $exists: true, $ne: null } },
              { aff_sub1: { $regex: '^user_id:' } },
            ],
          },
          // #5602: a purchase held for its member is scanned whatever its
          // age, so it is paid once the member is open again.
          purchaseWindowOrHeld({
            datetime_conversion: { $gte: from, $lt: until },
          }),
        ],
      })
      .lean()) as unknown as StoredConversion[];
  }

  async offerMaxCaps(
    conversions: readonly Record<string, unknown>[],
    warn: (message: string) => void,
  ): Promise<OfferMaxCapIndex | undefined> {
    return await tryLoadOfferMaxCapIndex(
      this.offerModel as never,
      conversions as readonly ConversionCapIdentity[],
      warn,
    );
  }

  referralBonusHook(callbacks: ReferralBonusCallbacks): ReferralBonusHook {
    return buildReferralBonusHook({
      userModel: this.userModel,
      feeRateModel: this.feeRateModel,
      referralPayoutModel: this.referralPayoutModel,
      conversionModel: this.conversionModel,
      rewardSettings: callbacks.rewardSettings,
      notify: callbacks.notify,
      onAttributed: callbacks.onAttributed,
    });
  }

  referralBonusPercent(
    rewardSettings: ReferralRewardSettingsReader,
  ): () => Promise<number> {
    return liveReferralBonusPercent({
      feeRateModel: this.feeRateModel as never,
      rewardSettings,
    } as never);
  }

  async awardPurchasePoints(
    conversion: StoredConversion,
    collaborators: PurchasePointsCollaborators,
  ): Promise<PurchasePointsOutcome> {
    return await awardReconciledPurchaseConversion(conversion as never, {
      conversionModel: this.conversionModel as never,
      pointService: collaborators.pointService,
      userModel: this.userModel as never,
      thbPerUsd: collaborators.thbPerUsd,
      referralBonus: collaborators.referralBonus,
      referralBonusPercent: collaborators.referralBonusPercent,
      offerMaxCaps: collaborators.offerMaxCaps,
    });
  }

  async pendingPartnerConversionIds(): Promise<PendingConversionId[]> {
    const rows = (await this.conversionModel
      .find(
        {
          conversion_status: 'pending',
          source: { $in: ['involve', null] },
          conversion_id: { $gt: 0 },
        },
        { conversion_id: 1 },
      )
      .lean()) as unknown as StoredRow[];
    return rows.map((row) => ({ conversion_id: row.conversion_id }));
  }

  async dueSpecialPointQuest(now: Date): Promise<StoredQuest | null> {
    // Hydrated, as before: the checksum has always been taken over the
    // document's toObject(), which carries the schema's casts and defaults.
    const quest = await this.questModel.findOne(
      rewardDistributionDueFilter(now),
    );
    return quest === null ? null : (quest.toObject() as unknown as StoredQuest);
  }

  /**
   * The raw collection the special-point manifests are read and fenced in, on
   * the quest model's database, as the service reached it before the move.
   */
  private manifestCollection() {
    return this.questModel.db.collection<LegacyRewardManifest>(
      'legacyrewardmanifests',
    );
  }

  async specialPointManifest(
    manifestKey: string,
  ): Promise<LegacyRewardManifest | null> {
    return await this.manifestCollection().findOne({
      manifest_key: manifestKey,
    });
  }

  async completeSpecialPointManifest(
    fence: SpecialPointManifestFence,
    completedAt: Date,
  ): Promise<'completed' | 'fence_lost'> {
    const completion = await this.manifestCollection().updateOne(
      {
        manifest_key: fence.manifest_key,
        manifest_hash: fence.manifest_hash,
        quest_config_checksum: fence.quest_config_checksum,
        status: { $in: ['ready', 'completed'] },
      },
      { $set: { status: 'completed', completed_at: completedAt } },
    );
    // Exactly one, as before: the round's completion fence holds only then.
    return completion.matchedCount === 1 ? 'completed' : 'fence_lost';
  }

  async markSpecialPointsPaid(
    questId: unknown,
    configChecksum: string,
    paidAt: Date,
  ): Promise<void> {
    await this.questModel.findOneAndUpdate(
      {
        _id: questId,
        legacy_payout_reconciliation_status: 'ready',
        legacy_payout_reconciliation_version: 1,
        legacy_payout_config_checksum: configChecksum,
        legacy_special_point_completed_at: { $exists: false },
      } as never,
      { $set: { legacy_special_point_completed_at: paidAt } },
      { returnDocument: 'after' },
    );
  }
}

/**
 * The tasks port, routed by `resolveDataStoreConfig()` for the tasks module.
 * In `postgres` mode `POSTGRES_POOL` is required (fails closed if missing);
 * in `mongo` mode all seven Mongoose models must be available.
 */
export const TASKS_PORT_PROVIDER: Provider = {
  provide: TasksPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(QuestConversionTransition.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(Quest.name), optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(FeeRate.name), optional: true },
    { token: getModelToken(ReferralPayout.name), optional: true },
  ],
  useFactory: (
    pool?: Pool,
    conversionModel?: Model<Conversion>,
    questConversionTransitionModel?: Model<QuestConversionTransition>,
    offerModel?: Model<Offer>,
    questModel?: Model<Quest>,
    userModel?: Model<User>,
    feeRateModel?: Model<FeeRate>,
    referralPayoutModel?: Model<ReferralPayout>,
  ): TasksPort => {
    if (resolveDataStoreConfig().store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresTasksAdapter(pool);
    }
    if (
      !conversionModel ||
      !questConversionTransitionModel ||
      !offerModel ||
      !questModel ||
      !userModel ||
      !feeRateModel ||
      !referralPayoutModel
    ) {
      throw new Error('Mongoose models must be provided for MongoTasksAdapter');
    }
    return new MongoTasksAdapter(
      conversionModel,
      questConversionTransitionModel,
      offerModel,
      questModel,
      userModel,
      feeRateModel,
      referralPayoutModel,
    );
  },
};
