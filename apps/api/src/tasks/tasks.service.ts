import {
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import mongoose, { Model, QueryFilter, Types } from 'mongoose';
import { InvolveService } from 'src/involve/involve.service';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  Quest,
  QuestRewardDistributionMode,
} from 'src/point/schemas/quest.schema';
import { PointService } from 'src/point/point.service';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import {
  legacyQuestRewardFilter,
  legacySpecialPointKey,
} from './legacy-reward-identity';
import {
  assertLegacyRewardManifest,
  legacyQuestPayoutConfigChecksum,
  legacyRewardManifestKey,
  LegacyRewardManifest,
} from './legacy-reward-manifest';
import { rateCurrencyUSD } from 'src/utils/helper';
import {
  awardReconciledPurchaseConversion,
  legacyPurchaseReadyFilter,
  purchaseWindowOrHeld,
} from './legacy-purchase-writer';
import { Point } from 'src/point/schemas/point.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { ReferralPayout } from 'src/point/schemas/referral-payout.schema';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { buildReferralSignupAttributedHook } from 'src/analytics/referral-analytics.hooks';
import {
  buildReferralBonusHook,
  liveReferralBonusPercent,
} from 'src/point/referral-bonus-hook';
import { ReferralProgrammeService } from 'src/point/referral-programme.service';
import { NotificationService } from 'src/notification/notification.service';
import { User } from 'src/user/schemas/user.schema';
import { buildReferralBonusNotifyHook } from 'src/notification/reward-notify.hooks';
import {
  anomalousApprovedConversionStatusMongoMatch,
  approvedConversionStatusMongoMatch,
  CANONICAL_APPROVED_CONVERSION_STATUS,
} from 'src/common/conversion-status';
import { partnerPaidWordToKeep } from 'src/common/partner-paid';
import { memberLogRef } from 'src/common/member-log-ref';
import {
  canonicalConversionAddress,
  type CanonicalConversionAddress,
} from 'src/quest-task-engine/conversion-provider-identity';
import { QuestConversionTransition } from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
import { QuestTaskTransactionService } from 'src/quest-task-engine/quest-task-transaction.service';
import { tryLoadOfferMaxCapIndex } from 'src/withdraw/conversion-offer-identity.util';
import { assertInvolveReconciliationEnabled } from 'src/admin/involve-reconciliation-gate';

@Injectable()
export class TasksService {
  private readonly logger = new Logger(TasksService.name);

  constructor(
    @InjectModel(Conversion.name) private conversionModel: Model<Conversion>,
    @InjectModel(Offer.name) private offerModel: Model<Offer>,
    @InjectModel(Quest.name) private questModel: Model<Quest>,
    @InjectModel(Point.name) private pointModel: Model<Point>,
    @InjectModel(User.name) private userModel: Model<User>,
    @InjectModel(FeeRate.name) private feeRateModel: Model<FeeRate>,
    @InjectModel(ReferralPayout.name)
    private referralPayoutModel: Model<ReferralPayout>,
    private readonly involveService: InvolveService,
    private readonly conversionIngestService: ConversionIngestService,
    private readonly pointService: PointService,
    private readonly notifications: NotificationService,
    private readonly analytics: AnalyticsService,
    @InjectModel(QuestConversionTransition.name)
    private questConversionTransitionModel: Model<QuestConversionTransition>,
    private readonly questTaskTransactions: QuestTaskTransactionService,
    /*
     * The admin Referral programme settings. @Optional() and LAST, so adding
     * it shifts no existing positional argument and a composition that omits
     * it keeps the shipped defaults rather than failing to boot.
     */
    @Optional()
    private readonly referralProgramme?: ReferralProgrammeService,
  ) {}

  /**
   * The referral rate in force now, resolved from the same source the bonus
   * hook uses. Pinned onto the purchase so an admin edit never reaches
   * backwards into a bonus already earned.
   */
  private referralBonusPercent() {
    return liveReferralBonusPercent({
      feeRateModel: this.feeRateModel as never,
      rewardSettings: this.referralProgramme
        ? () => this.referralProgramme!.rewardSettings()
        : undefined,
    } as never);
  }

  private buildReferralBonusHook() {
    return buildReferralBonusHook({
      userModel: this.userModel,
      feeRateModel: this.feeRateModel,
      referralPayoutModel: this.referralPayoutModel,
      conversionModel: this.conversionModel,
      // The operator's rate, ceiling and conversion limit. @Optional() on the
      // service so a composition that predates the admin page still boots and
      // keeps paying the shipped defaults.
      rewardSettings: this.referralProgramme
        ? () => this.referralProgramme!.rewardSettings()
        : undefined,
      notify: buildReferralBonusNotifyHook(this.notifications),
      onAttributed: buildReferralSignupAttributedHook(this.analytics),
    });
  }

