import { cutMoney2 } from '@gogocash/contracts';

import { normalizeMissionOrderStatus } from 'src/admin/missing-orders/missing-order-status';
import { bangkokDayKey } from 'src/utils/bangkok-day';

/**
 * What the inbox AI may see of one member's own records (stage 3 of the
 * LINE OA support plan, drafts first). Pure projections, no reads.
 *
 * The inputs are the member-facing shapes the app already gets for the same
 * member: `toMemberListCheck` conversions (`POST /withdraw/list-check`, with
 * `memberStatusWords`), `toMemberWithdrawPage` rows (`GET /withdraw`) and the
 * member's missing-order claims. Nothing here computes money: amounts are
 * passed through as the source holds them, cut (never rounded) to 2
 * decimals, with their currency. Days are Bangkok calendar days.
 *
 * Each projection is an allowlist. A field added to a source later stays out
 * of the AI's view until it is added here on purpose. Identifiers the
 * customer might quote are cut to their last 4 characters, so a draft can say
 * "ออเดอร์ ***8841" without the AI ever holding the full id. Account names,
 * emails, phones, notes, evidence and admin ids never appear.
 */

export const AI_ORDER_ROW_LIMIT = 20;
export const AI_CLAIM_ROW_LIMIT = 20;
export const AI_WITHDRAWAL_ROW_LIMIT = 10;

export type AiOrderStatus = 'pending' | 'approved' | 'rejected';
export type AiClaimStatus =
  'submitted' | 'in_review' | 'confirmed' | 'rejected';

export type AiOrderRow = {
  shop: string | null;
  purchase_day: string | null;
  currency: string | null;
  order_value: string | null;
  member_cashback: string | null;
  status: AiOrderStatus | null;
  rejection_reason_type: string | null;
  order_id: string | null;
};

export type AiClaimRow = {
  shop: string | null;
  purchase_day: string | null;
  submitted_day: string | null;
  currency: string | null;
  order_value: string | null;
  status: AiClaimStatus;
  resolved_day: string | null;
  order_id: string | null;
};

export type AiWithdrawalRow = {
  requested_day: string | null;
  currency: string | null;
  amount_total: string | null;
  amount_net: string | null;
  method: string | null;
  bank: string | null;
  account: string | null;
  status: string | null;
};

export type AiOrderFilter = {
  shop?: string | null;
  status?: AiOrderStatus | null;
  purchasedFrom?: string | null;
  purchasedTo?: string | null;
};

type Row = Record<string, unknown>;

function asRows(value: unknown): Row[] {
  return Array.isArray(value)
    ? value.filter(
        (v): v is Row => !!v && typeof v === 'object' && !Array.isArray(v),
      )
    : [];
}

function text(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

/** `***` plus the last 4 characters, or null. Short ids are fully hidden. */
export function lastFour(value: unknown): string | null {
  const t = text(value);
  if (!t) return null;
  const compact = t.replace(/[\s-]/g, '');
  return compact.length > 4 ? `***${compact.slice(-4)}` : '***';
}

/** Cut, never rounded, to 2 decimals. Non-numbers give null. */
export function cutMoney(value: unknown): string | null {
  const n = typeof value === 'string' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  // The shared cut (`@gogocash/contracts` money-cut): cut on the digits, never
  // through a float multiply, so 19.99 stays 19.99.
  return cutMoney2(n).toFixed(2);
}

export function bangkokDay(value: unknown): string | null {
  const d =
    value instanceof Date
      ? value
      : typeof value === 'string' || typeof value === 'number'
        ? new Date(value)
        : null;
  return d && !Number.isNaN(d.getTime()) ? bangkokDayKey(d) : null;
}

function orderStatus(value: unknown): AiOrderStatus | null {
  const t = text(value)?.toLowerCase();
  return t === 'pending' || t === 'approved' || t === 'rejected' ? t : null;
}

function sameShop(a: string | null, wanted: string): boolean {
  if (!a) return false;
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9ก-๙]/g, '');
  const x = norm(a);
  const y = norm(wanted);
  return !!y && (x.includes(y) || y.includes(x));
}

/**
 * The member's conversions, newest purchase first, filtered, at most
 * `AI_ORDER_ROW_LIMIT`. `rows` are the member route's conversions, already in
 * the member's status words.
 */
export function aiOrderRows(
  rows: unknown,
  filter: AiOrderFilter = {},
): AiOrderRow[] {
  const projected = asRows(rows).map((r): AiOrderRow & { _at: number } => {
    const at = r.datetime_conversion ?? r.createdAt;
    const time = at ? new Date(at as string).getTime() : NaN;
    return {
      shop: text(r.offer_name),
      purchase_day: bangkokDay(at),
      currency: text(r.currency),
      order_value: cutMoney(r.sale_amount),
      member_cashback: cutMoney(r.payoutNew),
      status: orderStatus(r.conversion_status),
      rejection_reason_type: text(r.rejection_reason_type),
      order_id: lastFour(r.adv_sub1 ?? r.order_id ?? r.conversion_id),
      _at: Number.isNaN(time) ? -Infinity : time,
    };
  });
  return projected
    .filter((r) => !filter.shop || sameShop(r.shop, filter.shop))
    .filter((r) => !filter.status || r.status === filter.status)
    .filter(
      (r) =>
        !filter.purchasedFrom || (r.purchase_day ?? '') >= filter.purchasedFrom,
    )
    .filter(
      (r) =>
        !filter.purchasedTo || (r.purchase_day ?? '9999') <= filter.purchasedTo,
    )
    .sort((a, b) => b._at - a._at)
    .slice(0, AI_ORDER_ROW_LIMIT)
    .map(({ _at: _ignored, ...row }) => row);
}

const CLAIM_STATUS: Record<string, AiClaimStatus> = {
  pending: 'submitted',
  under_review: 'in_review',
  approved: 'confirmed',
  rejected: 'rejected',
};

/** The member's missing-order claims, in the order given (newest filed first). */
export function aiClaimRows(rows: unknown): AiClaimRow[] {
  return asRows(rows)
    .slice(0, AI_CLAIM_ROW_LIMIT)
    .map((r) => {
      const offer = (r.offer_snapshot ?? {}) as Row;
      return {
        shop: text(offer.name),
        purchase_day: bangkokDay(r.purchase_date),
        submitted_day: bangkokDay(r.createdAt),
        currency: text(r.currency),
        order_value: cutMoney(r.order_amount),
        status:
          CLAIM_STATUS[normalizeMissionOrderStatus(r.status)] ?? 'submitted',
        resolved_day: bangkokDay(r.resolved_at),
        order_id: lastFour(r.order_id),
      };
    });
}

/**
 * The member's withdrawals, in the order given (newest first). The bank
 * account is shown as its last 4 digits; the account name never leaves.
 */
export function aiWithdrawalRows(rows: unknown): AiWithdrawalRow[] {
  return asRows(rows)
    .slice(0, AI_WITHDRAWAL_ROW_LIMIT)
    .map((r) => ({
      requested_day: bangkokDay(r.createdAt),
      currency: text(r.currency),
      amount_total: cutMoney(r.amount_total),
      amount_net: cutMoney(r.amount_net),
      method: text(r.method),
      bank: text(r.bank_name),
      account: lastFour(r.account_number),
      status: text(r.status),
    }));
}
