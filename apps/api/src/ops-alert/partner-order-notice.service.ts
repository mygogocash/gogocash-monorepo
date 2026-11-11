import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';

import { partnerLabel } from 'src/admin/brand-pages/brand-page.util';
import { OpsAlertService } from './ops-alert.service';
import {
  INVOLVE_NOTICE_PARTNER,
  POSTBACK_AWAITS_PULL_NOTICE_REASON,
  bangkokDayKey,
  isConversionSaveFailureAlertEnabled,
  noticeCode,
  noticeConversionId,
  noticeOfferId,
} from './partner-order-notice';
import {
  PARTNER_NOTICE_OUTCOMES,
  PartnerOrderNotice,
  type PartnerNoticeOutcome,
} from './schemas/partner-order-notice.schema';

export interface RecordPartnerNoticeInput {
  readonly partner: string;
  readonly outcome: PartnerNoticeOutcome;
  /** Closed-vocabulary code. Anything else is stored as `unknown`. */
  readonly reason: string;
  readonly conversion_id?: unknown;
  readonly offer_id?: unknown;
  readonly conversion_status?: unknown;
  readonly received_at?: Date;
}

/** One partner's notices in one window, by outcome. */
export interface PartnerNoticeTotals {
  readonly partner: string;
  readonly total: number;
  readonly saved: number;
  readonly held: number;
  readonly dropped: number;
  readonly save_failed: number;
}

/**
 * #3107 D36 — Involve postbacks in one window that waited for the daily pull
 * (logged `dropped` with reason `postback_awaits_pull`), and the orders they
 * name. Partner conversion ids only, never a member.
 */
export interface AwaitingPullNotices {
  /** Every such notice, including one logged without a usable conversion id. */
  readonly postbacks: number;
  /** Each order named once, with when its latest such notice arrived. */
  readonly orders: readonly {
    readonly conversion_id: string;
    readonly latest_at: Date;
  }[];
}

