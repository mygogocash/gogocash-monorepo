import {
  BadRequestException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { cutMoneyToMinor } from '@gogocash/contracts';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { WithdrawBlockedError } from './withdraw-analytics';
import {
  WITHDRAW_COMMAND_REPLAY_MISMATCH_CODE,
  WITHDRAW_COMMAND_REPLAY_SETTLED_CODE,
} from './withdraw-command-replay';
import { isReleasedWithdrawStatus } from './withdraw-status';

/**
 * #3113 decision 17 (founder, 30 Oct 2026, "B, with A's screen first"): when a
 * member asks to delete their account, their Confirmed balance is filed as one
 * normal bank withdrawal to their saved bank method, for the accountant, with
 * no fee. Terms v2.1 section 13: on closure, Confirmed Cashback above the
 * withdrawal threshold is paid to the member's withdrawal method.
 *
 * #3113 Call 4 (founder decision, 11 Dec 2026, Option A): a failed or returned
 * closure payout (`rejected` or `returned`, `WITHDRAW_RELEASED_STATUSES`) may
 * be filed again at a later deletion request using the next deterministic
 * attempt key (`account-closure:v1:2`, `account-closure:v1:3`, ...). Any
 * active or settled closure payout (`pending`, `awaiting_payout_details`,
 * `approved`, `paid`, `completed`, or any unknown stored status) blocks
 * filing (`already_filed`). The unique index
 * `uniq_withdraw_user_idempotency_key` (user_id, idempotency_key) plus the
 * per-member `withdraw_lock_seq` lock inside `createBankTransfer` prevent
 * concurrent double-filing. A member cannot take any key under
 * `account-closure:` (`assertMemberIdempotencyKeyAllowed`, #3113 slice 2).
 * Decision record:
 * https://github.com/mygogocash/gogocash-monorepo/issues/3113#issuecomment-6858267911
 * (Option A), chosen with "all a":
 * https://github.com/mygogocash/gogocash-monorepo/issues/3113#issuecomment-7610671514
 *
 * #3113 founder decision 1C (11 Dec 2026): no limit on the number of closure
 * payout attempts per member. Each later deletion request after a released
 * attempt files the next one:
 * https://github.com/mygogocash/gogocash-monorepo/issues/3113#issuecomment-7620313302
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

/**
 * #3113 Call 4: the closure write's refusal when the member already has a
 * non-released account-closure payout under the per-member lock. Thrown only
 * with the closure option, which no route sets, so it never reaches a client;
 * it maps to the `already_filed` skip.
 */
export const ACCOUNT_CLOSURE_ALREADY_FILED = 'ACCOUNT_CLOSURE_ALREADY_FILED';

/**
 * #3113 Call 4: the closure write's refusal when the locked balance differs
 * from the amount the caller planned (for instance because an earlier attempt
 * was rejected/returned between planning the balance read and locking the
 * member). Thrown only with `accountClosure`, so the orchestrator can re-plan
 * once with the full unlocked balance instead of filing a partial payout.
 *
 * Founder decision: #3113 decision 17 (30 Oct 2026), a closure files the
 * member's whole Confirmed THB balance as one fee-free bank withdrawal:
 * https://github.com/mygogocash/gogocash-monorepo/issues/3113#issuecomment-6517084746
 * (as built in slice 1:
 * https://github.com/mygogocash/gogocash-monorepo/issues/3113#issuecomment-6524219304).
 */
export const ACCOUNT_CLOSURE_BALANCE_CHANGED =
  'ACCOUNT_CLOSURE_BALANCE_CHANGED';

/** True when `error` is a `409 ACCOUNT_CLOSURE_BALANCE_CHANGED` conflict. */
export function isAccountClosureBalanceChangedError(error: unknown): boolean {
  if (!(error instanceof HttpException)) return false;
  const body = error.getResponse();
  return (
    typeof body === 'object' &&
    body !== null &&
    (body as { code?: unknown }).code === ACCOUNT_CLOSURE_BALANCE_CHANGED
  );
}

/**
 * Upper bound on parsed attempt suffixes, so key arithmetic stays in safe
 * integers. Not a limit on attempts: the founder chose none (#3113 decision 1C,
 * https://github.com/mygogocash/gogocash-monorepo/issues/3113#issuecomment-7620313302),
 * and a member would need a million deletion requests to reach it.
 */
const MAX_CLOSURE_ATTEMPT_NUMBER = 1_000_000;

/**
 * Lexicographic bounds matching every re-filed attempt key under `${baseKey}:`
 * (`account-closure:v1:2`, ...). Because ASCII `:` (0x3A) immediately precedes
 * `;` (0x3B), `[lower, upper)` matches every string starting with `${baseKey}:`
 * and nothing else on the `(user_id, idempotency_key)` B-tree index in both
 * MongoDB and PostgreSQL (`COLLATE "C"`), with no regex or LIKE escaping.
 */
export function closurePayoutKeyPrefixBounds(
  baseKey: string = ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
): { readonly lower: string; readonly upper: string } {
  return { lower: `${baseKey}:`, upper: `${baseKey};` };
}

/**
 * Mongo filter matching `baseKey` (attempt 1) or any re-filed attempt key
 * under `${baseKey}:` (#3113 Call 4). Returns a fresh object per call.
 */
export function closurePayoutKeyMongoMatch(
  baseKey: string = ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
): { $or: Array<Record<string, unknown>> } {
  const { lower, upper } = closurePayoutKeyPrefixBounds(baseKey);
  return {
    $or: [
      { idempotency_key: baseKey },
      { idempotency_key: { $gte: lower, $lt: upper } },
    ],
  };
}

/** True when `key` is a valid, bounded member of the `baseKey` closure-payout family. */
export function isAccountClosurePayoutKey(
  key: unknown,
  baseKey: string = ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
): boolean {
  return closurePayoutAttemptNumber(key, baseKey) !== null;
}

/** A stored closure payout row as the filing-slot check reads it. */
export type ClosurePayoutHistoryRow = {
  readonly _id?: unknown;
  readonly idempotency_key?: unknown;
  readonly status?: unknown;
};

export type ClosurePayoutFilingSlot =
  | { readonly kind: 'blocked' }
  | { readonly kind: 'available'; readonly idempotencyKey: string };

/**
 * Parses the 1-based attempt number from a closure payout key under `baseKey`:
 * `baseKey` itself is attempt 1; `${baseKey}:<n>` with an integer `<n>` in
 * `[2, MAX_CLOSURE_ATTEMPT_NUMBER]` is attempt `n`. Any other value returns
 * null.
 */
export function closurePayoutAttemptNumber(
  key: unknown,
  baseKey: string = ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
): number | null {
  if (typeof key !== 'string') return null;
  if (key === baseKey) return 1;
  const prefix = `${baseKey}:`;
  if (!key.startsWith(prefix)) return null;
  const suffix = key.slice(prefix.length);
  if (!/^[1-9]\d*$/.test(suffix)) return null;
  const parsed = Number(suffix);
  return Number.isSafeInteger(parsed) &&
    parsed >= 2 &&
    parsed <= MAX_CLOSURE_ATTEMPT_NUMBER
    ? parsed
    : null;
}

/**
 * #3113 Call 4: resolves whether a member may file (or re-file) an
 * account-closure payout and which deterministic idempotency key that attempt
 * uses.
 *
 * - Any prior closure payout whose canonical status is NOT in
 *   `WITHDRAW_RELEASED_STATUSES` (`rejected` | `returned`) returns `blocked`
 *   (failing closed for active, settled, missing, or unknown statuses).
 * - No prior closure payout -> `baseKey` (`account-closure:v1`).
 * - Only released prior closure payouts -> `${baseKey}:${n}` (`n >= 2`),
 *   strictly above prior attempt numbers and row count, collision-free with
 *   every stored key.
 */
export function resolveClosurePayoutFilingSlot(
  priorPayouts: readonly ClosurePayoutHistoryRow[],
  baseKey: string = ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
): ClosurePayoutFilingSlot {
  if (priorPayouts.length === 0) {
    return { kind: 'available', idempotencyKey: baseKey };
  }
  const usedKeys = new Set<string>();
  let maxAttempt = 1;
  for (const row of priorPayouts) {
    if (!isReleasedWithdrawStatus(row.status)) {
      return { kind: 'blocked' };
    }
    if (typeof row.idempotency_key === 'string') {
      usedKeys.add(row.idempotency_key);
    }
    const attempt = closurePayoutAttemptNumber(row.idempotency_key, baseKey);
    if (attempt !== null && attempt > maxAttempt) {
      maxAttempt = attempt;
    }
  }
  let nextAttempt = Math.max(priorPayouts.length, maxAttempt, 1) + 1;
  while (usedKeys.has(`${baseKey}:${nextAttempt}`)) {
    nextAttempt += 1;
  }
  if (nextAttempt > MAX_CLOSURE_ATTEMPT_NUMBER) {
    return { kind: 'blocked' };
  }
  return {
    kind: 'available',
    idempotencyKey: `${baseKey}:${nextAttempt}`,
  };
}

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
    if (code === ACCOUNT_CLOSURE_ALREADY_FILED) return 'already_filed';
    if (code === ACCOUNT_CLOSURE_BALANCE_CHANGED) return 'balance_changed';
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
  if (error instanceof DuplicateKeyError) {
    return 'already_filed';
  }
  if (
    typeof error === 'object' &&
    error !== null &&
    ((error as { code?: unknown }).code === 11000 ||
      (error as { code?: unknown }).code === '23505')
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
