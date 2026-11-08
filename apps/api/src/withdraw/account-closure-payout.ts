import {
  BadRequestException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';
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
 * request after a cancelled deletion files nothing new. A member cannot take
 * the key with a request of their own: `assertMemberIdempotencyKeyAllowed`
 * refuses every member key under `account-closure:` (#3113 slice 2).
 *
 * Switch: opt-in, off by default. Only the literal `1` or `true` in
 * `ACCOUNT_CLOSURE_PAYOUT_ENABLED` files anything. Read on every call.
 */
export const ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY = 'account-closure:v1';

/**
 * #5862 R-L6: the closure write's refusal when the member row it locked has
 * no deletion pending (a cancel landed after the plan). Thrown only with the
 * closure option, which no route sets, so it never reaches a client; it maps
 * to the `not_pending_deletion` skip.
 */
export const ACCOUNT_CLOSURE_NOT_PENDING = 'ACCOUNT_CLOSURE_NOT_PENDING';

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
      // #3113 slice 2: the live THB minimum once the balance was read. Null
      // when the plan stopped before reading it (anonymized, wallet_frozen,
      // no_bank_rail); `amount` is then 0 because nothing was read.
      minWithdraw: number | null;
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
    if (code === ACCOUNT_CLOSURE_NOT_PENDING) return 'not_pending_deletion';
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

/**
 * #3113 slice 2: what the app's "withdraw first" step may see before a
 * deletion (`GET /withdraw/account-closure-payout`). `amount` and
 * `min_withdraw` are THB; the plan cuts the amount to whole satang. `bank` is
 * set only when the payout can be filed, and never holds the account name or
 * the full account number.
 */
export type AccountClosurePayoutAnswer = {
  amount: number;
  currency: 'THB';
  min_withdraw: number | null;
  payable: boolean;
  reason: AccountClosurePayoutSkipReason | null;
  bank: { bank_name: string; account_last4: string | null } | null;
  files_on_delete: boolean;
};

/**
 * The last 4 digits of an account number, digits only, as the app masks a
 * saved account. Null when the number has 4 digits or fewer, so the whole
 * number is never returned.
 */
function accountLast4(accountNumber: string): string | null {
  const digits = accountNumber.replace(/\D/g, '');
  return digits.length > 4 ? digits.slice(-4) : null;
}

/**
 * The answer, built field by field from the plan (never spread, so nothing
 * else on the plan can leak). `files_on_delete` is true only while the switch
 * is on and the plan is payable: deleting now would file this payout.
 */
export function toAccountClosurePayoutAnswer(
  plan: AccountClosurePayoutPlan,
  switchOn: boolean,
): AccountClosurePayoutAnswer {
  if (plan.kind === 'payable') {
    return {
      amount: plan.amount,
      currency: 'THB',
      min_withdraw: plan.minWithdraw,
      payable: true,
      reason: null,
      bank: {
        bank_name: plan.method.bank_name,
        account_last4: accountLast4(plan.method.account_number),
      },
      files_on_delete: switchOn,
    };
  }
  return {
    amount: plan.amount,
    currency: 'THB',
    min_withdraw: plan.minWithdraw,
    payable: false,
    reason: plan.reason,
    bank: null,
    files_on_delete: false,
  };
}

/**
 * #3113 slice 2 (slice 1 review LOW 2): every idempotency key under this
 * prefix belongs to the server's account-closure payout. A member who sent
 * `account-closure:v1` on an ordinary withdrawal would file a fee-paying row
 * under the closure key and use up their one closure payout.
 */
const ACCOUNT_CLOSURE_IDEMPOTENCY_KEY_PREFIX = 'account-closure:';

/**
 * Refuses a member-supplied Idempotency-Key in the closure payout's key space,
 * in any letter case, with a 400. Every member withdrawal route calls it with
 * the trimmed key; the closure payout itself does not.
 */
export function assertMemberIdempotencyKeyAllowed(
  key: string | null | undefined,
): void {
  if (
    typeof key === 'string' &&
    key.toLowerCase().startsWith(ACCOUNT_CLOSURE_IDEMPOTENCY_KEY_PREFIX)
  ) {
    throw new BadRequestException({
      statusCode: 400,
      code: 'IDEMPOTENCY_KEY_RESERVED',
      message:
        'This Idempotency-Key is reserved. Send the request again with a different key.',
    });
  }
}