/**
 * #3133 C1/F3 — writes every partner order notice and its outcome, and raises
 * the save-failure alert when a notice could not be saved.
 *
 * Bookkeeping, never a gate: `record` NEVER THROWS, and the postback path does
 * not wait for it (`ConversionIngestService` starts it and moves on), so a
 * notice-log or mail outage can neither fail nor delay a postback, and cannot
 * change what is saved.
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
    try {
      const receivedAt =
        input.received_at instanceof Date ? input.received_at : new Date();
      const partner = noticeCode(input.partner) ?? INVOLVE_NOTICE_PARTNER;
      const reason = noticeCode(input.reason) ?? 'unknown';
      const conversionId = noticeConversionId(input.conversion_id);
      const offerId = noticeOfferId(input.offer_id);
      const status = noticeCode(input.conversion_status);
      if (!PARTNER_NOTICE_OUTCOMES.includes(input.outcome)) return;

      try {
        await this.noticeModel.create({
          received_at: receivedAt,
          partner,
          outcome: input.outcome,
          reason,
          ...(conversionId ? { conversion_id: conversionId } : {}),
          ...(offerId ? { offer_id: offerId } : {}),
          ...(status ? { conversion_status: status } : {}),
        });
      } catch (error) {
        // The error object can echo the document; its name is enough.
        this.logger.error(
          `partner_order_notice_write_failed partner=${partner} outcome=${input.outcome}: ${
            error instanceof Error ? error.name : 'unknown error'
          }`,
        );
      }

      // A failed save alerts even when the log write above failed: the lost
      // order is the signal, the log row is only its record.
      if (input.outcome === 'save_failed') {
        await this.alertSaveFailed({
          partner,
          reason,
          conversionId,
          offerId,
          receivedAt,
        });
      }
    } catch (error) {
      this.logger.error(
        `partner_order_notice_record_failed: ${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
    }
  }

  /**
   * When the newest notice from `partner` arrived, for the silence alert.
   * `null` when this environment has never logged one.
   */
  async latestReceivedAt(
    partner: string = INVOLVE_NOTICE_PARTNER,
  ): Promise<Date | null> {
    const latest = await this.noticeModel
      .findOne({ partner })
      .sort({ received_at: -1 })
      .select({ received_at: 1 })
      .lean<{ received_at?: Date } | null>();
    return latest?.received_at instanceof Date ? latest.received_at : null;
  }

  /** Notices from `partner` received in `[from, to)`, counted by outcome. */
  async totalsBetween(
    partner: string,
    from: Date,
    to: Date,
  ): Promise<PartnerNoticeTotals> {
    const rows = await this.noticeModel.aggregate<{
      _id: unknown;
      count: number;
    }>([
      {
        $match: {
          partner,
          received_at: mongoose.trusted({ $gte: from, $lt: to }),
        },
      },
      { $group: { _id: '$outcome', count: mongoose.trusted({ $sum: 1 }) } },
    ]);
    const counts: Record<PartnerNoticeOutcome, number> = {
      saved: 0,
      held: 0,
      dropped: 0,
      save_failed: 0,
    };
    for (const row of rows) {
      const outcome = row._id as PartnerNoticeOutcome;
      if (PARTNER_NOTICE_OUTCOMES.includes(outcome)) {
        counts[outcome] = Number(row.count) || 0;
      }
    }
    return {
      partner,
      total: counts.saved + counts.held + counts.dropped + counts.save_failed,
      ...counts,
    };
  }

  /**
   * #3107 D36 — the notices from `partner` received in `[from, to)` that were
   * dropped as `postback_awaits_pull`, counted, and the orders they name with
   * the arrival of each order's latest one. Read only, on the partner-and-time
   * index, like `totalsBetween`.
   */
  async awaitingPullBetween(
    partner: string,
    from: Date,
    to: Date,
  ): Promise<AwaitingPullNotices> {
    const rows = await this.noticeModel.aggregate<{
      _id: unknown;
      count: number;
      latest_at: Date;
    }>([
      {
        $match: {
          partner,
          received_at: mongoose.trusted({ $gte: from, $lt: to }),
          outcome: 'dropped',
          reason: POSTBACK_AWAITS_PULL_NOTICE_REASON,
        },
      },
      {
        $group: {
          _id: '$conversion_id',
          count: mongoose.trusted({ $sum: 1 }),
          latest_at: mongoose.trusted({ $max: '$received_at' }),
        },
      },
    ]);
    let postbacks = 0;
    const orders: { conversion_id: string; latest_at: Date }[] = [];
    for (const row of rows) {
      postbacks += row.count;
      if (typeof row._id === 'string') {
        orders.push({ conversion_id: row._id, latest_at: row.latest_at });
      }
    }
    return { postbacks, orders };
  }

  private async alertSaveFailed(input: {
    partner: string;
    reason: string;
    conversionId?: string;
    offerId?: number;
    receivedAt: Date;
  }): Promise<void> {
    if (!this.opsAlerts || !isConversionSaveFailureAlertEnabled()) return;
    const conversionId = input.conversionId ?? 'unknown';
    // One email per conversion, reason and Bangkok day: a partner retry of the
    // same loss does not page again; the same loss on a new day does.
    // OpsAlertService never throws and claims the ledger row before sending.
    await this.opsAlerts.dispatch({
      event: 'ops.conversion.save_failed',
      occurrenceId: `save-failed:${input.partner}:${conversionId}:${input.reason}:${bangkokDayKey(input.receivedAt)}`,
      vars: {
        count: '1',
        reason: input.reason,
        machine: partnerLabel(input.partner),
        occurredAt: input.receivedAt.toISOString(),
        ...(input.conversionId ? { reference: input.conversionId } : {}),
        ...(input.offerId ? { offerId: String(input.offerId) } : {}),
      },
    });
  }
}
