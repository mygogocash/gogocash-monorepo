import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { isValidObjectId, Model } from 'mongoose';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { isLegacyCronJobEnabled } from 'src/common/legacy-cron-gate';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { User } from 'src/user/schemas/user.schema';
import { CustomerEntitlementService } from './customer-entitlement.service';
import {
  GOGOPASS_BILLING_ENTITLING_EVENT_TYPES,
  GOGOPASS_BILLING_REFUND_EVENT_TYPES,
} from './gogopass-billing-ledger.contract';
import {
  GOGOPASS_BILLING_LEDGER_OPTIONS,
  type GoGoPassBillingLedgerOptions,
} from './gogopass-billing-ledger.options';
import {
  REVENUECAT_ENTITLEMENT_PROVIDER,
  REVENUECAT_OPTIONS,
  type RevenueCatEntitlementProvider,
  type RevenueCatOptions,
} from './revenuecat.types';
import { GoGoPassBillingEvent } from './schemas/gogopass-billing-ledger.schema';

/**
 * RevenueCat checks per phase per run. Only accounts that actually need a
 * check count against it: healthy members and ledger-refunded transactions
 * (phase A) and accounts the sync cannot touch (phase B) are filtered out
 * inside the query first, so they can never crowd a real mismatch out of the
 * batch. Anything past the budget is counted as `deferred` and logged as a
 * warning instead of being dropped silently; a later run reaches it once the
 * accounts ahead of it resolve.
 */
const RECONCILIATION_BATCH_LIMIT = 200;
const RECONCILIATION_CONCURRENCY = 5;
/** Upper bound for each candidate query, so a bad plan cannot pin the primary. */
const RECONCILIATION_QUERY_MAX_MS = 120_000;
/** A ledger event younger than this is still being projected by its own webhook. */
const LEDGER_SETTLE_MS = 60 * 60 * 1_000;
/** Brief §5.5: an active membership unverified this long is re-checked. */
const MEMBERSHIP_STALE_MS = 24 * 60 * 60 * 1_000;

type PaidNotMemberCounts = {
  checked: number;
  /** Candidates past this run's budget; checked on a later run. */
  deferred: number;
  healed: number;
  superseded: number;
  unresolved: number;
};

type MemberNotPaidCounts = {
  /** Candidates past this run's budget; checked on a later run. */
  deferred: number;
  expired: number;
  /**
   * Stale rows whose account is disabled, deletion-requested or anonymised.
   * The sync never touches those accounts, so re-checking them only burns the
   * batch and repeats the same alert; they are counted, not re-checked.
   */
  ineligible: number;
  refreshed: number;
  scanned: number;
  unresolved: number;
};

type CandidatePage<T> = {
  candidates?: T[];
  total?: Array<{ count?: unknown }>;
};

function facetCount(rows: Array<{ count?: unknown }> | undefined): number {
  const count = rows?.[0]?.count;
  return typeof count === 'number' && Number.isSafeInteger(count) ? count : 0;
}

export type GoGoPassReconciliationReceipt =
  | { skipped: 'already_running' | 'disabled' }
  | {
      memberNotPaid: MemberNotPaidCounts;
      paidNotMember: PaidNotMemberCounts;
      skipped?: undefined;
    };

type PaidOutcome = 'active' | 'healed' | 'superseded' | 'unresolved';
type MemberOutcome = 'expired' | 'refreshed' | 'unresolved';

/** `YYYY-MM-DD` on the Bangkok clock: one alert per kind per operating day. */
function bangkokDay(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    day: '2-digit',
    month: '2-digit',
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
  }).format(at);
}

function errorName(error: unknown): string {
  const name = error instanceof Error ? error.name : 'UnknownError';
  return name.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'UnknownError';
}

async function mapBounded<T, R>(
  items: readonly T[],
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  for (
    let offset = 0;
    offset < items.length;
    offset += RECONCILIATION_CONCURRENCY
  ) {
    results.push(
      ...(await Promise.all(
        items.slice(offset, offset + RECONCILIATION_CONCURRENCY).map(work),
      )),
    );
  }
  return results;
}

/**
 * Daily GoGoPass reconciliation (brief §5.5), owned by the single legacy-cron
 * process and off unless GOGOPASS_RECONCILIATION_ENABLED=true.
 *
 * 1. Paid, not a member: a ledger-reported entitling event whose paid period
 *    is still running, with no active Membership. RevenueCat is asked for the
 *    truth; if it still reports the entitlement active, the account is synced
 *    through the normal projection and ops get the P1 `paid_not_member` alert.
 * 2. Member, not paid: an active Membership unverified for more than 24 hours.
 *    It is re-synced; if RevenueCat reports it inactive the projection expires
 *    it and ops get the `member_not_paid` alert.
 *
 * Both candidate queries exclude, inside the database, every account that
 * needs no RevenueCat call, so a fixed per-run budget is spent only on real
 * candidates; the remainder is reported as `deferred` (and logged as a
 * warning), never silently dropped. The paid-not-member lookup is served by
 * the migration-owned `gogopass_membership_provider_app_user` index.
 *
 * Every write goes through CustomerEntitlementService's projection (with its
 * monotonic provider fence), never a direct Membership update. Alerts and
 * logs carry counts only, never an app user id.
 */
