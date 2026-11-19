import { Injectable, Logger } from '@nestjs/common';

import { isPartnerPaidSource } from 'src/common/partner-paid';
import { friendOrderFor } from 'src/point/referral-bonus-settle';
import { OpsAlertService } from './ops-alert.service';
import {
  ReferralDigestsPort,
  type WaitingReferralBonus,
} from './referral-digests.port';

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
    /** The stale bonuses and their friend orders (#6401 Part 11). */
    private readonly digests: ReferralDigestsPort,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  async sweepAndAlert(now: Date = new Date()): Promise<{
    listed: number;
    status: 'sent' | 'skipped' | 'noop' | 'failed';
  }> {
    try {
      const cutoff = new Date(now.getTime() - WAITING_DAYS * DAY_MS);
      const waiting = await this.digests.waitingBonuses(cutoff);

      if (waiting.length === 0) {
        return { listed: 0, status: 'noop' };
      }

      const labels = new Map<string, number>();
      const resync: WaitingReferralBonus[] = [];
      let decision = 0;
      let unmatched = 0;
      for (let start = 0; start < waiting.length; start += READ_CHUNK) {
        const chunk = waiting.slice(start, start + READ_CHUNK);
        const orders = await this.digests.friendOrders(chunk);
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
