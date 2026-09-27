import type { GoGoPassValuePreview } from '@gogocash/contracts';
import { isSettledWithdrawStatus } from 'src/withdraw/withdraw-status';
import {
  applyGoGoPassQuestBoost,
  resolveGoGoPassBenefitMonth,
  resolveGoGoPassWithdrawWaiver,
} from './gogopass-benefits';

/**
 * Pure calculation behind `GET /customer-billing/gogopass/value-preview`
 * (brief section 3, "Truthful savings"). No I/O: the service loads the rows
 * and this file decides what GoGoPass would really have been worth.
 *
 * Every rule errs low. The figure is a lower bound under the live benefit
 * rules, so the paywall can never promise more than the member would have
 * got:
 *
 * - Waivers reuse the live policy (`resolveGoGoPassWithdrawWaiver`): Thai baht
 *   only, min(fee, cap), a fixed number of slots per membership-month. The
 *   hypothetical membership starts at the window start.
 * - Only settled payouts count as a saving. Every other request still takes a
 *   slot, as it does live (the slot is claimed at request time and released
 *   only on an on-chain record failure).
 * - Coupon withdrawals and withdrawals with any other discount neither count
 *   nor take a slot: coupons and GoGoPass never stack.
 * - The Quest boost reuses `applyGoGoPassQuestBoost`, per award. An award that
 *   was later reversed does not count.
 */

export const GOGOPASS_VALUE_PREVIEW_WINDOW_DAYS = 90;
const GOGOPASS_VALUE_PREVIEW_MIN_HISTORY_DAYS = 30;
/** Ledger action the Quest task engine writes every boostable award under. */
export const GOGOPASS_BOOSTABLE_QUEST_AWARD_ACTION = 'quest_task_v2';
const DAY_MS = 24 * 60 * 60 * 1000;
const QUEST_AWARD_REVERSAL_SUFFIX = ':compensation';

/** The Withdraw fields the calculation reads (a lean projection). */
export type GoGoPassValuePreviewWithdrawal = {
  coupon_code?: unknown;
  coupon_id?: unknown;
  createdAt?: unknown;
  currency?: unknown;
  gogopass_fee_waiver?: unknown;
  parent_withdraw_id?: unknown;
  status?: unknown;
  withdraw_fee_base?: unknown;
  withdraw_fee_discount?: unknown;
};

/** The Point ledger fields the calculation reads (a lean projection). */
export type GoGoPassValuePreviewQuestLedgerRow = {
  action?: unknown;
  createdAt?: unknown;
  idempotency_key?: unknown;
  point?: unknown;
  type?: unknown;
};

export function resolveGoGoPassValuePreviewWindow(now: Date): {
  endsAt: Date;
  startsAt: Date;
} {
  return {
    endsAt: new Date(now.getTime()),
    startsAt: new Date(
      now.getTime() - GOGOPASS_VALUE_PREVIEW_WINDOW_DAYS * DAY_MS,
    ),
  };
}