@Injectable()
export class GoGoPassReconciliationService {
  private readonly logger = new Logger(GoGoPassReconciliationService.name);
  private running = false;

  constructor(
    @InjectModel(GoGoPassBillingEvent.name)
    private readonly ledgerModel: Model<GoGoPassBillingEvent>,
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    private readonly entitlements: CustomerEntitlementService,
    @Inject(REVENUECAT_ENTITLEMENT_PROVIDER)
    private readonly provider: RevenueCatEntitlementProvider,
    @Inject(REVENUECAT_OPTIONS)
    private readonly revenueCatOptions: RevenueCatOptions,
    @Inject(GOGOPASS_BILLING_LEDGER_OPTIONS)
    private readonly options: GoGoPassBillingLedgerOptions,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  @Cron('0 20 4 * * *', { timeZone: 'Asia/Bangkok' })
  async reconcileOnSchedule(): Promise<GoGoPassReconciliationReceipt | void> {
    if (!isLegacyCronJobEnabled('gogopass_reconciliation')) return;
    try {
      return await this.runReconciliation(new Date());
    } catch (error) {
      this.logger.error(`GoGoPass reconciliation failed: ${errorName(error)}`);
      return undefined;
    }
  }

  async runReconciliation(now: Date): Promise<GoGoPassReconciliationReceipt> {
    if (
      !this.options.reconciliationEnabled ||
      !this.revenueCatOptions.enabled
    ) {
      return { skipped: 'disabled' };
    }
    if (this.running) return { skipped: 'already_running' };
    this.running = true;
    try {
      const paidNotMember = await this.reconcilePaidNotMember(now);
      const memberNotPaid = await this.reconcileMemberNotPaid(now);
      const summary =
        `gogopass_reconciliation paid_checked=${paidNotMember.checked} ` +
        `paid_healed=${paidNotMember.healed} ` +
        `paid_unresolved=${paidNotMember.unresolved} ` +
        `paid_superseded=${paidNotMember.superseded} ` +
        `paid_deferred=${paidNotMember.deferred} ` +
        `member_scanned=${memberNotPaid.scanned} ` +
        `member_expired=${memberNotPaid.expired} ` +
        `member_refreshed=${memberNotPaid.refreshed} ` +
        `member_unresolved=${memberNotPaid.unresolved} ` +
        `member_deferred=${memberNotPaid.deferred} ` +
        `member_ineligible=${memberNotPaid.ineligible}`;
      // A deferred candidate is work this run could not reach: say so loudly.
      if (paidNotMember.deferred > 0 || memberNotPaid.deferred > 0) {
        this.logger.warn(`${summary} budget_exhausted=true`);
      } else {
        this.logger.log(summary);
      }
      await this.alert(now, paidNotMember, memberNotPaid);
      return { memberNotPaid, paidNotMember };
    } finally {
      this.running = false;
    }
  }

  /**
   * Candidates are distinct app user ids with an entitling ledger event whose
   * paid period is still running and that has settled past its own webhook.
   * Two kinds of account are removed inside the pipeline, before the budget
   * applies, because neither needs a RevenueCat call:
   *
   * - a store transaction the ledger itself records as refunded (more
   *   `refund` than `refund_reversed` rows for the same store transaction,
   *   whichever alias RevenueCat reported the refund under): its paid period
   *   never entitles, however long an annual row's `expires_at` still runs;
   * - an account that already holds an active RevenueCat Membership (the same
   *   match as {@link hasActiveMembership}).
   *
   * So the budget is spent only on real mismatches however many healthy or
   * refunded subscribers exist. The newest evidence goes first; anything past
   * the budget is reported as `deferred`.
   */
  private async reconcilePaidNotMember(
    now: Date,
  ): Promise<PaidNotMemberCounts> {
    const isEntitling = {
      $in: ['$event_type', [...GOGOPASS_BILLING_ENTITLING_EVENT_TYPES]],
    };
    const [page] = (await this.ledgerModel
      .aggregate([
        {
          $match: {
            $or: [
              {
                app_user_id: { $type: 'string', $ne: '' },
                event_type: {
                  $in: [...GOGOPASS_BILLING_ENTITLING_EVENT_TYPES],
                },
                expires_at: { $gt: now },
                observed_at: {
                  $lte: new Date(now.getTime() - LEDGER_SETTLE_MS),
                },
                product_id: { $in: [...this.revenueCatOptions.productIds] },
              },
              { event_type: { $in: [...GOGOPASS_BILLING_REFUND_EVENT_TYPES] } },
            ],
            environment: this.revenueCatOptions.acceptedEnvironment,
          },
        },
        // One group per store transaction: its running entitling evidence and
        // its refund history.
        {
          $group: {
            _id: { store: '$store', transaction: '$store_transaction_id' },
            appUserIds: {
              $addToSet: { $cond: [isEntitling, '$app_user_id', null] },
            },
            latestObservedAt: {
              $max: { $cond: [isEntitling, '$observed_at', null] },
            },
            refunds: {
              $sum: { $cond: [{ $eq: ['$event_type', 'refund'] }, 1, 0] },
            },
            reversals: {
              $sum: {
                $cond: [{ $eq: ['$event_type', 'refund_reversed'] }, 1, 0],
              },
            },
          },
        },
        {
          $match: {
            $expr: { $lte: ['$refunds', '$reversals'] },
            latestObservedAt: { $ne: null },
          },
        },
        { $unwind: '$appUserIds' },
        // Drops the null placeholder a refund row contributes.
        { $match: { appUserIds: { $type: 'string', $ne: '' } } },
        {
          $group: {
            _id: '$appUserIds',
            latestObservedAt: { $max: '$latestObservedAt' },
          },
        },
        {
          $lookup: {
            as: 'activeMembership',
            from: this.membershipModel.collection.collectionName,
            // Membership.provider_app_user_id is stored lower-cased.
            let: { appUserId: { $toLower: '$_id' } },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: ['$provider_app_user_id', '$$appUserId'] },
                  end_date: { $gt: now },
                  source: 'revenuecat',
                  status: 'active',
                },
              },
              { $limit: 1 },
              { $project: { _id: 1 } },
            ],
          },
        },
        { $match: { activeMembership: { $size: 0 } } },
        {
          $facet: {
            candidates: [
              { $sort: { latestObservedAt: -1, _id: 1 } },
              { $limit: RECONCILIATION_BATCH_LIMIT },
              { $project: { _id: 1 } },
            ],
            total: [{ $count: 'count' }],
          },
        },
      ])
      .option({ allowDiskUse: true, maxTimeMS: RECONCILIATION_QUERY_MAX_MS })
      .exec()) as Array<CandidatePage<{ _id?: unknown }>>;
    const appUserIds = (page?.candidates ?? [])
      .map((candidate) => candidate._id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
    const outcomes = await mapBounded(appUserIds, (appUserId) =>
      this.reconcilePaidAppUserId(appUserId, now),
    );
    return {
      checked: outcomes.length,
      deferred: Math.max(0, facetCount(page?.total) - appUserIds.length),
      healed: outcomes.filter((outcome) => outcome === 'healed').length,
      superseded: outcomes.filter((outcome) => outcome === 'superseded').length,
      unresolved: outcomes.filter((outcome) => outcome === 'unresolved').length,
    };
  }

  private async reconcilePaidAppUserId(
    appUserId: string,
    now: Date,
  ): Promise<PaidOutcome> {
    try {
      if (await this.hasActiveMembership(appUserId, now)) return 'active';
      const snapshot = await this.provider.getEntitlement(appUserId);
      if (!snapshot.isActive) return 'superseded';
      await this.entitlements.syncByAppUserIds([appUserId], now);
      return (await this.hasActiveMembership(appUserId, now))
        ? 'healed'
        : 'unresolved';
    } catch {
      return 'unresolved';
    }
  }

  private async hasActiveMembership(
    appUserId: string,
    now: Date,
  ): Promise<boolean> {
    const membership = await this.membershipModel
      .findOne({
        end_date: { $gt: now },
        provider_app_user_id: appUserId.toLowerCase(),
        source: 'revenuecat',
        status: 'active',
      })
      .select('_id')
      .lean()
      .exec();
    return Boolean(membership);
  }

  /**
   * Active RevenueCat memberships unverified for more than 24 hours, stalest
   * first. Rows whose account the sync refuses to touch (disabled,
   * deletion-requested, anonymised: the same filter as
   * CustomerEntitlementService.syncByAppUserIds) are counted as `ineligible`
   * and never re-checked; otherwise their never-refreshed rows would hold the
   * front of the queue on every run and starve every other stale member.
   */
  private async reconcileMemberNotPaid(
    now: Date,
  ): Promise<MemberNotPaidCounts> {
    const [page] = (await this.membershipModel
      .aggregate([
        {
          $match: {
            $or: [
              { last_verified_at: { $exists: false } },
              { last_verified_at: null },
              {
                last_verified_at: {
                  $lt: new Date(now.getTime() - MEMBERSHIP_STALE_MS),
                },
              },
            ],
            provider_app_user_id: { $type: 'string', $ne: '' },
            source: 'revenuecat',
            status: 'active',
          },
        },
        {
          $lookup: {
            as: 'eligibleUser',
            from: this.userModel.collection.collectionName,
            let: { userId: '$user_id' },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: ['$_id', '$$userId'] },
                  anonymized_at: null,
                  deletion_requested_at: null,
                  disabled: { $ne: true },
                },
              },
              { $limit: 1 },
              { $project: { _id: 1 } },
            ],
          },
        },
        {
          $facet: {
            candidates: [
              { $match: { eligibleUser: { $ne: [] } } },
              { $sort: { last_verified_at: 1, _id: 1 } },
              { $limit: RECONCILIATION_BATCH_LIMIT },
              { $project: { _id: 1, provider_app_user_id: 1 } },
            ],
            ineligible: [
              { $match: { eligibleUser: { $size: 0 } } },
              { $count: 'count' },
            ],
            total: [
              { $match: { eligibleUser: { $ne: [] } } },
              { $count: 'count' },
            ],
          },
        },
      ])
      .option({ allowDiskUse: true, maxTimeMS: RECONCILIATION_QUERY_MAX_MS })
      .exec()) as Array<
      CandidatePage<{ _id?: unknown; provider_app_user_id?: unknown }> & {
        ineligible?: Array<{ count?: unknown }>;
      }
    >;
    const memberships = page?.candidates ?? [];
    const outcomes = await mapBounded(memberships, (membership) =>
      this.reconcileStaleMembership(membership, now),
    );
    return {
      deferred: Math.max(0, facetCount(page?.total) - memberships.length),
      expired: outcomes.filter((outcome) => outcome === 'expired').length,
      ineligible: facetCount(page?.ineligible),
      refreshed: outcomes.filter((outcome) => outcome === 'refreshed').length,
      scanned: outcomes.length,
      unresolved: outcomes.filter((outcome) => outcome === 'unresolved').length,
    };
  }

  private async reconcileStaleMembership(
    membership: { _id?: unknown; provider_app_user_id?: unknown },
    now: Date,
  ): Promise<MemberOutcome> {
    const appUserId =
      typeof membership.provider_app_user_id === 'string'
        ? membership.provider_app_user_id
        : '';
    if (!appUserId || !isValidObjectId(membership._id)) return 'unresolved';
    try {
      const snapshot = await this.provider.getEntitlement(appUserId);
      await this.entitlements.syncByAppUserIds([appUserId], now);
      // Judge by what the projection actually wrote, not by the sync's return:
      // a sync that matches no eligible user resolves without writing.
      const current = (await this.membershipModel
        .findOne({ _id: membership._id })
        .select('status end_date last_verified_at')
        .lean()
        .exec()) as {
        end_date?: unknown;
        last_verified_at?: unknown;
        status?: unknown;
      } | null;
      if (snapshot.isActive) {
        const verifiedNow =
          current?.last_verified_at instanceof Date &&
          current.last_verified_at.getTime() >=
            now.getTime() - MEMBERSHIP_STALE_MS;
        return verifiedNow ? 'refreshed' : 'unresolved';
      }
      const stillActive =
        current?.status === 'active' &&
        current.end_date instanceof Date &&
        current.end_date.getTime() > now.getTime();
      return stillActive ? 'unresolved' : 'expired';
    } catch {
      return 'unresolved';
    }
  }

  private async alert(
    now: Date,
    paid: PaidNotMemberCounts,
    member: MemberNotPaidCounts,
  ): Promise<void> {
    const day = bangkokDay(now);
    const paidIncidents = paid.healed + paid.unresolved;
    if (paidIncidents > 0) {
      await this.opsAlerts.dispatch({
        event: 'ops.gogopass.paid_not_member',
        occurrenceId: `gogopass-reconciliation:paid_not_member:${day}`,
        batchSize: paidIncidents,
        vars: {
          count: String(paidIncidents),
          healed: String(paid.healed),
          occurredAt: now.toISOString(),
          unresolved: String(paid.unresolved),
        },
      });
    }
    const memberIncidents = member.expired + member.unresolved;
    if (memberIncidents > 0) {
      await this.opsAlerts.dispatch({
        event: 'ops.gogopass.member_not_paid',
        occurrenceId: `gogopass-reconciliation:member_not_paid:${day}`,
        batchSize: memberIncidents,
        vars: {
          count: String(member.expired),
          occurredAt: now.toISOString(),
          unresolved: String(member.unresolved),
        },
      });
    }
  }
}
