import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';

import { partnerLabel } from 'src/admin/brand-pages/brand-page.util';
import {
  resolveTrackingPeriod,
  type TrackingPeriodFields,
} from 'src/offer/tracking-period.util';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import {
  INVOLVE_PAYMENT_OVERDUE_DAYS,
  partnerPaymentOverdueMongoMatch,
} from 'src/withdraw/cronjob/involve-reconciliation-cohorts';
import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';
import { OpsAlertService } from './ops-alert.service';
import {
  bangkokDayKey,
  isOverdueConfirmationAlertEnabled,
} from './partner-order-notice';

/** Rows listed in the email. The count in the subject is never trimmed. */
const MAX_TABLE_ROWS = 50;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Windows are whole days, at least one, so a pending order younger than a day
 * cannot be overdue for any shop. The read is not capped otherwise: a shop
 * with a short window can have an overdue order newer than many in-window
 * orders of other shops, and a cap would hide it on every run.
 */
const MIN_WINDOW_DAYS = 1;

interface PendingRow {
  conversion_id?: unknown;
  offer_id?: unknown;
  offer_name?: unknown;
  source?: unknown;
  datetime_conversion?: unknown;
}

interface OfferRow extends TrackingPeriodFields {
  offer_id?: unknown;
  offer_name?: unknown;
  offer_name_display?: unknown;
}

interface OfferWindow {
  readonly days: number;
  readonly shop: string;
}

interface OverdueRow {
  readonly partner: string;
  readonly shop: string;
  readonly conversionId: string;
  readonly purchasedAt: Date;
  readonly days: number;
}

interface PaymentOverdueRow {
  conversion_id?: unknown;
  offer_id?: unknown;
  offer_name?: unknown;
  partner_approved_at?: unknown;
}

export type OverdueConfirmationStatus =
  'disabled' | 'noop' | 'sent' | 'skipped' | 'failed';

/**
 * Days from purchase to the confirmation the customer was promised: the full
 * Tracking -> Confirm window for a three-step shop, the combined window for a
 * two-step one. The same rule `resolveManualActivationRetentionMs` uses for
 * "every postback that can arrive inside the promise".
 */
export function promisedConfirmDays(offer: TrackingPeriodFields): number {
  const period = resolveTrackingPeriod(offer);
  return period.flow_type === 'two_step'
    ? period.confirm_days
    : period.tracking_days + period.confirm_days;
}

