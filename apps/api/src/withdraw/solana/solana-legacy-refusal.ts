import { ConflictException } from '@nestjs/common';

/**
 * #2988 — contract v0 §7.9. A Solana USDC row (`method: 'solana_usdc'`,
 * `withdraw_mode: 'solana_claim'`) settles only through a finalized onchain
 * receipt (§8.3); only `withdraw/solana/` may write its status. Either field
 * alone marks the row, so a row with one of them altered is still refused.
 */
function isSolanaWithdrawRow(row: unknown): boolean {
  if (!row || typeof row !== 'object') return false;
  const { method, withdraw_mode } = row as {
    method?: unknown;
    withdraw_mode?: unknown;
  };
  return method === 'solana_usdc' || withdraw_mode === 'solana_claim';
}

/**
 * The explicit refusal every legacy status-writing path runs before any
 * write: `409`, with no code, because the admin console has no recovery for
 * it beyond reading the message.
 */
export function assertNotSolanaWithdrawRow(row: unknown): void {
  if (isSolanaWithdrawRow(row)) {
    throw new ConflictException({
      statusCode: 409,
      message:
        'Solana USDC withdrawals settle only from their onchain receipt. Use the Solana rail admin actions instead.',
    });
  }
}