  private rewardDistributionDueFilter(now: Date): QueryFilter<Quest> {
    return {
      status: 'close',
      legacy_payout_reconciliation_status: 'ready',
      legacy_payout_reconciliation_version: 1,
      legacy_special_point_completed_at: mongoose.trusted({ $exists: false }),
      $and: [
        legacyQuestRewardFilter(),
        {
          $or: [
            { reward_distribution_mode: mongoose.trusted({ $exists: false }) },
            {
              reward_distribution_mode:
                'campaign_end' as QuestRewardDistributionMode,
            },
            {
              reward_distribution_mode:
                'after_days' as QuestRewardDistributionMode,
              reward_distribution_scheduled_at: mongoose.trusted({ $lte: now }),
            },
          ],
        },
      ],
    } as QueryFilter<Quest>;
  }

  async changeConversionPaid() {
    // REFUSE if the durable journal is not active. With the task-v2 fence
    // absent and the flag off, ConversionLifecycleService.ingest() takes its
    // legacy branch and rewrites the row to `approved` WITHOUT writing a
    // transition or outbox event. The row then leaves both this sweep's filter
    // and the backfill's non-canonical filter, so residual reads zero and the
    // quest lifecycle event is lost silently and permanently.
    if (!(await this.questTaskTransactions.durableJournalRequired())) {
      throw new ServiceUnavailableException(
        'Quest task-v2 durable journal is not active; sweeping conversion statuses now would ' +
          'canonicalise rows through the legacy path without journaling a transition, losing ' +
          'their quest lifecycle event permanently. Prepare the canonical fence first.',
      );
    }

    // Same scope as the backfill migration: every stored spelling of approved
    // that is NOT already canonical. The `$ne` is load-bearing: without it this
    // would re-ingest every already-canonical row through the lifecycle.
    const candidates = await this.conversionModel
      .find(
        {
          conversion_status: {
            // TOLERANT here on purpose: this is the remediation sweep, not a hot
            // read. With the exact read matcher it could never find a 'Paid' or
            // '  PAID  ' row, so those rows could never be journaled — and the
            // backfill would then skip them for lacking a transition. Deadlock.
            ...anomalousApprovedConversionStatusMongoMatch(),
            $ne: CANONICAL_APPROVED_CONVERSION_STATUS,
          },
        },
        { _id: 1 },
      )
      .lean();

    const upserted: string[] = [];
    const notUpserted: string[] = [];
    const skippedChangedUnderfoot: string[] = [];

    for (const candidate of candidates) {
      // Re-read immediately before writing, and only proceed while the row is
      // STILL non-canonical. The previous shape snapshotted every row up front
      // and then replayed a stale payload with `authoritative: true`, so a
      // postback that reversed a row to `rejected` mid-sweep was forced back to
      // `approved` — making deliberately reversed cashback withdrawable again.
      const fresh = (await this.conversionModel
        .findOne({
          _id: candidate._id,
          conversion_status: {
            // TOLERANT here on purpose: this is the remediation sweep, not a hot
            // read. With the exact read matcher it could never find a 'Paid' or
            // '  PAID  ' row, so those rows could never be journaled — and the
            // backfill would then skip them for lacking a transition. Deadlock.
            ...anomalousApprovedConversionStatusMongoMatch(),
            $ne: CANONICAL_APPROVED_CONVERSION_STATUS,
          },
        })
        .lean()) as unknown as Record<string, unknown> | null;
      if (!fresh) {
        skippedChangedUnderfoot.push(String(candidate._id));
        continue;
      }

      // #3484 S1 review L7. The fold below erases the word `paid`, so an Involve
      // or no-source row keeps it. Written first, while the row still reads paid,
      // and the upsert strips the field, so it can only be written this way.
      const paidWord = partnerPaidWordToKeep(fresh);
      if (paidWord !== null) {
        await this.conversionModel.updateOne(
          {
            _id: candidate._id,
            conversion_status: fresh.conversion_status as string,
          },
          { $set: paidWord },
        );
      }

      const sourcePayload = { ...fresh };
      delete sourcePayload._id;
      delete sourcePayload.__v;
      delete sourcePayload.createdAt;
      delete sourcePayload.updatedAt;
      await this.conversionIngestService.upsertConversion(
        { ...sourcePayload, conversion_status: 'approved' },
        { adapter: 'admin', authoritative: true },
      );

      // canonicalConversionAddress THROWS when a row has neither
      // provider_conversion_id nor conversion_id. Letting that escape would
      // abort the whole sweep with no receipt, leaving every later candidate
      // unswept and the backfill unable to proceed. Such a row can never have
      // been journaled, so report it and continue — same handling the backfill
      // migration already gives identity-less candidates.
      let address: CanonicalConversionAddress;
      try {
        address = canonicalConversionAddress(fresh);
      } catch {
        notUpserted.push(String(candidate._id));
        continue;
      }

      // upsertConversion returns a TRUTHY payload even for quarantined,
      // duplicate and stale outcomes, so its return value proves nothing. Ask
      // the journal instead — and require the LATEST transition, exactly as the
      // backfill migration does. A bare existence check would report success
      // for a row whose old approved transition was followed by a reversal,
      // while the migration then rejects that same row: the operator receipt
      // would claim a success the backfill disagrees with.
      const transitions = await this.questConversionTransitionModel
        .find(
          {
            source: address.source,
            provider_account: address.provider_account,
            provider_conversion_id: address.provider_conversion_id,
          },
          { transition_version: 1, to_status: 1, quarantined: 1 },
        )
        .lean();
      let latest: {
        transition_version?: number;
        to_status?: string;
        quarantined?: boolean;
      } | null = null;
      for (const transition of transitions as Array<{
        transition_version?: number;
        to_status?: string;
        quarantined?: boolean;
      }>) {
        if (
          latest === null ||
          (transition.transition_version ?? 0) >
            (latest.transition_version ?? 0)
        ) {
          latest = transition;
        }
      }
      const journaled =
        latest !== null &&
        latest.to_status === CANONICAL_APPROVED_CONVERSION_STATUS &&
        latest.quarantined !== true;

      if (journaled) {
        upserted.push(String(candidate._id));
      } else {
        notUpserted.push(String(candidate._id));
      }
    }

    return {
      acknowledged: true,
      scanned: candidates.length,
      matchedCount: candidates.length,
      modifiedCount: upserted.length,
      not_upserted: notUpserted,
      skipped_changed_underfoot: skippedChangedUnderfoot,
    };
  }

