import { ForbiddenException } from '@nestjs/common';

/**
 * #5124: decision A on #3504, "a frozen wallet is never paid".
 *
 * The admin money paths that credit a member (Create Reward, "Add extra
 * cashback" and "Give points now") refuse a frozen wallet. "Give points now"
 * and Create Reward (#3504 S0) also refuse a closed account. Each refusal
 * writes nothing.
 *
 * Every caller reads these flags from the member row it locks inside its own
 * write transaction (`$inc: { withdraw_lock_seq: 1 }`, the per-member
 * serialization point that withdrawals and wallet adjustments already use).
 * Freezing, scheduling a deletion and anonymizing all write that same row, so
 * a change that lands between an earlier read and the credit either conflicts
 * and retries the credit, or commits after it.
 *
 * Debits are not refused: a take-back must still work on a frozen wallet.
 * Quest rank prizes are not refused either, until the founder answers batch
 * question 5.
 *
 * Both codes are on the client allowlist (`feature-error-codes.ts`), and the
 * admin shows the message as written.
 */
const MEMBER_WALLET_FROZEN = 'MEMBER_WALLET_FROZEN';
const MEMBER_ACCOUNT_CLOSED = 'MEMBER_ACCOUNT_CLOSED';

/** The member-row fields these checks read; project at least these. */
export const MEMBER_CREDIT_STATE_PROJECTION = {
  _id: 1,
  wallet_frozen: 1,
  anonymized_at: 1,
  deletion_scheduled_for: 1,
} as const;

type MemberCreditState = {
  wallet_frozen?: unknown;
  anonymized_at?: unknown;
  deletion_scheduled_for?: unknown;
};

/** Frozen exactly as withdrawals read it (`wallet_frozen: { $ne: true }`). */
export function isWalletFrozen(member: MemberCreditState): boolean {
  return member.wallet_frozen === true;
}

/** Closed: anonymized, or a deletion is scheduled. */
export function isAccountClosed(member: MemberCreditState): boolean {
  return member.anonymized_at != null || member.deletion_scheduled_for != null;
}

/** Create Reward and "Add extra cashback": a wallet credit. */
export function frozenWalletCreditRefusal(): ForbiddenException {
  return new ForbiddenException({
    code: MEMBER_WALLET_FROZEN,
    message:
      "This member's wallet is frozen. Unfreeze it before giving a reward. Nothing was credited.",
  });
}

/** "Give points now". */
export function frozenWalletPointsRefusal(): ForbiddenException {
  return new ForbiddenException({
    code: MEMBER_WALLET_FROZEN,
    message:
      "This member's wallet is frozen. Unfreeze it before giving points. No points were given.",
  });
}

/** "Give points now" to an anonymized account, or one scheduled for deletion. */
export function closedAccountPointsRefusal(): ForbiddenException {
  return new ForbiddenException({
    code: MEMBER_ACCOUNT_CLOSED,
    message:
      "This member's account is closed or is being deleted. No points were given.",
  });
}

/**
 * Create Reward (#3504 S0): a reward credit to an anonymized account, or one
 * scheduled for deletion. The same code as "Give points now"; the words name
 * a credit, as `frozenWalletCreditRefusal` does.
 */
export function closedAccountCreditRefusal(): ForbiddenException {
  return new ForbiddenException({
    code: MEMBER_ACCOUNT_CLOSED,
    message:
      "This member's account is closed or is being deleted. Nothing was credited.",
  });
}
