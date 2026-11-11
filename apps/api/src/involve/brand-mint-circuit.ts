import mongoose from 'mongoose';
import { UnprocessableEntityException } from '@nestjs/common';

/**
 * #2162 — stop walking members into a brand that is already failing every mint.
 *
 * Ten consecutive failures is past a blip (SHEIN sat at 0/31). One success
 * closes the circuit. The circuit hides the row as `mint_failures`. Once the
 * cooldown has passed the circuit is no longer open, and the catalogue
 * auto-return may bring the row back (#4108). It does so only when
 * `CATALOGUE_AUTO_RETURN_ENABLED=1`, the partner still lists the row, its link
 * opens the shop and it passes the go-live checks. It runs daily at 05:00
 * Asia/Bangkok when `CATALOGUE_DAILY_RUN_ENABLED=1`, otherwise after the monthly
 * sync or an admin Sync now. A half-open trial may already have run on the
 * hidden row before that, because the mint lookup loads it once the cooldown has
 * passed. A mint never un-hides a row.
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

/**
 * #4537: whether a stored row's taps fail right now, read from its raw
 * fields: the circuit is open (failed in a row at the threshold, the last
 * failure within the cooldown). Once the cooldown has passed a trial tap may
 * run, so the row serves again. The brand page's program order and the
 * customer list both read it, so they agree on who serves.
 */
export function brandMintCircuitIsOpen(
  row: {
    consecutive_mint_failures?: unknown;
    mint_circuit_last_failure_at?: unknown;
  },
  now: Date,
): boolean {
  const failures = Number(row.consecutive_mint_failures);
  if (!Number.isFinite(failures)) return false;
  const last = row.mint_circuit_last_failure_at;
  return (
    brandMintCircuitState(
      {
        consecutive_mint_failures: failures,
        mint_circuit_last_failure_at:
          last instanceof Date || typeof last === 'string' ? last : null,
      },
      now,
    ) === 'open'
  );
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

/**
 * Wave A / PostHog inbox — once the circuit opens, leave `ACTIVE_OFFER_FILTER`
 * too. Refusal alone still left the card in browse and invited retries; hiding
 * via `partner_availability: unavailable` stops the member from finding it.
 */
export function brandMintCircuitShouldHideCatalog(
  consecutiveFailuresAfterInc: number,
): boolean {
  return consecutiveFailuresAfterInc >= BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD;
}

/**
 * Mint lookup loads a live row, or a row the circuit hid itself
 * (`partner_hidden_reason: 'mint_failures'`) once it has reached the threshold,
 * so a half-open trial can run. A row hidden for any other reason is never
 * loaded. No mint path writes `partner_availability`. Browse stays on
 * `ACTIVE_OFFER_FILTER` and will not surface these rows while open.
 */
export function mintOfferLookupAvailabilityFilter(): {
  $or: Array<Record<string, unknown>>;
} {
  return {
    $or: [
      { partner_availability: mongoose.trusted({ $ne: 'unavailable' }) },
      {
        partner_hidden_reason: 'mint_failures',
        consecutive_mint_failures: mongoose.trusted({
          $gte: BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
        }),
      },
    ],
  };
}
