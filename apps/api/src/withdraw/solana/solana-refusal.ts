import type { SolanaWithdrawErrorCode } from '@gogocash/contracts';
import { HttpException } from '@nestjs/common';

import type { SolanaUnavailableReason } from './solana-rail-gate';

/**
 * #2988 — the rail's coded refusal (contract v0 §7): `{statusCode, code,
 * message, ...extra}`. `SanitisedExceptionFilter` passes the code and only
 * the extras its §7.2 row lists (`solana-withdraw-error-extras.ts`), each
 * validated, so an extra here can never carry a wallet or free text out.
 */
export function solanaRefusal(
  status: number,
  code: SolanaWithdrawErrorCode,
  message: string,
  extra: Readonly<Record<string, unknown>> = {},
): HttpException {
  return new HttpException(
    { statusCode: status, code, message, ...extra },
    status,
  );
}

/** §7.1 step 1/2 and submit step 8: identical for every cause in a class. */
export function solanaRailUnavailable(
  reason: SolanaUnavailableReason,
): HttpException {
  return solanaRefusal(
    503,
    'SOLANA_RAIL_UNAVAILABLE',
    reason === 'disabled'
      ? 'USDC withdrawals are not available for this account.'
      : 'USDC withdrawals are temporarily unavailable. Try again later.',
    { unavailable_reason: reason },
  );
}
