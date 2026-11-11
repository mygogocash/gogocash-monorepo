/**
 * Dual-payout (GGC + MyCashback companion) settlement contract (#2766).
 *
 * Booking still stays opt-in (`include_mycashback: true`, #1159). Once that
 * companion is requested, both legs are one payout: either half failing must
 * refuse to mark the parent complete, and the shortfall must be visible.
 */

import { ConflictException } from '@nestjs/common';

import { trustMongoOperators } from '../common/mongo-query';
import { cutMoney2, sumMoneyLines } from './cut-money';
import {
  canonicalWithdrawStatus,
  isSettledWithdrawStatus,
} from './withdraw-status';

export const WITHDRAW_MCB_HALF_INCOMPLETE = 'WITHDRAW_MCB_HALF_INCOMPLETE';

export type DualPayoutCompanionRow = {
  amount_net?: number;
  amount_total?: number;
  status?: string;
  mycashback_voided_at?: Date | string | null;
};

export type DualPayoutSettlementReason =
  | 'missing_companion'
  | 'amount_mismatch'
  | 'companion_not_pending'
  | 'partial_update';

export type DualPayoutSettlementOk = {
  ok: true;
  requiredAmount: number;
  companionCount: number;
};

export type DualPayoutSettlementFail = {
  ok: false;
  code: typeof WITHDRAW_MCB_HALF_INCOMPLETE;
  reason: DualPayoutSettlementReason;
  message: string;
  expectedAmount: number;
  actualAmount: number;
  companionCount: number;
};

export type DualPayoutSettlementResult =
  DualPayoutSettlementOk | DualPayoutSettlementFail;

/**
 * The fee leg of the wire amount only. The withdrawal fee is charged in
 * whole minor units when the withdrawal is booked (`resolve-withdraw-fee.ts`
 * cuts a couponed fee, #3106 owner call 1), so a fee booked now reads
 * unchanged here, and a fee stored earlier keeps the wire amount it was
 * booked with.
 */
function money2(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.round((parsed + Number.EPSILON) * 100) / 100;
}

/**
 * Pairing rule: withdraw X pays min(X, available MCB) on the companion leg.
 * Both sides are cut to 2 decimals, never rounded (#3106).
 * Returns 0 when either side is missing or non-positive.
 */
export function expectedMyCashbackCompanionAmount(
  requestAmount: number,
  availableMcb: number,
): number {
  const request = cutMoney2(Number(requestAmount));
  const available = cutMoney2(Number(availableMcb));
  if (request <= 0 || available <= 0) return 0;
  return Math.min(request, available);
}

/**
 * Bank-transfer wire amount: GGC + MCB − fee. Same formula the SLA reminder
 * and admin amount cell already use so ops cannot be told to pay GGC only.
 *
 * #3106 (founder approval 2026-10-21): each leg is cut to 2 decimals, never
 * rounded, like the amount operators paste into the bank app. The fee keeps
 * `money2` (see there).
 */
export function bankTransferPayoutAmount(
  ggc: unknown,
  mcb: unknown,
  fee: unknown,
): number {
  return Math.max(
    0,
    cutMoney2(cutMoney2(Number(ggc)) + cutMoney2(Number(mcb)) - money2(fee)),
  );
}

function liveCompanions<T extends DualPayoutCompanionRow>(
  companions: readonly T[],
): T[] {
  return companions.filter((row) => row.mycashback_voided_at == null);
}

/** One companion leg, cut to 2 decimals, never rounded (#3106). */
function companionLegAmount(row: DualPayoutCompanionRow): number {
  const net = Number(row.amount_net);
  if (Number.isFinite(net)) return cutMoney2(net);
  return cutMoney2(Number(row.amount_total));
}

export function liveCompanionMongoFilter(parentWithdrawId: unknown): {
  parent_withdraw_id: unknown;
  mycashback_voided_at: null;
} {
  return {
    parent_withdraw_id: trustMongoOperators(parentWithdrawId),
    mycashback_voided_at: null,
  };
}

/** #4809: the stable code of every refusal of a self-voided row. */
const WITHDRAW_MCB_ROW_VOIDED = 'WITHDRAW_MCB_ROW_VOIDED';

/**
 * #4809: true when this row's OWN MyCashback void stamp is set (#810).
 *
 * A voided row no longer settles against a MyCashback balance (the member's
 * deduction leaves it out), so its amount can be withdrawn again. Asking it
 * for payout details, returning it to pending through the member's
 * correction, approving it or marking it paid could pay the same money twice,
 * and the SLA reminder must not page it. Rejecting it, and returning an
 * approved one, stay allowed.
 *
 * `null` and a missing field both mean live, as in `liveCompanionMongoFilter`,
 * so every row written before the field existed is unchanged.
 */
export function isSelfVoidedWithdraw(
  row: { mycashback_voided_at?: unknown } | null | undefined,
): boolean {
  return row?.mycashback_voided_at != null;
}

