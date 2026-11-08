import {
  ADMIN_V2_EMAIL_COUNT_CHANNELS,
  ADMIN_V2_EMAIL_COUNTS_DAYS,
  adminV2EmailCountsWindowStart,
  type AdminV2EmailCountsResponse,
} from '@gogocash/contracts';
import {
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import type { AdminGeoAccess } from 'src/admin/scope/admin-geo-scope';
import { emailCountIndexesReady } from 'src/notification/email-count-index.migration';
import { NotificationDelivery } from 'src/notification/schemas/notification-delivery.schema';
import { OpsAlertDelivery } from 'src/ops-alert/schemas/ops-alert-delivery.schema';

import {
  EMAIL_COUNTS_MAX_TIME_MS,
  emailCountsPipeline,
  foldEmailCounts,
  memberCountPlan,
  opsCountPlan,
  type EmailCountGroup,
  type EmailCountPlanEntry,
} from './admin-email-counts';

const HEAD_OFFICE_ONLY =
  'Email counts cover every country, so only head office can see them.';
const INDEX_NOT_READY =
  'Email counts are not set up yet: the count index has not been built. Ask an engineer to run npm run migrate:email-count-index.';

/**
 * #5723 (email slice 2.3): per message and channel, the last 30 Bangkok days
 * of both delivery ledgers: sent, failed by kind, rows with no outcome and
 * the newest sent time. Skips write no ledger row, so they are not counted
 * (#5813).
 *
 * Head office only: `notificationdeliveries` stores no market, so scoping
 * the counts to a country would need a member lookup per row. Each ledger is
 * read by one aggregate bounded by its count index and a time limit; until
 * both indexes exist the read is refused rather than run as a scan.
 */
@Injectable()
export class AdminEmailCountsService {
  /** Once both indexes are seen they stay: the migration never drops one. */
  private indexesReady = false;

  constructor(
    @InjectModel(NotificationDelivery.name)
    private readonly memberLedger: Model<NotificationDelivery>,
    @InjectModel(OpsAlertDelivery.name)
    private readonly opsLedger: Model<OpsAlertDelivery>,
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
    const memberPlan = memberCountPlan();
    const opsPlan = opsCountPlan();
    const [memberGroups, opsGroups] = await Promise.all([
      this.read(
        this.memberLedger,
        memberPlan,
        ADMIN_V2_EMAIL_COUNT_CHANNELS,
        from,
        now,
      ),
      this.read(this.opsLedger, opsPlan, ['email'], from, now),
    ]);

    return {
      window: {
        days: ADMIN_V2_EMAIL_COUNTS_DAYS,
        from: from.toISOString(),
        to: now.toISOString(),
        time_zone: 'Asia/Bangkok',
      },
      rows: [
        ...foldEmailCounts('member', memberPlan, memberGroups),
        ...foldEmailCounts('ops', opsPlan, opsGroups),
      ],
      skips_recorded: false,
    };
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
