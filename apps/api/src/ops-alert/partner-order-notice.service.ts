import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { bangkokDayWindow } from './ops-daily-report.service';
import {
  PartnerOrderNotice,
  type PartnerOrderNoticeOutcome,
  type PartnerOrderNoticePartner,
} from './schemas/partner-order-notice.schema';

export interface RecordPartnerOrderNoticeInput {
  readonly partner?: PartnerOrderNoticePartner;
  readonly outcome: PartnerOrderNoticeOutcome;
  readonly reason?: string;
  readonly conversionRef?: string;
  readonly offerId?: number;
  readonly receivedAt?: Date;
}

export type PartnerOrderNoticeTotals = Readonly<
  Record<PartnerOrderNoticeOutcome, number> & { total: number }
>;

const EMPTY_TOTALS: PartnerOrderNoticeTotals = {
  saved: 0,
  held: 0,
  dropped: 0,
  save_failed: 0,
  total: 0,
};

/**
 * #3133 C1 — write and read the Involve (partner) order-notice log.
 *
 * `record` NEVER throws: a notice-log failure must not turn a successful
 * postback into a 5xx that makes Involve disable the URL.
 */
@Injectable()
export class PartnerOrderNoticeService {
  private readonly logger = new Logger(PartnerOrderNoticeService.name);

  constructor(
    @InjectModel(PartnerOrderNotice.name)
    private readonly noticeModel: Model<PartnerOrderNotice>,
  ) {}

  async record(input: RecordPartnerOrderNoticeInput): Promise<void> {
    try {
      await this.noticeModel.create({
        partner: input.partner ?? 'involve',
        received_at: input.receivedAt ?? new Date(),
        outcome: input.outcome,
        ...(input.reason?.trim()
          ? { reason: input.reason.trim().slice(0, 120) }
          : {}),
        ...(input.conversionRef?.trim()
          ? { conversion_ref: input.conversionRef.trim().slice(0, 64) }
          : {}),
        ...(typeof input.offerId === 'number' &&
        Number.isSafeInteger(input.offerId) &&
        input.offerId > 0
          ? { offer_id: input.offerId }
          : {}),
      });
    } catch (error) {
      this.logger.warn(
        `partner_order_notice_write_failed outcome=${input.outcome} reason=${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
    }
  }

  /**
   * Newest Involve notice time, or null when the collection has never seen one.
   */
  async latestInvolveReceivedAt(): Promise<Date | null> {
    const row = await this.noticeModel
      .findOne({ partner: 'involve' })
      .sort({ received_at: -1 })
      .select({ received_at: 1 })
      .lean<{ received_at?: Date } | null>();
    const at = row?.received_at;
    return at instanceof Date && !Number.isNaN(at.getTime()) ? at : null;
  }

  /** Bangkok calendar-day totals for Involve, keyed by outcome. */
  async involveTotalsForBangkokDay(
    now: Date = new Date(),
  ): Promise<PartnerOrderNoticeTotals> {
    const window = bangkokDayWindow(now);
    const rows = await this.noticeModel.aggregate<{
      _id: PartnerOrderNoticeOutcome;
      count: number;
    }>([
      {
        $match: {
          partner: 'involve',
          received_at: {
            $gte: window.yesterdayStart,
            $lt: window.todayStart,
          },
        },
      },
      { $group: { _id: '$outcome', count: { $sum: 1 } } },
    ]);
    const totals: {
      -readonly [K in keyof PartnerOrderNoticeTotals]: number;
    } = { ...EMPTY_TOTALS };
    for (const row of rows) {
      if (
        row._id === 'saved' ||
        row._id === 'held' ||
        row._id === 'dropped' ||
        row._id === 'save_failed'
      ) {
        totals[row._id] = row.count;
        totals.total += row.count;
      }
    }
    return totals;
  }
}
