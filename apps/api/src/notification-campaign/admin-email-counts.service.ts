import {
  ADMIN_V2_EMAIL_COUNT_CHANNELS,
  ADMIN_V2_EMAIL_COUNTS_DAYS,
  adminV2EmailCountsWindowStart,
  bangkokDayKey,
  type AdminV2EmailCountsResponse,
} from '@gogocash/contracts';
import {
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import type { AdminGeoAccess } from 'src/admin/scope/admin-geo-scope';
import { emailCountIndexesReady } from 'src/notification/email-count-index.migration';
import { notificationSkipCountIndexReady } from 'src/notification/notification-skip-count-index.migration';
import { NotificationDelivery } from 'src/notification/schemas/notification-delivery.schema';
import { NotificationSkipCount } from 'src/notification/schemas/notification-skip-count.schema';
import { OpsAlertDelivery } from 'src/ops-alert/schemas/ops-alert-delivery.schema';

import {
  EMAIL_COUNTS_MAX_TIME_MS,
  emailCountsPipeline,
  foldEmailCounts,
  foldSkipsSince,
  memberCountPlan,
  opsCountPlan,
  skipCountsPipeline,
  type EmailCountGroup,
  type EmailCountPlanEntry,
  type EmailSkipGroup,
} from './admin-email-counts';

const HEAD_OFFICE_ONLY =
  'Email counts cover every country, so only head office can see them.';
const INDEX_NOT_READY =
  'Email counts are not set up yet: the count index has not been built. Ask an engineer to run npm run migrate:email-count-index.';

/**
 * #5723 (email slice 2.3): per message and channel, the last 30 Bangkok days
 * of both delivery ledgers: sent, failed by kind, rows with no outcome and
 * the newest sent time.
 *
 * #5813: and the sends that were skipped, by reason, from the skip counter
 * (one small document per Bangkok day, message, channel and reason; a skip
 * writes no ledger row). Additive: until the counter's unique key exists
 * (`migrate:notification-skip-count-index`) the counter is not read at all
 * and the answer is what it was before, `skips_recorded: false` with no skip
 * field. A counter that is set up but cannot be read fails the whole read
 * like a ledger does; it is never answered as zero. A look at its index list
 * that fails (a closed socket, the server's time limit) is another matter: the
 * counter is additive, so the read answers as if it were not set up, says so in
 * the log and looks again on the next read, and the ledger counts still
 * answer (#6111 review).
 *
 * Head office only: `notificationdeliveries` stores no market, so scoping
 * the counts to a country would need a member lookup per row. Each ledger is
 * read by one aggregate bounded by its count index and a time limit; until
 * both indexes exist the read is refused rather than run as a scan. The
 * counter is read by one aggregate on its unique key's `day` prefix, with
 * the same time limit.
 */
@Injectable()
export class AdminEmailCountsService {
  /** Once both indexes are seen they stay: the migration never drops one. */
  private indexesReady = false;
  /** Likewise the skip counter's unique key (#5813). */
  private skipCounterSeen = false;
  private readonly logger = new Logger(AdminEmailCountsService.name);

  constructor(
    @InjectModel(NotificationDelivery.name)
    private readonly memberLedger: Model<NotificationDelivery>,
    @InjectModel(OpsAlertDelivery.name)
    private readonly opsLedger: Model<OpsAlertDelivery>,
    @InjectModel(NotificationSkipCount.name)
    private readonly skipCounts: Model<NotificationSkipCount>,
  ) {}

  async counts(
    access: AdminGeoAccess,
    now: Date = new Date(),
  ): Promise<AdminV2EmailCountsResponse> {
    if (access.scope.kind !== 'hq') {
      throw new ForbiddenException({
        code: 'EMAIL_COUNTS_COUNTRY_SCOPED',
        message: HEAD_OFFICE_ONLY,
      });
    }
    await this.assertIndexesReady();

    const from = new Date(adminV2EmailCountsWindowStart(now) ?? Number.NaN);
    if (!Number.isFinite(from.getTime())) {
      throw new RangeError('Email counts need a valid clock.');
    }
    // The counter's documents are keyed by Bangkok day, so its window is the
    // window's first and last Bangkok days, both inclusive.
    const fromDay = bangkokDayKey(from);
    const toDay = bangkokDayKey(now);
    if (fromDay === null || toDay === null) {
      throw new RangeError('Email counts need a valid clock.');
    }
    const countSkips = await this.skipCounterSetUp();
    const memberPlan = memberCountPlan();
    const opsPlan = opsCountPlan();
    const [memberGroups, opsGroups, skipGroups] = await Promise.all([
      this.read(
        this.memberLedger,
        memberPlan,
        ADMIN_V2_EMAIL_COUNT_CHANNELS,
        from,
        now,
      ),
      this.read(this.opsLedger, opsPlan, ['email'], from, now),
      countSkips ? this.readSkips(fromDay, toDay) : Promise.resolve(null),
    ]);

    return {
      window: {
        days: ADMIN_V2_EMAIL_COUNTS_DAYS,
        from: from.toISOString(),
        to: now.toISOString(),
        time_zone: 'Asia/Bangkok',
      },
      rows: [
        ...foldEmailCounts(
          'member',
          memberPlan,
          memberGroups,
          skipGroups ?? undefined,
        ),
        ...foldEmailCounts('ops', opsPlan, opsGroups, skipGroups ?? undefined),
      ],
      skips_recorded: skipGroups !== null,
      ...(skipGroups === null
        ? {}
        : { skips_since: foldSkipsSince(skipGroups) }),
    };
  }

  /** The window's skip buckets, bounded by the counter's unique key and a time limit. */
  private readSkips(fromDay: string, toDay: string): Promise<EmailSkipGroup[]> {
    return this.skipCounts
      .aggregate<EmailSkipGroup>(skipCountsPipeline({ fromDay, toDay }))
      .option({ maxTimeMS: EMAIL_COUNTS_MAX_TIME_MS });
  }

  private read(
    ledger: Model<NotificationDelivery> | Model<OpsAlertDelivery>,
    plan: readonly EmailCountPlanEntry[],
    channels: readonly string[],
    from: Date,
    to: Date,
  ): Promise<EmailCountGroup[]> {
    return (ledger as Model<NotificationDelivery>)
      .aggregate<EmailCountGroup>(
        emailCountsPipeline({
          keys: plan.map((entry) => entry.event_key),
          channels,
          from,
          to,
        }),
      )
      .option({ maxTimeMS: EMAIL_COUNTS_MAX_TIME_MS });
  }

  /**
   * Whether the skip counter is set up: its unique key exists. Not an error
   * when it is not: the counter is new, and the answer without it is the
   * answer the route always gave. Without the key a read would scan, so it is
   * not read. Looked for again on every read until it is seen, so running the
   * migration takes effect without a restart.
   *
   * A look that fails is not "set up" and not an error of the read: the counter
   * is additive and the ledger counts are the answer's body, so it returns
   * false, is not remembered, and is logged by the error's type only (never
   * its words, which can carry a host or an id). The ledgers' own index checks
   * still fail the read.
   */
  private async skipCounterSetUp(): Promise<boolean> {
    if (this.skipCounterSeen) return true;
    try {
      this.skipCounterSeen = await notificationSkipCountIndexReady(
        this.skipCounts.collection,
      );
    } catch (error) {
      this.logger.warn(
        `Skip counter index check failed (${
          error instanceof Error ? error.name : 'unknown error'
        }); the counts answer without skips.`,
      );
      return false;
    }
    return this.skipCounterSeen;
  }

  private async assertIndexesReady(): Promise<void> {
    if (this.indexesReady) return;
    const ready = await emailCountIndexesReady({
      member: this.memberLedger.collection,
      ops: this.opsLedger.collection,
    });
    if (!ready) {
      throw new ServiceUnavailableException({
        code: 'EMAIL_COUNTS_INDEX_NOT_READY',
        message: INDEX_NOT_READY,
      });
    }
    this.indexesReady = true;
  }
}
