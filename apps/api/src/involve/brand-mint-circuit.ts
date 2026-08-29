import { UnprocessableEntityException } from '@nestjs/common';

/**
 * #2162 — stop walking members into a brand that is already failing every mint.
 *
 * Ten consecutive failures is past a blip (SHEIN sat at 0/31). One success
 * closes the circuit. After the cooldown the circuit is half-open so a later
 * mint can recover without an operator.
 */
export const BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD = 10;
export const BRAND_MINT_CIRCUIT_COOLDOWN_MS = 6 * 60 * 60 * 1000;

export type BrandMintCircuitState = 'closed' | 'open' | 'half_open';

export type BrandMintCircuitSnapshot = {
  consecutive_mint_failures?: number | null;
  mint_circuit_last_failure_at?: Date | string | null;
};

export function brandMintCircuitState(
  snapshot: BrandMintCircuitSnapshot | null | undefined,
  now: Date,
): BrandMintCircuitState {
  const failures = snapshot?.consecutive_mint_failures ?? 0;
  if (failures < BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD) return 'closed';
  const last = snapshot?.mint_circuit_last_failure_at;
  const lastMs =
    last instanceof Date
      ? last.getTime()
      : typeof last === 'string'
        ? Date.parse(last)
        : Number.NaN;
  if (
    Number.isFinite(lastMs) &&
    now.getTime() - lastMs >= BRAND_MINT_CIRCUIT_COOLDOWN_MS
  ) {
    return 'half_open';
  }
  return 'open';
}

export function assertBrandMintCircuitAllowsAttempt(
  snapshot: BrandMintCircuitSnapshot | null | undefined,
  now: Date = new Date(),
): void {
  if (brandMintCircuitState(snapshot, now) !== 'open') return;
  throw new UnprocessableEntityException({
    message:
      'This cashback program is not available right now. Please try another shop.',
    code: 'PROVIDER_PROGRAM_UNAVAILABLE',
  });
}

export function brandMintSuccessCircuitSet(now: Date): {
  consecutive_mint_failures: number;
  mint_circuit_last_failure_at: Date | null;
  mint_circuit_updated_at: Date;
} {
  return {
    consecutive_mint_failures: 0,
    mint_circuit_last_failure_at: null,
    mint_circuit_updated_at: now,
  };
}

export function brandMintFailureCircuitInc(now: Date): {
  mint_circuit_last_failure_at: Date;
  mint_circuit_updated_at: Date;
} {
  return {
    mint_circuit_last_failure_at: now,
    mint_circuit_updated_at: now,
  };
}
