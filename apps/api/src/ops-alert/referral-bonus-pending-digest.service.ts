import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';

import { isPartnerPaidSource } from 'src/common/partner-paid';
import {
  friendOrderFor,
  readFriendOrders,
} from 'src/point/referral-bonus-settle';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';
import { OpsAlertService } from './ops-alert.service';

/** A referral bonus still pending after this many days is in the digest. */
const WAITING_DAYS = 45;

/** Payout keys listed in the email. The counts are never trimmed. */
const MAX_LISTED = 20;

/** Friend orders are read this many bonuses at a time, so one `$in` stays small. */
const READ_CHUNK = 200;

/** The label for a bonus whose friend order matches no single row. */
const NO_FRIEND_ORDER = 'No matching friend order';

const DAY_MS = 24 * 60 * 60 * 1000;

/** yyyy-mm-dd in Bangkok: the digest's one occurrence per Bangkok day. */
function bangkokDay(value: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value);
  const at = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${at('year')}-${at('month')}-${at('day')}`;
}

/**
 * The raw source of a friend's purchase, as the digest names it. A missing source is
 * named as such, rather than filed under Involve the way the network mapping does.
 */
function sourceLabel(source: unknown): string {
  if (source === undefined || source === null) return 'no source';
  const text = String(source);
  return text === '' ? '(blank source)' : text;
}

/** "involve: 4, accesstrade: 1", largest group first. */
function networksOf(counts: ReadonlyMap<string, number>): string {
  return [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => `${name}: ${count}`)
    .join(', ');
}

/**
 * #3484 S2b: the daily ops digest of referral bonuses that have waited more than
 * 45 days for the partner to mark the friend's purchase paid.
 *
 * The stale set is read whole, oldest first. It is the backlog this digest exists
 * to count, and a three-field projection keeps even a large one small, so the counts
 * are exact. The friend orders are read in chunks, paired to their bonuses exactly as
 * the settle step pairs them. A bonus a re-sync can settle is listed with its payout
 * key; the rest are counted, because no re-sync settles them under the current rule
 * (M4).
 */
@Injectable()
export class ReferralBonusPendingDigestService {
  private readonly logger = new Logger(ReferralBonusPendingDigestService.name);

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
      const cutoff = new Date(now.getTime() - WAITING_DAYS * DAY_MS);
      const waiting = (await this.conversionModel
        .find(
          {
            offer_name: REFERRAL_BONUS_OFFER_NAME,
            conversion_status: 'pending',
            referral_bonus_payout_key: mongoose.trusted({ $type: 'string' }),
            datetime_conversion: mongoose.trusted({ $lt: cutoff }),
          },
          {
            referral_bonus_payout_key: 1,
            referral_bonus_source_conversion_id: 1,
          },
        )
        .sort({ datetime_conversion: 1, _id: 1 })
        .lean()) as unknown as Record<string, unknown>[];

      if (waiting.length === 0) {
        return { listed: 0, status: 'noop' };
      }

      const labels = new Map<string, number>();
      const resync: Record<string, unknown>[] = [];
      let decision = 0;
      let unmatched = 0;
      for (let start = 0; start < waiting.length; start += READ_CHUNK) {
        const chunk = waiting.slice(start, start + READ_CHUNK);
        const orders = await readFriendOrders(this.conversionModel, chunk);
        for (const bonus of chunk) {
          const order = friendOrderFor(bonus, orders);
          const label = order ? sourceLabel(order.source) : NO_FRIEND_ORDER;
          labels.set(label, (labels.get(label) ?? 0) + 1);
          if (!order) {
            unmatched += 1;
          } else if (isPartnerPaidSource(order.source)) {
            resync.push(bonus);
          } else {
            decision += 1;
          }
        }
      }

      const listed = resync.slice(0, MAX_LISTED);
      const overflow = resync.length - listed.length;
      const result = await this.opsAlerts.dispatch({
        event: 'ops.referral.bonus_pending_overdue',
        // One occurrence per Bangkok day: a retry dedupes on the ledger, and
        // tomorrow's backlog is announced again.
        occurrenceId: `referral-bonus-pending:${bangkokDay(now)}`,
        vars: {
          count: String(waiting.length),
          resyncCount: String(resync.length),
          networks: networksOf(labels),
          ...(decision > 0 ? { decisionCount: String(decision) } : {}),
          ...(unmatched > 0 ? { unmatchedCount: String(unmatched) } : {}),
          ...(overflow > 0 ? { overflowCount: String(overflow) } : {}),
        },
        table: listed.map((bonus) => [String(bonus.referral_bonus_payout_key)]),
        batchSize: waiting.length,
      });

      if (result.status === 'sent' || result.status === 'skipped_duplicate') {
        return {
          listed: listed.length,
          status: result.status === 'sent' ? 'sent' : 'skipped',
        };
      }
      this.logger.warn(
        `Referral bonus pending digest not sent (${result.status}); ${waiting.length} bonus(es) still waiting.`,
      );
      return { listed: 0, status: 'failed' };
    } catch (error) {
      this.logger.error(
        'Referral bonus pending digest failed.',
        error instanceof Error ? error.stack : String(error),
      );
      return { listed: 0, status: 'failed' };
    }
  }
}
