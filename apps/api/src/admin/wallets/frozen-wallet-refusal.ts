import { ForbiddenException } from '@nestjs/common';

/**
 * #5124: decision A on #3504, "a frozen wallet is never paid".
 *
 * The admin money paths that credit a member (Create Reward, "Add extra
 * cashback" and "Give points now") refuse a frozen wallet. All three also
 * refuse a closed account ("Give points now" #5124, Create Reward #3504 S0,
 * "Add extra cashback" #5376) and a disabled account ("Give points now"
 * #5325, "Add extra cashback" and Create Reward #5376). Each refusal writes
 * nothing.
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
 * #5325 (founder, 2 Nov 2026, second batch item 1): "Give points now" also
 * refuses a disabled account. A disabled member cannot sign in, so the points
 * would be stranded. "Give points now" checks in the order missing, closed,
 * disabled, frozen: anonymizing also sets `disabled`, so an anonymized
 * account is still refused as closed.
 *
 * #5376 (founder, 3 Nov 2026): every admin credit refuses all three, in the
 * same order: "Add extra cashback", and Create Reward's single give, its
 * list rows and its later payouts (a list row answers `not_given` with
 * `account_disabled`). Quest rank prizes are outside that decision.
 *
 * Every code is on the client allowlist (`feature-error-codes.ts`), and the
 * admin shows the message as written.
 */
export const MEMBER_WALLET_FROZEN = 'MEMBER_WALLET_FROZEN';
export const MEMBER_ACCOUNT_CLOSED = 'MEMBER_ACCOUNT_CLOSED';
export const MEMBER_ACCOUNT_DISABLED = 'MEMBER_ACCOUNT_DISABLED';

/** The member-row fields these checks read; project at least these. */
export const MEMBER_CREDIT_STATE_PROJECTION = {
  _id: 1,
  wallet_frozen: 1,
  anonymized_at: 1,
  deletion_scheduled_for: 1,
  disabled: 1,
} as const;

type MemberCreditState = {
  wallet_frozen?: unknown;
  anonymized_at?: unknown;
  deletion_scheduled_for?: unknown;
  disabled?: unknown;
};

/** Frozen exactly as withdrawals read it (`wallet_frozen: { $ne: true }`). */
export function isWalletFrozen(member: MemberCreditState): boolean {
  return member.wallet_frozen === true;
}

/** Closed: anonymized, or a deletion is scheduled. */
export function isAccountClosed(member: MemberCreditState): boolean {
  return member.anonymized_at != null || member.deletion_scheduled_for != null;
}

/**
 * Disabled exactly as the admin member lookup reads it (`status: 'disabled'`
 * when `disabled === true`), so the page and the grant agree on who it is.
 */
export function isAccountDisabled(member: MemberCreditState): boolean {
  return member.disabled === true;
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
 * Create Reward (#3504 S0) and "Add extra cashback" (#5376): a credit to an
 * anonymized account, or one scheduled for deletion. The same code as "Give
 * points now"; the words name a credit, as `frozenWalletCreditRefusal` does.
 */
export function closedAccountCreditRefusal(): ForbiddenException {
  return new ForbiddenException({
    code: MEMBER_ACCOUNT_CLOSED,
    message:
      "This member's account is closed or is being deleted. Nothing was credited.",
  });
}

/**
 * #5376 (founder, 3 Nov 2026): Create Reward and "Add extra cashback" to a
 * disabled account. The same code as "Give points now"; the words name a
 * credit, as `closedAccountCreditRefusal` does.
 */
export function disabledAccountCreditRefusal(): ForbiddenException {
  return new ForbiddenException({
    code: MEMBER_ACCOUNT_DISABLED,
    message:
      "This member's account is disabled, so they cannot sign in. Nothing was credited.",
  });
}

/** "Give points now" to a disabled account (#5325). */
export function disabledAccountPointsRefusal(): ForbiddenException {
  return new ForbiddenException({
    code: MEMBER_ACCOUNT_DISABLED,
    message:
      "This member's account is disabled, so they cannot sign in. No points were given.",
  });
}
