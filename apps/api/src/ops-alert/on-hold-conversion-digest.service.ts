import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  affiliateNetworkIdForSource,
  affiliateNetworkName,
} from 'src/admin/commission-management/affiliate-networks';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { OpsAlertService } from './ops-alert.service';

/**
 * The freeze reason this digest reports.
 *
 * Other quarantine causes (an activation mismatch, an out-of-range amount) are
 * different problems with different fixes and different copy. Folding them in
 * would produce one email telling the reader to press a Release button that is
 * not present on half the rows.
 */
const UNMATCHED_ATTRIBUTION = 'unmatched_attribution';

/**
 * Rows listed in the email. Fifty is already a long table.
 *
 * The backlog TOTAL comes from a separate count rather than the length of this
 * read. A "fifty plus one" read can only ever say "and 1 more", which for a
 * three-hundred-row backlog is a true sentence leaving a false impression —
 * precisely the failure this digest exists to prevent. One extra indexed count
 * a day is a cheap price for the real number.
 */
const MAX_LISTED = 50;

interface OnHoldRow {
  conversion_id?: number | string;
  offer_name?: string;
  source?: string;
  user_id?: unknown;
  datetime_conversion?: Date;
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

/** dd-MM-yyyy in Bangkok — the digest's day identity. */
function bangkokDay(value: Date): string {
  return bangkokStamp(value).split(' ')[0];
}

/**
 * PDPA: the alert carries a masked tail, never the member id. Enough for
 * support to match a row against the console, useless to anyone else.
 */
function maskedUserRef(value: unknown): string {
  const id = String(value ?? '').trim();
  return id.length > 6 ? `...${id.slice(-6)}` : id || '—';
}

/**
 * One email each morning listing every conversion still frozen for a missing
 * click record (#1874).
 *
 * Replaces an instant, per-conversion alert that was individually correct and
 * collectively unreadable: a bad afternoon produced twenty separate emails, and
 * a filtered inbox is how the previous backlog sat unseen for months.
 *
 * Rows that cannot be released are listed too, by the operator's decision — the
 * digest reports what is frozen, and a row whose sale the shop already rejected
 * is still frozen money they asked to see.
 */
@Injectable()
export class OnHoldConversionDigestService {
  private readonly logger = new Logger(OnHoldConversionDigestService.name);

  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  async sweepAndAlert(now: Date = new Date()): Promise<{
    listed: number;
    status: 'sent' | 'skipped' | 'noop' | 'failed';
  }> {
    try {
      const filter = {
        conversion_status: 'quarantined',
        flag_reason: UNMATCHED_ATTRIBUTION,
      };
      const listed = (await this.conversionModel
        .find(filter)
        .sort({ datetime_conversion: -1 })
        .limit(MAX_LISTED)
        .lean()) as unknown as OnHoldRow[];

      if (listed.length === 0) {
        return { listed: 0, status: 'noop' };
      }

      const total = await this.conversionModel.countDocuments(filter);
      const overflow = Math.max(0, total - listed.length);
      const table = listed.map((r) => [
        affiliateNetworkName(
          affiliateNetworkIdForSource(String(r.source ?? '')),
        ),
        String(r.offer_name ?? '').trim() || '—',
        String(r.conversion_id ?? '').trim() || '—',
        maskedUserRef(r.user_id),
        // The PURCHASE date, not when we froze it: step 3 of the email asks the
        // reader to look this conversion up on the partner's own dashboard, and
        // that is the date they will search by.
        bangkokStamp(r.datetime_conversion),
      ]);

      const result = await this.opsAlerts.dispatch({
        event: 'ops.conversion.attributed_quarantine',
        // One occurrence per Bangkok day: a retry this morning dedupes on the
        // ledger, tomorrow sends again. That repeat is the point — an
        // unreleased conversion is money still frozen, and the reminder is what
        // stops it becoming a backlog nobody is looking at.
        occurrenceId: `on-hold-conversions:${bangkokDay(now)}`,
        vars: {
          // The TRUE total, not the listed count. Trimming the table must never
          // trim the number, or the digest under-reports the very backlog it
          // exists to expose.
          count: String(total),
          ...(overflow > 0 ? { overflowCount: String(overflow) } : {}),
        },
        table,
        batchSize: total,
      });

      if (result.status === 'sent' || result.status === 'skipped_duplicate') {
        return {
          listed: listed.length,
          status: result.status === 'sent' ? 'sent' : 'skipped',
        };
      }
      this.logger.warn(
        `On-hold conversion digest not sent (${result.status}); ${total} conversion(s) remain frozen.`,
      );
      return { listed: 0, status: 'failed' };
    } catch (error) {
      this.logger.error(
        'On-hold conversion digest failed.',
        error instanceof Error ? error.stack : String(error),
      );
      return { listed: 0, status: 'failed' };
    }
  }
}