/**
 * The same rule as a Mongo clause: rows that are not themselves voided.
 * `null` matches null and a missing field. A fresh object per call, because
 * Mongoose mutates filter objects in place.
 */
export function notSelfVoidedMongoFilter(): { mycashback_voided_at: null } {
  return { mycashback_voided_at: null };
}

const SELF_VOIDED_REFUSAL_COPY = {
  admin:
    'This MyCashback withdrawal was voided, so it cannot be moved toward payment. Nothing was changed.',
  member:
    'Our team is reviewing this withdrawal, so its bank details cannot be updated here. Contact support if you have questions.',
} as const;

/**
 * #4809: the refusal for a self-voided row, thrown before any write, so
 * nothing changes. The code reaches the client through the error filter
 * (`FEATURE_ERROR_CODES`). The member copy never says "voided".
 */
export function selfVoidedWithdrawConflict(
  audience: 'admin' | 'member',
): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code: WITHDRAW_MCB_ROW_VOIDED,
    message: SELF_VOIDED_REFUSAL_COPY[audience],
  });
}

function fail(
  reason: DualPayoutSettlementReason,
  expectedAmount: number,
  actualAmount: number,
  companionCount: number,
  message: string,
): DualPayoutSettlementFail {
  return {
    ok: false,
    code: WITHDRAW_MCB_HALF_INCOMPLETE,
    reason,
    message,
    expectedAmount,
    actualAmount,
    companionCount,
  };
}

/**
 * Fail-closed check before a parent may be marked settled (approved/paid).
 *
 * #3106: both sides are cut to 2 decimals, never rounded. Each live leg is
 * cut and the legs are added in whole satang (`sumMoneyLines`); the expected
 * half is cut. The check compares the amount the wire transfer pays for the
 * MyCashback half (`bankTransferPayoutAmount`).
 *
 * `expectedCompanionAmount`:
 * - `> 0`: the matching MCB half MUST exist at that amount
 * - `0`: opt-out / no MCB half required
 * - `null`/`undefined`: legacy row — any live companion still has to settle
 *
 * Pass `companionUpdateMatchedCount` AFTER the companion `updateMany` so a
 * no-op write cannot look like both halves paid.
 */
export function evaluateDualPayoutSettlement(input: {
  expectedCompanionAmount?: number | null;
  companions: readonly DualPayoutCompanionRow[];
  previousStatus: string;
  nextStatus: string;
  companionUpdateMatchedCount?: number;
}): DualPayoutSettlementResult {
  const next = canonicalWithdrawStatus(input.nextStatus);
  const previous = canonicalWithdrawStatus(input.previousStatus);
  const live = liveCompanions(input.companions);
  const actualAmount = sumMoneyLines(
    live.map((row) => companionLegAmount(row)),
  );
  const expected =
    input.expectedCompanionAmount == null
      ? null
      : cutMoney2(Number(input.expectedCompanionAmount));
  const requiredAmount = expected ?? actualAmount;

  if (!isSettledWithdrawStatus(next)) {
    return { ok: true, requiredAmount, companionCount: live.length };
  }

  if (expected != null && expected > 0) {
    if (live.length === 0) {
      return fail(
        'missing_companion',
        expected,
        0,
        0,
        'This withdrawal cannot be marked complete because the matching MyCashback half was not booked.',
      );
    }
    if (actualAmount !== expected) {
      return fail(
        'amount_mismatch',
        expected,
        actualAmount,
        live.length,
        `This withdrawal cannot be marked complete because the MyCashback half is ${actualAmount.toFixed(2)}, expected ${expected.toFixed(2)}.`,
      );
    }
  }

  const pending = live.filter(
    (row) => canonicalWithdrawStatus(row.status) === previous,
  );
  const alreadySettled = live.filter((row) =>
    isSettledWithdrawStatus(row.status),
  );
  if (pending.length + alreadySettled.length !== live.length) {
    return fail(
      'companion_not_pending',
      requiredAmount,
      actualAmount,
      live.length,
      'This withdrawal cannot be marked complete because a MyCashback companion is not in a payable state.',
    );
  }

  if (input.companionUpdateMatchedCount != null) {
    const needUpdate = pending.length;
    if (needUpdate > 0 && input.companionUpdateMatchedCount !== needUpdate) {
      return fail(
        'partial_update',
        requiredAmount,
        actualAmount,
        live.length,
        'This withdrawal cannot be marked complete because the MyCashback half did not settle with the GoGoCash half.',
      );
    }
  }

  return {
    ok: true,
    requiredAmount,
    companionCount: live.length,
  };
}

export function dualPayoutIncompleteConflict(
  result: DualPayoutSettlementFail,
): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code: result.code,
    message: result.message,
    expected_mcb: result.expectedAmount,
    actual_mcb: result.actualAmount,
    companion_count: result.companionCount,
    reason: result.reason,
  });
}
