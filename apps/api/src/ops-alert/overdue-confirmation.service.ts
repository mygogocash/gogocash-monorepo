import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  affiliateNetworkIdForSource,
  affiliateNetworkName,
} from 'src/admin/commission-management/affiliate-networks';
import { DEFAULT_CONFIRM_DAYS } from 'src/offer/tracking-period.util';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { bangkokDayWindow } from './ops-daily-report.service';
import { isOverdueConfirmationAlertEnabled } from './overdue-confirmation-enabled';
import { OpsAlertService } from './ops-alert.service';

const MAX_LISTED = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

interface OverdueRow {
  conversion_id?: number | string;
  offer_id?: number;
  offer_name?: string;
  source?: string;
  datetime_conversion?: Date;
  confirm_days?: number;
}

/** dd-MM-yyyy (HH:mm) in Bangkok — the shape every other ops alert uses. */
function bangkokStamp(value?: Date): string {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return '—';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Bangkok',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(value);
  const at = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${at('day')}-${at('month')}-${at('year')} (${at('hour')}:${at('minute')})`;
}

/**
 * Resolve confirm_days for a conversion: prefer the offer's stored window,
 * else the product default (30). Invalid values fall back the same way.
 */
export function resolveConfirmDays(raw: unknown): number {
  if (
    typeof raw === 'number' &&
    Number.isInteger(raw) &&
    raw >= 1 &&
    raw <= 365
  ) {
    return raw;
  }
  return DEFAULT_CONFIRM_DAYS;
}

/**
 * #3133 F3 — pending conversions past their shop's confirmation window.
 *
 * One morning digest (like the on-hold list), not one email per row. Opt-in
 * via `OVERDUE_CONFIRMATION_ALERT_ENABLED=true`. Counts and shop names only.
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

  async sweepAndAlert(now: Date = new Date()): Promise<{
    listed: number;
    status: 'sent' | 'skipped' | 'noop' | 'disabled' | 'failed';
  }> {
    if (!isOverdueConfirmationAlertEnabled()) {
      return { listed: 0, status: 'disabled' };
    }

    try {
      const rows = await this.findOverdue(now);
      if (rows.length === 0) {
        return { listed: 0, status: 'noop' };
      }

      const listed = rows.slice(0, MAX_LISTED);
      const overflow = Math.max(0, rows.length - listed.length);
      const table = listed.map((r) => [
        affiliateNetworkName(
          affiliateNetworkIdForSource(String(r.source ?? '')),
        ),
        String(r.offer_name ?? '').trim() || '—',
        String(r.conversion_id ?? '').trim() || '—',
        bangkokStamp(r.datetime_conversion),
        String(r.confirm_days ?? DEFAULT_CONFIRM_DAYS),
      ]);

      const window = bangkokDayWindow(now);
      const result = await this.opsAlerts.dispatch({
        event: 'ops.conversion.overdue_confirmation',
        occurrenceId: `overdue-confirmation:${window.day}`,
        vars: {
          count: String(rows.length),
          ...(overflow > 0 ? { overflowCount: String(overflow) } : {}),
          occurredAt: now.toISOString(),
        },
        table,
        batchSize: rows.length,
      });

      if (result.status === 'sent') {
        return { listed: listed.length, status: 'sent' };
      }
      if (result.status === 'skipped_duplicate') {
        return { listed: listed.length, status: 'skipped' };
      }
      this.logger.warn(
        `Overdue confirmation alert not sent (${result.status}).`,
      );
      return { listed: listed.length, status: 'failed' };
    } catch (error) {
      this.logger.error(
        'Overdue confirmation sweep failed.',
        error instanceof Error ? error.stack : String(error),
      );
      return { listed: 0, status: 'failed' };
    }
  }

  /**
   * Pending conversions whose purchase time + shop confirm_days is before now.
   * Joins offers for confirm_days; missing offer uses the 30-day default.
   */
  async findOverdue(now: Date = new Date()): Promise<OverdueRow[]> {
    // Oldest pending first within a wide lookback so a 365-day window is covered.
    const lookback = new Date(now.getTime() - 400 * DAY_MS);
    const pending = (await this.conversionModel
      .find({
        conversion_status: 'pending',
        datetime_conversion: { $gte: lookback, $lte: now },
      })
      .select({
        conversion_id: 1,
        offer_id: 1,
        offer_name: 1,
        source: 1,
        datetime_conversion: 1,
      })
      .sort({ datetime_conversion: 1 })
      .lean()) as unknown as OverdueRow[];

    if (pending.length === 0) return [];

    const offerIds = [
      ...new Set(
        pending
          .map((r) => r.offer_id)
          .filter(
            (id): id is number =>
              typeof id === 'number' && Number.isSafeInteger(id),
          ),
      ),
    ];
    const offers = (await this.offerModel
      .find({ offer_id: { $in: offerIds } })
      .select({ offer_id: 1, confirm_days: 1 })
      .lean()) as unknown as Array<{
      offer_id?: number;
      confirm_days?: number;
    }>;
    const confirmByOffer = new Map<number, number>();
    for (const offer of offers) {
      if (typeof offer.offer_id === 'number') {
        confirmByOffer.set(
          offer.offer_id,
          resolveConfirmDays(offer.confirm_days),
        );
      }
    }

    const overdue: OverdueRow[] = [];
    for (const row of pending) {
      const days = resolveConfirmDays(
        typeof row.offer_id === 'number'
          ? confirmByOffer.get(row.offer_id)
          : undefined,
      );
      const purchased = row.datetime_conversion;
      if (!(purchased instanceof Date) || Number.isNaN(purchased.getTime())) {
        continue;
      }
      const dueAt = purchased.getTime() + days * DAY_MS;
      if (dueAt > now.getTime()) continue;
      overdue.push({ ...row, confirm_days: days });
    }
    return overdue;
  }
}
