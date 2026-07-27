import { HttpException } from '@nestjs/common';
import type { WithdrawBlockedProps } from '@gogocash/analytics-schema';

/** Fixed failure reasons — never admin free text. */
export const WITHDRAW_FAILURE_REASON = {
  ADMIN_REJECTED: 'admin_rejected',
  ON_CHAIN_RECORD_FAILED: 'on_chain_record_failed',
  CHAIN_RECORD_FAILED_AFTER_SUBMISSION:
    'chain_record_failed_after_external_submission',
} as const;

export type WithdrawFailureReason =
  (typeof WITHDRAW_FAILURE_REASON)[keyof typeof WITHDRAW_FAILURE_REASON];

export type WithdrawBlockReason = WithdrawBlockedProps['block_reason'];

export type WithdrawBlockCause =
  | 'below_minimum'
  | 'insufficient_balance'
  | 'negative_receive'
  | 'wallet_frozen'
  | 'withdrawals_paused'
  | 'unknown';

/**
 * Map a fee-preview / balance-gate rejection onto the schema's closed
 * `block_reason` set. Exact money amounts never leave this helper.
 */
export function mapWithdrawBlockReason(
  reason: WithdrawBlockCause,
): WithdrawBlockReason {
  switch (reason) {
    case 'below_minimum':
    case 'negative_receive':
      return 'min_amount';
    case 'withdrawals_paused':
      return 'cooldown';
    case 'insufficient_balance':
    case 'wallet_frozen':
    case 'unknown':
      return 'risk';
    default: {
      const _exhaustive: never = reason;
      return _exhaustive;
    }
  }
}

/**
 * Thrown from inside a withdraw transaction so the outer create path can emit
 * `withdraw_blocked` AFTER the abort — never inside `withTransaction`.
 */
export class WithdrawBlockedError extends HttpException {
  readonly blockCause: WithdrawBlockCause;
  readonly amount: number | undefined;

  constructor(
    blockCause: WithdrawBlockCause,
    amount: number | undefined,
    message: string,
    statusCode = 400,
  ) {
    super({ message }, statusCode);
    this.blockCause = blockCause;
    this.amount = amount;
  }
}

/** Shared PostHog distinct id for unattributable / system-owned events. */
export const ANALYTICS_SYSTEM_DISTINCT_ID = 'system';
