import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  DEFAULT_CONFIRM_DAYS,
  resolveTrackingPeriod,
} from 'src/offer/tracking-period.util';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { OpsAlertService } from './ops-alert.service';
import {
  bangkokDayKey,
  isOverdueConfirmationAlertEnabled,
} from './partner-order-notice';
import { digestOf } from './occurrence-digest';

/** Rows listed in the email. Counts above the table are never trimmed. */
const MAX_TABLE_ROWS = 50;

/**
 * Confirm windows are whole days in [1, 365]. A pending row newer than one
 * day cannot be overdue for any shop. The sweep does not cap the read: a
 * short-window order can be newer than many still-in-window orders, and
 * keeping only the oldest pending rows would hide it on every run.
 */
const MIN_CONFIRM_DAYS = 1;

interface PendingRow {
  conversion_id?: string;
  offer_id?: number;
  offer_name?: string;
  source?: string;
  datetime_conversion?: Date;
}

interface OfferWindow {
  offer_id: number;
  confirm_days: number;
  offer_name: string;
}

export type OverdueConfirmationStatus =
  'disabled' | 'noop' | 'sent' | 'skipped' | 'failed';

/**
 * #3133 F3 — alert when a Pending order has passed its shop's confirmation
 * window (`confirm_days` from the offer's tracking period).
 *
 * One daily digest, same shape as the on-hold list: a growing backlog must
 * arrive as a list, not as one email per row. Counts and shop names only.
 */
@Injectable()
export class OverdueConfirmationService {
  private readonly logger = new Logger(OverdueConfirmationService.name);

  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  async sweepAndAlert(
    now: Date = new Date(),
  ): Promise<{ listed: number; status: OverdueConfirmationStatus }> {
    if (!isOverdueConfirmationAlertEnabled()) {
      return { listed: 0, status: 'disabled' };
    }

    try {
      const pending = (await this.conversionModel
        .find({
          conversion_status: 'pending',
          datetime_conversion: {
            $type: 'date',
            $lte: new Date(
              now.getTime() - MIN_CONFIRM_DAYS * 24 * 60 * 60 * 1000,
            ),
          },
        })
        .select({
          conversion_id: 1,
          offer_id: 1,
          offer_name: 1,
          source: 1,
          datetime_conversion: 1,
        })
        .sort({ datetime_conversion: 1 })
        .lean()) as unknown as PendingRow[];

      if (pending.length === 0) {
        return { listed: 0, status: 'noop' };
      }

      const offerIds = [
        ...new Set(
          pending
            .map((row) => Number(row.offer_id))
            .filter((id) => Number.isSafeInteger(id) && id > 0),
        ),
      ];
      const windows = await this.offerWindows(offerIds);
      const overdue = pending.filter((row) => {
        const offerId = Number(row.offer_id);
        const purchased = row.datetime_conversion;
        if (!(purchased instanceof Date) || Number.isNaN(purchased.getTime())) {
          return false;
        }
        const confirmDays =
          windows.get(offerId)?.confirm_days ?? DEFAULT_CONFIRM_DAYS;
        const dueAt = purchased.getTime() + confirmDays * 24 * 60 * 60 * 1000;
        return dueAt <= now.getTime();
      });

      if (overdue.length === 0) {
        return { listed: 0, status: 'noop' };
      }

      const table = overdue.slice(0, MAX_TABLE_ROWS).map((row) => {
        const offerId = Number(row.offer_id);
        const shop =
          windows.get(offerId)?.offer_name ||
          (row.offer_name || '').trim() ||
          (Number.isSafeInteger(offerId)
            ? `Offer #${offerId}`
            : 'Unknown shop');
        const partner = (row.source || 'involve').trim() || 'involve';
        const purchased =
          row.datetime_conversion instanceof Date
            ? row.datetime_conversion.toISOString().slice(0, 10)
            : '';
        const confirmDays =
          windows.get(offerId)?.confirm_days ?? DEFAULT_CONFIRM_DAYS;
        return [
          partner,
          shop,
          String(row.conversion_id ?? ''),
          purchased,
          `${confirmDays}d`,
        ] as const;
      });

      const ids = overdue
        .map((row) => String(row.conversion_id ?? ''))
        .filter((id) => id.length > 0);
      const day = bangkokDayKey(now);
      const result = await this.opsAlerts.dispatch({
        event: 'ops.conversion.overdue_confirmation',
        occurrenceId: `overdue-confirmation:${day}:${digestOf(ids)}`,
        batchSize: overdue.length,
        vars: {
          count: String(overdue.length),
          occurredAt: now.toISOString(),
          ...(overdue.length > MAX_TABLE_ROWS
            ? { overflowCount: String(overdue.length - MAX_TABLE_ROWS) }
            : {}),
        },
        table,
      });

      const status: OverdueConfirmationStatus =
        result.status === 'sent'
          ? 'sent'
          : result.status === 'skipped_duplicate' ||
              result.status === 'skipped_not_configured'
            ? 'skipped'
            : 'failed';
      return { listed: overdue.length, status };
    } catch (error) {
      this.logger.error(
        'Overdue confirmation digest failed.',
        error instanceof Error ? error.stack : String(error),
      );
      return { listed: 0, status: 'failed' };
    }
  }

  private async offerWindows(
    offerIds: number[],
  ): Promise<Map<number, OfferWindow>> {
    const byId = new Map<number, OfferWindow>();
    if (offerIds.length === 0) return byId;
    const rows = await this.offerModel
      .find({ offer_id: { $in: offerIds } })
      .select({
        offer_id: 1,
        offer_name: 1,
        offer_name_display: 1,
        tracking_period_mode: 1,
        tracking_mode: 1,
        confirm_mode: 1,
        tracking_days: 1,
        confirm_days: 1,
        validation_terms: 1,
        payment_terms: 1,
      })
      .lean();
    for (const row of rows) {
      const offerId = Number(row.offer_id);
      if (!Number.isSafeInteger(offerId) || offerId <= 0) continue;
      const period = resolveTrackingPeriod(row);
      const name = (row.offer_name_display || row.offer_name || '').trim();
      byId.set(offerId, {
        offer_id: offerId,
        confirm_days: period.confirm_days,
        offer_name: name || `Offer #${offerId}`,
      });
    }
    return byId;
  }
}
