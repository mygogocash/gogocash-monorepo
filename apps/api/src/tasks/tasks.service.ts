import {
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { InvolveService } from 'src/involve/involve.service';
import { PointService } from 'src/point/point.service';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { legacySpecialPointKey } from './legacy-reward-identity';
import {
  assertLegacyRewardManifest,
  legacyQuestPayoutConfigChecksum,
  legacyRewardManifestKey,
} from './legacy-reward-manifest';
import { rateCurrencyUSD } from 'src/utils/helper';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { buildReferralSignupAttributedHook } from 'src/analytics/referral-analytics.hooks';
import { ReferralProgrammeService } from 'src/point/referral-programme.service';
import { NotificationService } from 'src/notification/notification.service';
import { buildReferralBonusNotifyHook } from 'src/notification/reward-notify.hooks';
import { CANONICAL_APPROVED_CONVERSION_STATUS } from 'src/common/conversion-status';
import { partnerPaidWordToKeep } from 'src/common/partner-paid';
import { memberLogRef } from 'src/common/member-log-ref';
import {
  canonicalConversionAddress,
  type CanonicalConversionAddress,
} from 'src/quest-task-engine/conversion-provider-identity';
import { QuestTaskTransactionService } from 'src/quest-task-engine/quest-task-transaction.service';
import { assertInvolveReconciliationEnabled } from 'src/admin/involve-reconciliation-gate';
import { LeasePort } from 'src/data-access/lease.port';
import {
  DAILY_POINTS_FENCE_TIMING,
  runDailyPointsFenced,
  type DailyPointsRun,
} from 'src/point/daily-points-run-fence';
import { TasksPort } from './tasks.port';

@Injectable()
export class TasksService {
  private readonly logger = new Logger(TasksService.name);

  constructor(
    private readonly involveService: InvolveService,
    private readonly conversionIngestService: ConversionIngestService,
    private readonly pointService: PointService,
    private readonly notifications: NotificationService,
    private readonly analytics: AnalyticsService,
    /*
     * Every store read and write of this service (#6401 Parts 10a and 10b):
     * the paid-to-approved sweep's conversions and transition journal, the
     * purchase points' conversions, members, offers, fee rates and referral
     * payouts (handed to the purchase writer and the referral bonus hook), the
     * pending pull's conversions, and the special points' quests and
     * manifests. The service injects no model.
     */
    private readonly store: TasksPort,
    private readonly questTaskTransactions: QuestTaskTransactionService,
    /*
     * The admin Referral programme settings. @Optional() and LAST, so adding
     * it shifts no existing positional argument and a composition that omits
     * it keeps the shipped defaults rather than failing to boot.
     */
    @Optional()
    private readonly referralProgramme?: ReferralProgrammeService,
    /*
     * #6403: the daily points run's lease (src/point/daily-points-run-fence.ts),
     * which the purchase points route takes too. @Optional() and LAST, but
     * never silent: with DAILY_POINTS_FENCE_ENABLED=1 and no lease store, the
     * route is refused with a logged error. tasks.module.spec.ts pins it.
     */
    @Optional()
    private readonly leases?: LeasePort,
  ) {}

  /** The fence's lease life and renewal; a spec shortens it. */
  private readonly dailyPointsFenceTiming = DAILY_POINTS_FENCE_TIMING;

  /**
   * The admin Referral programme settings reader, or undefined when this
   * composition has none (it then keeps the shipped defaults).
   */
  private rewardSettings() {
    return this.referralProgramme
      ? () => this.referralProgramme!.rewardSettings()
      : undefined;
  }

  /**
   * The referral rate in force now, resolved from the same source the bonus
   * hook uses. Pinned onto the purchase so an admin edit never reaches
   * backwards into a bonus already earned.
   */
  private referralBonusPercent() {
    return this.store.referralBonusPercent(this.rewardSettings());
  }

  private buildReferralBonusHook() {
    return this.store.referralBonusHook({
      // The operator's rate, ceiling and conversion limit. @Optional() on the
      // service so a composition that predates the admin page still boots and
      // keeps paying the shipped defaults.
      rewardSettings: this.rewardSettings(),
      notify: buildReferralBonusNotifyHook(this.notifications),
      onAttributed: buildReferralSignupAttributedHook(this.analytics),
    });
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
    // that is NOT already canonical (the tolerant filter is the adapter's).
    const candidates = await this.store.nonCanonicalApprovedConversionIds();

    const upserted: string[] = [];
    const notUpserted: string[] = [];
    const skippedChangedUnderfoot: string[] = [];

    for (const candidate of candidates) {
      // Re-read immediately before writing, and only proceed while the row is
      // STILL non-canonical. The previous shape snapshotted every row up front
      // and then replayed a stale payload with `authoritative: true`, so a
      // postback that reversed a row to `rejected` mid-sweep was forced back to
      // `approved` — making deliberately reversed cashback withdrawable again.
      const fresh = await this.store.nonCanonicalApprovedConversion(
        candidate._id,
      );
      if (!fresh) {
        skippedChangedUnderfoot.push(String(candidate._id));
        continue;
      }

      // #3484 S1 review L7. The fold below erases the word `paid`, so an Involve
      // or no-source row keeps it. Written first, while the row still reads paid,
      // and the upsert strips the field, so it can only be written this way.
      const paidWord = partnerPaidWordToKeep(fresh);
      if (paidWord !== null) {
        await this.store.keepPartnerPaidWord(
          candidate._id,
          fresh.conversion_status as string,
          paidWord,
        );
      }

      const sourcePayload: Record<string, unknown> = { ...fresh };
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
      const transitions = await this.store.conversionTransitions(address);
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

  /**
   * `GET /tasks/update-points/:id`. #6403: one daily points run at a time,
   * under the same lease as the point run (`point:daily-points:v1`). With
   * DAILY_POINTS_FENCE_ENABLED=1 the route answers 409 while another run
   * holds it; with the switch off it runs exactly as before.
   */
  async awardApprovedConversionPoints(now = new Date(), windowDays = 30) {
    return runDailyPointsFenced(
      {
        leases: this.leases,
        logger: this.logger,
        timing: this.dailyPointsFenceTiming,
      },
      'manual',
      (run) => this.awardDuePurchasePoints(now, windowDays, run),
    );
  }

  private async awardDuePurchasePoints(
    now: Date,
    windowDays: number,
    run: DailyPointsRun,
  ) {
    const from = new Date(now);
    from.setDate(from.getDate() - windowDays);
    // Every stored spelling of approved, unpaid and reconciled, bought in the
    // window or held for its member (#5602): the filter is the adapter's.
    const conversions = await this.store.purchasesDueForPoints(from, now);
    const rate = await rateCurrencyUSD();
    const referralBonus = this.buildReferralBonusHook();
    // No cashback.confirmed notice (#3100 review round 1): see tasksService.ts.
    // One offers read for the whole batch (#2847): the inviter's share is
    // taken from what the wallet pays the friend, capped at the shop's live
    // Max cap.
    const offerMaxCaps = await this.store.offerMaxCaps(conversions, (message) =>
      console.warn(`[TasksService] ${message}`),
    );
    let held = 0;
    for (const conversion of conversions) {
      // #6403: a lost lease stops the run before its next row.
      run.stopIfLeaseLost();
      const result = await this.store.awardPurchasePoints(conversion, {
        pointService: this.pointService,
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
      // Pending Involve rows with a partner id (the filter is the adapter's).
      const pendingDocs = await this.store.pendingPartnerConversionIds();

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
    // The quest comes back as its document's toObject(): the value this
    // checksum has always been taken over.
    const questDate = await this.store.dueSpecialPointQuest(new Date());

    if (!questDate) {
      // throw new HttpException({ message: 'Quest date not found' }, 400);
      return;
    }
    const manifest = await this.store.specialPointManifest(
      legacyRewardManifestKey(questDate._id, 'special-next-round'),
    );
    const questConfigChecksum = legacyQuestPayoutConfigChecksum(questDate);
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
    // The completion fence matches exactly one manifest, still the one read.
    const manifestCompletion = await this.store.completeSpecialPointManifest(
      {
        manifest_key: manifest.manifest_key,
        manifest_hash: manifest.manifest_hash,
        quest_config_checksum: questConfigChecksum,
      },
      new Date(),
    );
    if (manifestCompletion !== 'completed') {
      throw new Error(
        'Legacy special-point manifest completion fence was lost',
      );
    }
    // Conditional: a quest stamped before keeps its first stamp.
    await this.store.markSpecialPointsPaid(
      questDate._id,
      questConfigChecksum,
      new Date(),
    );
  }
}
