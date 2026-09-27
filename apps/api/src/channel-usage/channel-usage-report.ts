/**
 * Pure helpers behind `GET /admin/channel-usage` (plan §0.2, §5.7).
 *
 * Everything here is deterministic and I/O-free so the rules that decide what
 * the cost card says — month boundaries, which rows count as a paid LINE
 * message, how the THB estimate is built — are unit-tested without Mongo.
 */

import type {
  ChannelUsageEstimate,
  ChannelUsageMonth,
} from './channel-usage.types';

/** Thailand has no DST, so Asia/Bangkok is always UTC+7. */
const BANGKOK_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

export const BANGKOK_TIMEZONE = 'Asia/Bangkok';

export type MonthWindow = {
  /** `YYYY-MM` in Asia/Bangkok. */
  month: string;
  /** Inclusive UTC instant of Bangkok midnight on the 1st. */
  start: Date;
  /** Exclusive UTC instant of Bangkok midnight on the next month's 1st. */
  end: Date;
};

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function bangkokMonthKey(at: Date): string {
  const shifted = new Date(at.getTime() + BANGKOK_UTC_OFFSET_MS);
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}`;
}

function bangkokMonthStart(year: number, monthIndex: number): Date {
  return new Date(Date.UTC(year, monthIndex, 1) - BANGKOK_UTC_OFFSET_MS);
}

/**
 * The current Bangkok month and the `count - 1` months before it, NEWEST
 * FIRST (`[0]` is "this month" on the card).
 */
export function bangkokMonthWindows(now: Date, count: number): MonthWindow[] {
  const shifted = new Date(now.getTime() + BANGKOK_UTC_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const monthIndex = shifted.getUTCMonth();
  const windows: MonthWindow[] = [];
  for (let back = 0; back < count; back += 1) {
    const start = bangkokMonthStart(year, monthIndex - back);
    const end = bangkokMonthStart(year, monthIndex - back + 1);
    windows.push({ month: bangkokMonthKey(start), start, end });
  }
  return windows;
}

/** One `$group` row from the support_messages usage aggregation. */
export type SupportMessageGroup = {
  month: string;
  channel: string;
  direction: string;
  delivery_kind: string | null;
  delivery_state: string | null;
  kind: string | null;
  outcome: string | null;
  /** `sent_by_admin_id` is set, i.e. a human staff reply. */
  staff: boolean;
  count: number;
};

export type SupportMessageCounts = Pick<ChannelUsageMonth, 'messenger'> & {
  line: Pick<
    ChannelUsageMonth['line'],
    'inbox_push_sent' | 'reply_ack_sent' | 'inbound'
  >;
  in_app: Pick<
    ChannelUsageMonth['in_app'],
    'member_messages' | 'staff_replies' | 'auto_replies' | 'self_serve_resolved'
  >;
};

export function emptySupportMessageCounts(): SupportMessageCounts {
  return {
    line: { inbox_push_sent: 0, reply_ack_sent: 0, inbound: 0 },
    messenger: { sent: 0, inbound: 0 },
    in_app: {
      member_messages: 0,
      staff_replies: 0,
      auto_replies: 0,
      self_serve_resolved: 0,
    },
  };
}

/**
 * Absent `delivery_state` means sent (plan §5.8): rows written before S4
 * never carried one. `pending` and `failed` never reached the provider as far
 * as we know, so they are not billed and not counted.
 */
function wasDelivered(group: SupportMessageGroup): boolean {
  return group.delivery_state === null || group.delivery_state === 'sent';
}

/**
 * Folds the aggregation rows into per-month counters.
 *
 * Pre-S4 rows carry no `delivery_kind`. Before S4 the only LINE outbound path
 * was the paid Push API and the only Messenger path was the Send API, so a
 * missing kind is counted as `line_push` / `messenger_send` respectively.
 * Unknown channels are ignored rather than guessed into a bucket.
 */
export function foldSupportMessageGroups(
  groups: readonly SupportMessageGroup[],
): Map<string, SupportMessageCounts> {
  const byMonth = new Map<string, SupportMessageCounts>();
  const bucket = (month: string) => {
    let counts = byMonth.get(month);
    if (!counts) {
      counts = emptySupportMessageCounts();
      byMonth.set(month, counts);
    }
    return counts;
  };

  for (const group of groups) {
    const counts = bucket(group.month);
    const n = Number.isFinite(group.count) ? group.count : 0;
    const inbound = group.direction === 'inbound';
    const outbound = group.direction === 'outbound';

    switch (group.channel) {
      case 'line_oa': {
        if (inbound) counts.line.inbound += n;
        if (!outbound || !wasDelivered(group)) break;
        const kind = group.delivery_kind ?? 'line_push';
        if (kind === 'line_push') counts.line.inbox_push_sent += n;
        else if (kind === 'line_reply') counts.line.reply_ack_sent += n;
        break;
      }
      case 'messenger': {
        if (inbound) counts.messenger.inbound += n;
        if (!outbound || !wasDelivered(group)) break;
        if ((group.delivery_kind ?? 'messenger_send') === 'messenger_send') {
          counts.messenger.sent += n;
        }
        break;
      }
      case 'in_app': {
        if (inbound) {
          counts.in_app.member_messages += n;
          if (
            group.kind === 'self_serve_outcome' &&
            group.outcome === 'helped'
          ) {
            counts.in_app.self_serve_resolved += n;
          }
          break;
        }
        if (!outbound || !wasDelivered(group)) break;
        if (group.kind === 'auto_reply') counts.in_app.auto_replies += n;
        else if (group.staff) counts.in_app.staff_replies += n;
        break;
      }
      default:
        break;
    }
  }
  return byMonth;
}

/** One projected in-app message row for the first-response scan. */
export type FirstResponseRow = {
  thread_id: unknown;
  direction: string;
  kind: string | null;
  outcome: string | null;
  staff: boolean;
  /** Absent/null means sent (pre-S4 rows never carried one), as in the counts. */
  delivery_state?: string | null;
  createdAt: Date;
};

/**
 * A member message that puts the thread in the staff queue (plan §5.3): free
 * text (pre-S4 rows have no kind and were all text), or an explicit "need
 * help" after a self-serve answer. Topic/context taps and "helped" stay
 * self-serve and must not start a staff response clock.
 */
function startsWait(row: FirstResponseRow): boolean {
  if (row.direction !== 'inbound') return false;
  if (row.kind === null || row.kind === 'text') return true;
  return row.kind === 'self_serve_outcome' && row.outcome === 'need_help';
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * A human staff reply that reached the member. A `pending` or `failed` claim
 * (plan §5.5) is not a response: the member never saw it.
 */
function endsWait(row: FirstResponseRow): boolean {
  if (row.direction !== 'outbound' || !row.staff) return false;
  const state = row.delivery_state ?? null;
  return state === null || state === 'sent';
}

/**
 * Median staff first-response time in whole seconds per Bangkok month.
 *
 * Each "wait" starts at the first queue-worthy member message after the last
 * staff reply and ends at the next human staff reply that was SENT;
 * auto-replies, system messages and pending/failed staff claims do not end it.
 *
 * The sample is bucketed by the Bangkok month of the reply, so every answered
 * wait counts exactly once, in the month it was answered. With `window`, only
 * replies inside `[start, end)` are sampled; earlier rows are lookback context
 * that lets a wait which began before the window, and was answered inside it,
 * be measured. Waits still unanswered are left out — there is no response
 * time to report yet, and inventing one would be a lie on the card.
 *
 * Rows must be ordered by (thread_id, createdAt, _id).
 */
export function medianFirstResponseByMonth(
  rows: readonly FirstResponseRow[],
  window?: { start: Date; end: Date },
): Map<string, number> {
  const samples = new Map<string, number[]>();
  let currentThread: string | null = null;
  let waitingSince: Date | null = null;

  for (const row of rows) {
    const threadKey = String(row.thread_id);
    if (threadKey !== currentThread) {
      currentThread = threadKey;
      waitingSince = null;
    }
    if (startsWait(row)) {
      waitingSince ??= row.createdAt;
      continue;
    }
    if (endsWait(row) && waitingSince) {
      const repliedAt = row.createdAt.getTime();
      const seconds = (repliedAt - waitingSince.getTime()) / 1000;
      const inWindow =
        !window ||
        (repliedAt >= window.start.getTime() &&
          repliedAt < window.end.getTime());
      if (seconds >= 0 && inWindow) {
        const month = bangkokMonthKey(row.createdAt);
        const list = samples.get(month) ?? [];
        list.push(seconds);
        samples.set(month, list);
      }
      waitingSince = null;
    }
  }

  const medians = new Map<string, number>();
  for (const [month, values] of samples) {
    medians.set(month, Math.round(median(values)));
  }
  return medians;
}

/**
 * Owner-supplied, non-secret pricing inputs (Q1). All optional; any that is
 * missing makes the estimate `null` and is named in `missing`.
 *
 * - `LINE_EXTRA_MESSAGE_PRICE_SATANG` — overage price per message.
 * - `LINE_PLAN_FEE_SATANG` — monthly plan fee (`0` for a free plan).
 * - `LINE_PLAN_FREE_QUOTA` — messages included in the plan. Optional
 *   override: LINE's quota endpoint returns a *target limit*, which on paid
 *   plans can be an operator-set cap rather than the included quota, or
 *   absent (`type: none`).
 */
export type LineCostConfig = {
  overage_price_satang: number | null;
  plan_fee_satang: number | null;
  free_quota_override: number | null;
};

const NON_NEGATIVE_INTEGER = /^\d{1,12}$/;

function parseNonNegativeInteger(raw: string | undefined): number | null {
  const value = raw?.trim() ?? '';
  if (!NON_NEGATIVE_INTEGER.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function readLineCostConfig(
  env: Record<string, string | undefined> = process.env,
): LineCostConfig {
  return {
    overage_price_satang: parseNonNegativeInteger(
      env.LINE_EXTRA_MESSAGE_PRICE_SATANG,
    ),
    plan_fee_satang: parseNonNegativeInteger(env.LINE_PLAN_FEE_SATANG),
    free_quota_override: parseNonNegativeInteger(env.LINE_PLAN_FREE_QUOTA),
  };
}

export type LineQuotaReading = {
  quota_type: 'none' | 'limited';
  quota_value: number | null;
  total_usage: number;
};

/**
 * `est = max(0, consumed - free_quota) x overage_price + plan_fee` (plan §0.2).
 * Labelled `est`; never presented as a bill.
 *
 * When only `LINE_PLAN_FEE_SATANG` is unknown, the overage part is still
 * reported as `basis: 'overage_est'` (with `plan_fee` in `missing`): the card
 * labels it "overage estimate", never the monthly cost. Any other missing
 * input gives `amount_satang: null` — a number without the overage price, the
 * usage or the free quota would understate the cost.
 */
export function estimateLineCost(
  reading: LineQuotaReading | null,
  config: LineCostConfig,
): ChannelUsageEstimate {
  const missing: string[] = [];
  if (config.overage_price_satang === null) missing.push('overage_price');
  if (config.plan_fee_satang === null) missing.push('plan_fee');
  if (reading === null) missing.push('quota_consumed');

  const freeQuota =
    config.free_quota_override ??
    (reading?.quota_type === 'limited' ? reading.quota_value : null);
  if (freeQuota === null) missing.push('free_quota');

  const overagePrice = config.overage_price_satang;
  const onlyPlanFeeMissing = missing.length === 1 && missing[0] === 'plan_fee';
  if (
    (missing.length > 0 && !onlyPlanFeeMissing) ||
    reading === null ||
    freeQuota === null ||
    overagePrice === null
  ) {
    return { amount_satang: null, basis: 'est', missing };
  }

  const overage = Math.max(0, reading.total_usage - freeQuota) * overagePrice;
  if (config.plan_fee_satang === null) {
    return { amount_satang: overage, basis: 'overage_est', missing };
  }
  return {
    amount_satang: overage + config.plan_fee_satang,
    basis: 'est',
    missing,
  };
}
