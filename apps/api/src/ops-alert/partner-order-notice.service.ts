import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { OpsAlertService } from './ops-alert.service';
import {
  INVOLVE_NOTICE_PARTNER,
  bangkokDayKey,
  isConversionSaveFailureAlertEnabled,
} from './partner-order-notice';
import {
  PartnerOrderNotice,
  type PartnerNoticeOutcome,
} from './schemas/partner-order-notice.schema';

export interface RecordPartnerNoticeInput {
  readonly partner: string;
  readonly outcome: PartnerNoticeOutcome;
  readonly reason: string;
  readonly conversion_id?: string;
  readonly offer_id?: number;
  readonly conversion_status?: string;
  readonly received_at?: Date;
}

export interface PartnerNoticeDailyTotal {
  readonly day: string;
  readonly partner: string;
  readonly total: number;
  readonly saved: number;
  readonly held: number;
  readonly dropped: number;
  readonly save_failed: number;
}

/**
 * #3133 C1 — write every partner order notice and its outcome, then raise the
 * save-failure alert when a notice could not be persisted.
 *
 * Never throws to the postback path: a notice-log outage must not turn a
 * successful conversion into a provider retry loop.
 */
@Injectable()
export class PartnerOrderNoticeService {
  private readonly logger = new Logger(PartnerOrderNoticeService.name);

  constructor(
    @InjectModel(PartnerOrderNotice.name)
    private readonly noticeModel: Model<PartnerOrderNotice>,
    @Optional() private readonly opsAlerts?: OpsAlertService,
  ) {}

  async record(input: RecordPartnerNoticeInput): Promise<void> {
    const receivedAt = input.received_at ?? new Date();
    const reason =
      (input.reason || 'unknown').trim().slice(0, 120) || 'unknown';
    const partner = (input.partner || INVOLVE_NOTICE_PARTNER)
      .trim()
      .toLowerCase();
    try {
      await this.noticeModel.create({
        received_at: receivedAt,
        partner,
        outcome: input.outcome,
        reason,
        ...(input.conversion_id
          ? { conversion_id: String(input.conversion_id).slice(0, 128) }
          : {}),
        ...(Number.isSafeInteger(input.offer_id) && Number(input.offer_id) > 0
          ? { offer_id: Number(input.offer_id) }
          : {}),
        ...(input.conversion_status
          ? {
              conversion_status: String(input.conversion_status)
                .trim()
                .slice(0, 64),
            }
          : {}),
      });
    } catch (error) {
      this.logger.error(
        `partner_order_notice_write_failed partner=${partner} outcome=${input.outcome}: ${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
      return;
    }

    if (input.outcome === 'save_failed') {
      await this.alertSaveFailed({
        partner,
        reason,
        conversionId: input.conversion_id,
        offerId: input.offer_id,
        receivedAt,
      });
    }
  }

  /**
   * Outcome of the newest Involve notice, for the silence alert. `null` when
   * the collection has never seen an Involve row in this environment.
   */
  async latestInvolveReceivedAt(): Promise<Date | null> {
    const latest = await this.noticeModel
      .findOne({ partner: INVOLVE_NOTICE_PARTNER })
      .sort({ received_at: -1 })
      .select({ received_at: 1 })
      .lean<{ received_at?: Date } | null>();
    return latest?.received_at instanceof Date ? latest.received_at : null;
  }

  async dailyTotals(
    partner: string = INVOLVE_NOTICE_PARTNER,
    day: string = bangkokDayKey(),
    now: Date = new Date(),
  ): Promise<PartnerNoticeDailyTotal> {
    const { start, end } = bangkokDayBounds(day, now);
    const rows = await this.noticeModel.aggregate<{
      _id: PartnerNoticeOutcome;
      count: number;
    }>([
      {
        $match: {
          partner,
          received_at: { $gte: start, $lt: end },
        },
      },
      { $group: { _id: '$outcome', count: { $sum: 1 } } },
    ]);
    const byOutcome: Record<PartnerNoticeOutcome, number> = {
      saved: 0,
      held: 0,
      dropped: 0,
      save_failed: 0,
    };
    for (const row of rows) {
      if (row._id in byOutcome) {
        byOutcome[row._id] = row.count;
      }
    }
    const total =
      byOutcome.saved +
      byOutcome.held +
      byOutcome.dropped +
      byOutcome.save_failed;
    return {
      day,
      partner,
      total,
      ...byOutcome,
    };
  }

  private async alertSaveFailed(input: {
    partner: string;
    reason: string;
    conversionId?: string;
    offerId?: number;
    receivedAt: Date;
  }): Promise<void> {
    if (!this.opsAlerts || !isConversionSaveFailureAlertEnabled()) return;
    const conversionId = (input.conversionId ?? '').trim() || 'unknown';
    const day = bangkokDayKey(input.receivedAt);
    try {
      await this.opsAlerts.dispatch({
        event: 'ops.conversion.save_failed',
        // Per conversion + reason + Bangkok day: retries of the same loss do
        // not re-page; a new day of the same stall does.
        occurrenceId: `save-failed:${input.partner}:${conversionId}:${input.reason}:${day}`,
        vars: {
          count: '1',
          reason: input.reason,
          reference: conversionId === 'unknown' ? undefined : conversionId,
          machine: input.partner,
          occurredAt: input.receivedAt.toISOString(),
          ...(Number.isSafeInteger(input.offerId) && Number(input.offerId) > 0
            ? { brands: String(input.offerId) }
            : {}),
        },
      });
    } catch (error) {
      this.logger.error(
        `conversion_save_failed_alert_error: ${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
    }
  }
}

/**
 * Bangkok calendar day → UTC half-open window. Bangkok is UTC+7 year-round.
 */
function bangkokDayBounds(
  dayKey: string,
  now: Date,
): { start: Date; end: Date } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey.trim());
  if (!match) {
    const fallback = bangkokDayKey(now);
    return bangkokDayBounds(fallback, now);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  // 00:00 Bangkok = previous day 17:00 UTC.
  const start = new Date(Date.UTC(year, month - 1, day, -7, 0, 0, 0));
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}