  async awardApprovedConversionPoints(now = new Date(), windowDays = 30) {
    const from = new Date(now);
    from.setDate(from.getDate() - windowDays);
    const conversions = await this.conversionModel
      .find({
        // Every stored spelling — see tasksService.handleCron. A legacy `paid`
        // row missed here never receives purchase points.
        conversion_status: approvedConversionStatusMongoMatch(),
        add_point: mongoose.trusted({ $ne: true }),
        payout: mongoose.trusted({ $gt: 0 }),
        ...legacyPurchaseReadyFilter,
        $and: [
          {
            $or: [
              { user_id: mongoose.trusted({ $exists: true, $ne: null }) },
              { aff_sub1: mongoose.trusted({ $regex: '^user_id:' }) },
            ],
          },
          // #5602: a purchase held for its member is scanned whatever its
          // age, so it is paid once the member is open again.
          purchaseWindowOrHeld({
            datetime_conversion: mongoose.trusted({ $gte: from, $lt: now }),
          }),
        ],
      })
      .lean();
    const rate = await rateCurrencyUSD();
    const referralBonus = this.buildReferralBonusHook();
    // No cashback.confirmed notice (#3100 review round 1): see tasksService.ts.
    // One offers read for the whole batch (#2847): the inviter's share is
    // taken from what the wallet pays the friend, capped at the shop's live
    // Max cap.
    const offerMaxCaps = await tryLoadOfferMaxCapIndex(
      this.offerModel as never,
      conversions,
      (message) => console.warn(`[TasksService] ${message}`),
    );
    let held = 0;
    for (const conversion of conversions) {
      const result = await awardReconciledPurchaseConversion(conversion, {
        conversionModel: this.conversionModel as never,
        pointService: this.pointService,
        userModel: this.userModel as never,
        thbPerUsd: rate['THB'],
        referralBonus,
        referralBonusPercent: this.referralBonusPercent(),
        offerMaxCaps,
      });
      // #5602: every held row is counted; one line is logged when its hold
      // starts or changes, ids and the reason only.
      if ('skipped' in result && result.skipped === 'member_on_hold') {
        held += 1;
        if (result.hold_recorded) {
          this.logger.warn({
            event: 'purchase_points_held',
            conversion: String(conversion._id),
            // P-L3 (#5862): the last 6 characters, never the whole id.
            member: memberLogRef(result.member_id),
            reason: result.hold_reason,
          });
        }
      }
    }
    return { scanned: conversions.length, held };
  }

