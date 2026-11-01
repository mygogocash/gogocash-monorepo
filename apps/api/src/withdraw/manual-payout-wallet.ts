import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

/**
 * #4661: how long a manual MiniPay payout to a wallet other than the
 * account's MiniPay sign-in wallet waits, from the request, before an admin
 * may mark it paid. A founder call (31 Oct): 72 hours.
 */
export const PAYOUT_WALLET_COOLDOWN_MS = 72 * 60 * 60 * 1000;

/**
 * #4661: a MiniPay sign-up named another wallet while
 * ADD_SIGN_IN_STEP_UP_ENABLED is off, or the legacy POST /withdraw named a
 * wallet that is not the account's MiniPay sign-in wallet.
 */
export function payoutWalletNotSignInWallet(): ForbiddenException {
  return new ForbiddenException({
    code: 'PAYOUT_WALLET_NOT_SIGN_IN_WALLET',
    message:
      'This withdrawal can only be paid to the MiniPay wallet you sign in with.',
  });
}

/**
 * #4661: the one refusal for a payout to another wallet without a usable
 * `payout_wallet` proof: missing, wrong, expired, spent, another member's or
 * another purpose's all read the same.
 */
export function payoutWalletProofRequired(): BadRequestException {
  return new BadRequestException({
    code: 'PAYOUT_WALLET_PROOF_REQUIRED',
    message:
      'To withdraw to a different wallet, first confirm it is you, then try again.',
  });
}

/**
 * #4661: refuses to mark a manual payout paid before
 * `payout_wallet_cooldown_ends_at`. A row without the field passes (the
 * sign-in wallet, any other withdrawal, a row from before #4661). A value
 * that is not a valid date is refused.
 */
export function assertPayoutWalletCooldownOver(
  row: { payout_wallet_cooldown_ends_at?: unknown },
  now: Date,
): void {
  const endsAt = row.payout_wallet_cooldown_ends_at;
  if (endsAt === undefined || endsAt === null) return;
  const endsAtMs = endsAt instanceof Date ? endsAt.getTime() : Number.NaN;
  if (Number.isFinite(endsAtMs) && now.getTime() >= endsAtMs) return;
  throw new ConflictException({
    code: 'PAYOUT_WALLET_COOLDOWN',
    message: Number.isFinite(endsAtMs)
      ? `This payout goes to a wallet that is not the member's sign-in wallet, so it waits out a cool-down. It can be marked paid from ${new Date(endsAtMs).toISOString()} (UTC). Nothing was changed.`
      : "This payout goes to a wallet that is not the member's sign-in wallet, and its cool-down end cannot be read. Nothing was changed.",
  });
}
