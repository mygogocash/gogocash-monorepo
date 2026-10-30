import { HttpException, ServiceUnavailableException } from '@nestjs/common';
import { cutMoneyToMinor } from '@gogocash/contracts';

import { WithdrawBlockedError } from './withdraw-analytics';
import {
  WITHDRAW_COMMAND_REPLAY_MISMATCH_CODE,
  WITHDRAW_COMMAND_REPLAY_SETTLED_CODE,
} from './withdraw-command-replay';

/**
 * #3113 decision 17 (founder, 30 Oct 2026, "B, with A's screen first"): when a
 * member asks to delete their account, their Confirmed balance is filed as one
 * normal bank withdrawal to their saved bank method, for the accountant, with
 * no fee. Terms v2.1 section 13: on closure, Confirmed Cashback above the
 * withdrawal threshold is paid to the member's withdrawal method.
 *
 * One per account, ever: the payout uses one fixed idempotency key, and the
 * unique index `uniq_withdraw_user_idempotency_key` (user_id, idempotency_key)
 * makes a second row impossible. A repeated request, a double tap or a new
 * request after a cancelled deletion files nothing new.
 *
 * Switch: opt-in, off by default. Only the literal `1` or `true` in
 * `ACCOUNT_CLOSURE_PAYOUT_ENABLED` files anything. Read on every call.
 */
export const ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY = 'account-closure:v1';

export function isAccountClosurePayoutEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const value = env.ACCOUNT_CLOSURE_PAYOUT_ENABLED;
  return value === '1' || value === 'true';
}

/** The saved bank method a closure payout goes to, as the withdrawal row stores it. */
type ClosurePayoutMethod = {
  account_name: string;
  account_number: string;
  bank_name: string;
};

/** Why no closure payout was filed. The balance then stays held (decision 17, A). */
export type AccountClosurePayoutSkipReason =
  | 'switch_off'
  | 'not_pending_deletion'
  | 'anonymized'
  | 'wallet_frozen'
  | 'no_bank_rail'
  | 'no_balance'
  | 'below_minimum'
  | 'already_filed'
  | 'no_bank_method'
  | 'payout_details_invalid'
  | 'withdrawals_paused'
  | 'account_returned'
  | 'balance_changed'
  | 'balance_unavailable';

/** What a closure payout would be right now. Read only. */
export type AccountClosurePayoutPlan =
  | {
      kind: 'payable';
      amount: number;
      currency: 'THB';
      minWithdraw: number;
      method: ClosurePayoutMethod;
    }
  | {
      kind: 'not_payable';
      reason: AccountClosurePayoutSkipReason;
      amount: number;
      currency: 'THB';
    };

export type AccountClosurePayoutOutcome =
  | {
      kind: 'filed';
      withdrawId: string;
      amount: number;
      currency: 'THB';
      replayed: boolean;
    }
  | { kind: 'skipped'; reason: AccountClosurePayoutSkipReason };

type SavedMethodRow = {
  readonly _id?: unknown;
  readonly account_no?: unknown;
  readonly account_name?: unknown;
  readonly bank_name?: unknown;
  readonly is_default?: unknown;
  readonly needs_update_at?: unknown;
  readonly updatedAt?: unknown;
  readonly createdAt?: unknown;
};

function filled(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function savedAt(row: SavedMethodRow): number {
  const at = row.updatedAt ?? row.createdAt;
  return at instanceof Date && Number.isFinite(at.getTime()) ? at.getTime() : 0;
}

/**
 * The saved method to pay. A method a returned transfer flagged
 * (`needs_update_at`, #3113) or with a blank field is never used. The member's
 * default wins, then the most recently saved, then the higher id.
 */
export function pickClosurePayoutMethod(
  rows: readonly SavedMethodRow[],
): ClosurePayoutMethod | null {
  const usable = rows.filter(
    (row) =>
      row.needs_update_at == null &&
      filled(row.account_no) !== '' &&
      filled(row.account_name) !== '' &&
      filled(row.bank_name) !== '',
  );
  if (usable.length === 0) return null;
  const [picked] = [...usable].sort(
    (a, b) =>
      Number(b.is_default === true) - Number(a.is_default === true) ||
      savedAt(b) - savedAt(a) ||
      String(b._id ?? '').localeCompare(String(a._id ?? '')),
  );
  return {
    account_name: filled(picked.account_name),
    account_number: filled(picked.account_no),
    bank_name: filled(picked.bank_name),
  };
}

/** The whole Confirmed THB balance in whole satang, cut, never rounded (#3106). */
export function closurePayoutAmountThb(netAmountThb: unknown): number {
  const value = typeof netAmountThb === 'number' ? netAmountThb : Number.NaN;
  if (!Number.isFinite(value) || value <= 0) return 0;
  return cutMoneyToMinor(value) / 100;
}

/**
 * Maps a refusal from the withdrawal path to a skip reason. Anything else is
 * an unexpected failure: null, and the caller rethrows it.
 */
export function closurePayoutSkipReasonOf(
  error: unknown,
): AccountClosurePayoutSkipReason | null {
  if (error instanceof WithdrawBlockedError) {
    switch (error.blockCause) {
      case 'below_minimum':
        return 'below_minimum';
      case 'wallet_frozen':
        return 'wallet_frozen';
      case 'withdrawals_paused':
        return 'withdrawals_paused';
      default:
        return 'balance_changed';
    }
  }
  if (error instanceof ServiceUnavailableException) return 'withdrawals_paused';
  if (error instanceof HttpException) {
    const body = error.getResponse();
    const code =
      typeof body === 'object' && body !== null
        ? (body as { code?: unknown }).code
        : undefined;
    if (code === 'PAYOUT_ACCOUNT_RETURNED') return 'account_returned';
    if (
      code === WITHDRAW_COMMAND_REPLAY_MISMATCH_CODE ||
      code === WITHDRAW_COMMAND_REPLAY_SETTLED_CODE
    ) {
      return 'already_filed';
    }
    if (code === 'MANUAL_CASHBACK_POLICY_UNRESOLVED') {
      return 'balance_unavailable';
    }
    return null;
  }
  if (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  ) {
    return 'already_filed';
  }
  return null;
}