/**
 * #3133 F3 — a daily list of Pending orders past their shop's confirmation
 * time.
 *
 * One digest a day, the on-hold digest's shape: a backlog arrives as a list,
 * not as one email per order. READ ONLY: it never writes a conversion. Shop,
 * partner, conversion id and dates only, never a member.
 *
 * OPT-IN via `OVERDUE_CONFIRMATION_ALERT_ENABLED=1`.
 *
 * #3107: `sweepPaymentOverdue` sends a second list, approved Involve orders Involve has not paid; same opt-in.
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
      // No sort here: the pending set is sorted after the per-shop filter, so
      // the database never has to sort the whole pending set in memory.
      const pending = (await this.conversionModel
        .find({
          conversion_status: 'pending',
          // A minted referral bonus waits as pending for its friend's order. It
          // has no shop, so it is not a partner order to chase (#3484 S2a).
          offer_name: mongoose.trusted({ $ne: REFERRAL_BONUS_OFFER_NAME }),
          datetime_conversion: mongoose.trusted({
            $type: 'date',
            $lte: new Date(now.getTime() - MIN_WINDOW_DAYS * DAY_MS),
          }),
        })
        .select({
          conversion_id: 1,
          offer_id: 1,
          offer_name: 1,
          source: 1,
          datetime_conversion: 1,
        })
        .lean()) as unknown as PendingRow[];

      if (pending.length === 0) return { listed: 0, status: 'noop' };

      const windows = await this.offerWindows(pending);
      const overdue: OverdueRow[] = [];
      for (const row of pending) {
        const purchasedAt = row.datetime_conversion;
        if (!(purchasedAt instanceof Date)) continue;
        if (Number.isNaN(purchasedAt.getTime())) continue;
        const offerId = Number(row.offer_id);
        const window = windows.get(offerId);
        const days = window?.days ?? promisedConfirmDays({});
        if (purchasedAt.getTime() + days * DAY_MS > now.getTime()) continue;
        overdue.push({
          partner: partnerLabel(String(row.source ?? '').trim() || 'involve'),
          shop:
            window?.shop ||
            String(row.offer_name ?? '').trim() ||
            (Number.isSafeInteger(offerId) ? `Offer #${offerId}` : '—'),
          conversionId: String(row.conversion_id ?? '').trim() || '—',
          purchasedAt,
          days,
        });
      }

      if (overdue.length === 0) return { listed: 0, status: 'noop' };

      overdue.sort((a, b) => a.purchasedAt.getTime() - b.purchasedAt.getTime());
      const table = overdue
        .slice(0, MAX_TABLE_ROWS)
        .map((row) => [
          row.partner,
          row.shop,
          row.conversionId,
          bangkokDayKey(row.purchasedAt),
          `${row.days} days`,
        ]);

      const result = await this.opsAlerts.dispatch({
        event: 'ops.conversion.overdue_confirmation',
        // One list per Bangkok day, however many ticks or workers run.
        occurrenceId: `overdue-confirmation:${bangkokDayKey(now)}`,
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

  /**
   * #3107: a daily list of approved Involve orders that Involve has not marked
   * paid more than INVOLVE_PAYMENT_OVERDUE_DAYS after their stamped approval.
   * Same opt-in, one email per Bangkok day, and READ ONLY, like the Pending
   * list above. The filter decides who is overdue, so the database sorts by
   * approval time and caps the rows; the count is exact. Shop, conversion id
   * and dates only, never a member.
   */
  async sweepPaymentOverdue(
    now: Date = new Date(),
  ): Promise<{ listed: number; status: OverdueConfirmationStatus }> {
    if (!isOverdueConfirmationAlertEnabled()) {
      return { listed: 0, status: 'disabled' };
    }

    try {
      const approvedBy = new Date(
        now.getTime() - INVOLVE_PAYMENT_OVERDUE_DAYS * DAY_MS,
      );
      const count = await this.conversionModel.countDocuments(
        partnerPaymentOverdueMongoMatch(approvedBy) as never,
      );
      if (count === 0) return { listed: 0, status: 'noop' };

      const rows = (await this.conversionModel
        .find(partnerPaymentOverdueMongoMatch(approvedBy) as never)
        .select({
          conversion_id: 1,
          offer_id: 1,
          offer_name: 1,
          partner_approved_at: 1,
        })
        .sort({ partner_approved_at: 1 })
        .limit(MAX_TABLE_ROWS)
        .lean()) as unknown as PaymentOverdueRow[];

      const table = rows.map((row) => {
        const approvedAt =
          row.partner_approved_at instanceof Date
            ? row.partner_approved_at
            : null;
        const offerId = Number(row.offer_id);
        return [
          String(row.offer_name ?? '').trim() ||
            (Number.isSafeInteger(offerId) && offerId > 0
              ? `Offer #${offerId}`
              : '—'),
          String(row.conversion_id ?? '').trim() || '—',
          approvedAt ? bangkokDayKey(approvedAt) : '—',
          approvedAt
            ? `${Math.floor((now.getTime() - approvedAt.getTime()) / DAY_MS)} days`
            : '—',
        ];
      });

      const result = await this.opsAlerts.dispatch({
        event: 'ops.conversion.payment_overdue',
        // One list per Bangkok day, however many ticks or workers run.
        occurrenceId: `payment-overdue:${bangkokDayKey(now)}`,
        batchSize: count,
        vars: {
          count: String(count),
          days: String(INVOLVE_PAYMENT_OVERDUE_DAYS),
          occurredAt: now.toISOString(),
          ...(count > rows.length
            ? { overflowCount: String(count - rows.length) }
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
      return { listed: count, status };
    } catch (error) {
      this.logger.error(
        'Payment overdue digest failed.',
        error instanceof Error ? error.stack : String(error),
      );
      return { listed: 0, status: 'failed' };
    }
  }

  private async offerWindows(
    pending: readonly PendingRow[],
  ): Promise<Map<number, OfferWindow>> {
    const offerIds = [
      ...new Set(
        pending
          .map((row) => Number(row.offer_id))
          .filter((id) => Number.isSafeInteger(id) && id > 0),
      ),
    ];
    const byId = new Map<number, OfferWindow>();
    if (offerIds.length === 0) return byId;
    const rows = (await this.offerModel
      .find({ offer_id: mongoose.trusted({ $in: offerIds }) })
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
        flow_type: 1,
      })
      .lean()) as unknown as OfferRow[];
    for (const row of rows) {
      const offerId = Number(row.offer_id);
      if (!Number.isSafeInteger(offerId) || offerId <= 0) continue;
      // Several catalogue rows can share a partner offer id (one per market).
      // The longest window wins, so an order is never called overdue early.
      const days = promisedConfirmDays(row);
      const prior = byId.get(offerId);
      if (prior && prior.days >= days) continue;
      byId.set(offerId, {
        days,
        shop: String(row.offer_name_display || row.offer_name || '').trim(),
      });
    }
    return byId;
  }
}