  async updateStatusConversionIsPending() {
    // #5211 (founder, 4 Nov 2026: "Yes, gate it"): one switch stops every
    // partner re-read, this break-glass too. With
    // INVOLVE_RECONCILIATION_ENABLED=false it answers 403 in the month Apply's
    // words before anything is read or written. Outside the try, so the
    // refusal is not logged as a failed update.
    assertInvolveReconciliationEnabled();
    try {
      let allConversions: any[] = [];
      const pendingDocs = await this.conversionModel
        .find(
          {
            conversion_status: 'pending',
            source: mongoose.trusted({ $in: ['involve', null] }),
            conversion_id: mongoose.trusted({ $gt: 0 }),
          },
          { conversion_id: 1 },
        )
        .lean();

      const pendingIds = Array.from(
        new Set(
          (Array.isArray(pendingDocs) ? pendingDocs : [])
            .map((doc: any) => Number(doc?.conversion_id))
            .filter((id) => Number.isFinite(id) && id > 0),
        ),
      );

      if (pendingIds.length > 0) {
        const idChunkSize = 100;
        for (
          let offset = 0;
          offset < pendingIds.length;
          offset += idChunkSize
        ) {
          const idFilter = pendingIds
            .slice(offset, offset + idChunkSize)
            .join('|');
          let currentPage = 1;
          let hasNextPage = true;
          while (hasNextPage) {
            const result = await this.involveService.getConversionAll(
              {
                page: currentPage,
                limit: 100,
              },
              {
                conversion_id: idFilter,
                conversion_status: 'approved|rejected',
              },
            );
            if (result?.data?.data?.length > 0) {
              allConversions = allConversions.concat(result.data.data);
            }
            hasNextPage = Boolean(result?.data?.nextPage);
            currentPage++;
          }
        }
      } else {
        let currentPage = 1;
        let hasNextPage = true;
        // Fallback when no pending conversion IDs are indexed locally
        while (hasNextPage) {
          const result = await this.involveService.getConversionAll(
            {
              page: currentPage,
              limit: 100,
            },
            { conversion_status: 'approved' },
          );

          if (result?.data?.data?.length > 0) {
            allConversions = allConversions.concat(result.data.data);
          }

          hasNextPage = result?.data?.nextPage;
          currentPage++;
        }
      }

      if (allConversions?.length === 0) return;

      // Batch update conversions to avoid timeout
      const batchSize = 10;
      for (let i = 0; i < allConversions.length; i += batchSize) {
        const batch = allConversions.slice(i, i + batchSize);
        await Promise.all(
          batch.map((conversion) =>
            this.conversionIngestService.upsertFromAuthoritativePull(
              conversion,
              'involve',
            ),
          ),
        );
      }
    } catch (error) {
      console.error('Error updating conversion status:', error);
      throw error;
    }
  }

  async getSpacialPointNextRound() {
    const questDate = await this.questModel.findOne(
      this.rewardDistributionDueFilter(new Date()),
    );

    if (!questDate) {
      // throw new HttpException({ message: 'Quest date not found' }, 400);
      return;
    }
    const manifestCollection =
      this.questModel.db.collection<LegacyRewardManifest>(
        'legacyrewardmanifests',
      );
    const manifest = await manifestCollection.findOne({
      manifest_key: legacyRewardManifestKey(
        questDate._id,
        'special-next-round',
      ),
    });
    const questConfigChecksum = legacyQuestPayoutConfigChecksum(
      questDate.toObject?.() ?? questDate,
    );
    if (questDate.legacy_payout_config_checksum !== questConfigChecksum) {
      throw new Error(
        'Legacy special-point quest configuration checksum mismatch',
      );
    }
    assertLegacyRewardManifest(
      manifest,
      questDate._id,
      'special-next-round',
      Number(questDate.legacy_payout_reconciliation_version),
      questConfigChecksum,
    );
    const lists = manifest.recipients;

    if (lists?.length > 0) {
      for (let i = 0; i < lists.length; i++) {
        const dt = lists[i];
        if (dt.excluded) continue;
        const userId = new Types.ObjectId(dt.user_id).toString();
        const payoutKey = legacySpecialPointKey(questDate._id, userId);
        if (dt.payout_key !== payoutKey) {
          throw new Error('Legacy special-point manifest identity mismatch');
        }
        await this.pointService.addPointsToUser(
          userId,
          dt.amount,
          0,
          'special_point_quest',
          payoutKey,
        );
      }
    }
    const manifestCompletion = await manifestCollection.updateOne(
      {
        manifest_key: manifest.manifest_key,
        manifest_hash: manifest.manifest_hash,
        quest_config_checksum: questConfigChecksum,
        status: mongoose.trusted({ $in: ['ready', 'completed'] }),
      },
      { $set: { status: 'completed', completed_at: new Date() } },
    );
    if (manifestCompletion.matchedCount !== 1) {
      throw new Error(
        'Legacy special-point manifest completion fence was lost',
      );
    }
    await this.questModel.findOneAndUpdate(
      {
        _id: questDate._id,
        legacy_payout_reconciliation_status: 'ready',
        legacy_payout_reconciliation_version: 1,
        legacy_payout_config_checksum: questConfigChecksum,
        legacy_special_point_completed_at: mongoose.trusted({ $exists: false }),
      },
      { $set: { legacy_special_point_completed_at: new Date() } },
      { returnDocument: 'after' },
    );
  }
}