function timeOf(value: unknown): number | null {
  return value instanceof Date && Number.isFinite(value.getTime())
    ? value.getTime()
    : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isPresent(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

/**
 * The fee a GoGoPass waiver would have applied to, in THB as stored, or null
 * when GoGoPass could not have applied at all. A row that already carried a
 * GoGoPass waiver is read at its pre-waiver fee, like the live intake does.
 */
function waivableFee(row: GoGoPassValuePreviewWithdrawal): number | null {
  if (
    isPresent(row.coupon_id) ||
    isPresent(row.coupon_code) ||
    isPresent(row.parent_withdraw_id)
  ) {
    return null;
  }
  const baseFee = finiteNumber(row.withdraw_fee_base);
  if (baseFee === null || baseFee <= 0) return null;
  const discount = finiteNumber(row.withdraw_fee_discount) ?? 0;
  const gogopassWaiver = finiteNumber(row.gogopass_fee_waiver) ?? 0;
  if (discount > gogopassWaiver) return null;
  return baseFee;
}

function withdrawalSavings(
  withdrawals: readonly GoGoPassValuePreviewWithdrawal[],
  window: { endsAt: Date; startsAt: Date },
): { satang: number; waivers: number } {
  const rows = withdrawals
    .map((row) => ({ at: timeOf(row.createdAt), row }))
    .filter(
      (entry): entry is { at: number; row: GoGoPassValuePreviewWithdrawal } =>
        entry.at !== null &&
        entry.at >= window.startsAt.getTime() &&
        entry.at <= window.endsAt.getTime(),
    )
    .sort((left, right) => left.at - right.at);

  const occupiedSlotsByMonth = new Map<number, number[]>();
  let satang = 0;
  let waivers = 0;
  for (const { at, row } of rows) {
    const fee = waivableFee(row);
    if (fee === null || typeof row.currency !== 'string') continue;
    const monthStart = resolveGoGoPassBenefitMonth(
      window.startsAt,
      new Date(at),
    ).startsAt.getTime();
    const occupiedSlots = occupiedSlotsByMonth.get(monthStart) ?? [];
    const waiver = resolveGoGoPassWithdrawWaiver({
      active: true,
      baseFee: fee,
      currency: row.currency,
      occupiedSlots,
    });
    if (!waiver.eligible) continue;
    occupiedSlotsByMonth.set(monthStart, [...occupiedSlots, waiver.slot]);
    if (!isSettledWithdrawStatus(row.status)) continue;
    // The policy rounds the discount to 2dp THB; convert once to integer
    // satang and do every sum in integers.
    satang += Math.round(waiver.discount * 100);
    waivers += 1;
  }
  return { satang, waivers };
}

function questBoost(
  ledger: readonly GoGoPassValuePreviewQuestLedgerRow[],
  window: { endsAt: Date; startsAt: Date },
): { awards: number; points: number } {
  const reversedKeys = new Set(
    ledger
      .filter(
        (row) =>
          row.action === GOGOPASS_BOOSTABLE_QUEST_AWARD_ACTION &&
          row.type === 'remove' &&
          typeof row.idempotency_key === 'string' &&
          row.idempotency_key.endsWith(QUEST_AWARD_REVERSAL_SUFFIX),
      )
      .map((row) =>
        String(row.idempotency_key).slice(
          0,
          -QUEST_AWARD_REVERSAL_SUFFIX.length,
        ),
      ),
  );

  let awards = 0;
  let points = 0;
  for (const row of ledger) {
    const at = timeOf(row.createdAt);
    const basePoints = finiteNumber(row.point);
    if (
      row.action !== GOGOPASS_BOOSTABLE_QUEST_AWARD_ACTION ||
      row.type !== 'add' ||
      typeof row.idempotency_key !== 'string' ||
      !row.idempotency_key ||
      reversedKeys.has(row.idempotency_key) ||
      at === null ||
      at < window.startsAt.getTime() ||
      at > window.endsAt.getTime() ||
      basePoints === null ||
      basePoints <= 0
    ) {
      continue;
    }
    const { bonusPoints } = applyGoGoPassQuestBoost(basePoints, true);
    if (bonusPoints <= 0) continue;
    awards += 1;
    points += bonusPoints;
  }
  return { awards, points };
}

/**
 * What GoGoPass would have been worth to this member over the trailing
 * window, or null when there is nothing real to show: under 30 days of
 * account history, an unusable creation time, or no value at all.
 */
export function computeGoGoPassValuePreview(input: {
  accountCreatedAt: Date;
  now: Date;
  questLedger: readonly GoGoPassValuePreviewQuestLedgerRow[];
  withdrawals: readonly GoGoPassValuePreviewWithdrawal[];
}): GoGoPassValuePreview | null {
  const createdAt = timeOf(input.accountCreatedAt);
  if (
    createdAt === null ||
    input.now.getTime() - createdAt <
      GOGOPASS_VALUE_PREVIEW_MIN_HISTORY_DAYS * DAY_MS
  ) {
    return null;
  }

  const window = resolveGoGoPassValuePreviewWindow(input.now);
  const savings = withdrawalSavings(input.withdrawals, window);
  const boost = questBoost(input.questLedger, window);
  if (savings.satang === 0 && boost.points === 0) return null;

  return {
    currency: 'THB',
    questAwardCount: boost.awards,
    questBonusPoints: boost.points,
    windowDays: GOGOPASS_VALUE_PREVIEW_WINDOW_DAYS,
    windowEndAt: window.endsAt.toISOString(),
    windowStartAt: window.startsAt.toISOString(),
    withdrawFeeSavingsSatang: savings.satang,
    withdrawFeeWaiverCount: savings.waivers,
  };
}
