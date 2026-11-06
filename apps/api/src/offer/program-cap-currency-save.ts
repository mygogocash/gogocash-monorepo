import { BadRequestException, Logger } from '@nestjs/common';

import {
  adminV2MaxCapCurrency,
  type AdminV2MaxCapCurrency,
} from '@gogocash/contracts';
import type { CapCurrencyGuardMode } from 'src/affiliate/cap-currency-guard';

/**
 * #5438 slice 2: an admin save of a program's caps (the program save
 * `PATCH /admin/update-offer/:id` and the brand integration PATCH) on a
 * program that recorded the currency its caps were typed in
 * (`cap_currency`, written by the partner sync guard, cap-currency-guard.ts).
 *
 * Every admin page shows a cap in the program's current currency, so a cap
 * typed there is in that currency. The caps cannot be part one currency,
 * part the other, so (review round 2, N1 and N2):
 * - a save that leaves no cap above 0 clears the record, whatever it holds;
 * - while PROGRAM_CAP_CURRENCY_GUARD_ENABLED is `1`, a save that sets a cap
 *   above 0 to a new value on a program whose caps keep another currency is
 *   refused (400, nothing written): clear both caps and save, then type them
 *   again in the currency the page shows;
 * - off and `dry-run` refuse nothing: the save goes through, is logged, and
 *   clears the record, so off is today's save plus that one field;
 * - any other save leaves the record as it is.
 * A program with nothing recorded saves exactly as before.
 */

export type StoredCaps = {
  _id?: unknown;
  currency?: unknown;
  cap_currency?: unknown;
  max_cap?: unknown;
  upsize_max_cap?: unknown;
};

export type SentCaps = { max_cap?: unknown; upsize_max_cap?: unknown };

export type CapCurrencySaveDecision =
  { refuse: string } | { refuse: null; patch: { cap_currency?: null } };

function positive(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function recordedCapCurrency(value: unknown): AdminV2MaxCapCurrency | null {
  return value === 'THB' || value === 'USD' ? value : null;
}

function capCurrencyRefusalMessage(
  programCurrency: AdminV2MaxCapCurrency,
  capCurrency: AdminV2MaxCapCurrency,
): string {
  return `This program is now in ${programCurrency}, but its caps were typed in ${capCurrency}. Clear both caps and save, then type them again in ${programCurrency}.`;
}

const logger = new Logger('ProgramCapCurrencySave');

export function capCurrencySaveDecision(
  stored: StoredCaps | null | undefined,
  sent: SentCaps,
  mode: CapCurrencyGuardMode,
): CapCurrencySaveDecision {
  const none = { refuse: null, patch: {} };
  if (!stored) return none;
  if (sent.max_cap === undefined && sent.upsize_max_cap === undefined) {
    return none;
  }
  const capCurrency = recordedCapCurrency(stored.cap_currency);
  if (!capCurrency) return none;
  const maxAfter = sent.max_cap !== undefined ? sent.max_cap : stored.max_cap;
  const upsizeAfter =
    sent.upsize_max_cap !== undefined
      ? sent.upsize_max_cap
      : stored.upsize_max_cap;
  if (!positive(maxAfter) && !positive(upsizeAfter)) {
    return { refuse: null, patch: { cap_currency: null } };
  }
  const programCurrency = adminV2MaxCapCurrency(stored.currency);
  if (capCurrency === programCurrency) return none;
  const changes = (value: unknown, before: unknown) =>
    value !== undefined && positive(value) && value !== before;
  if (
    !changes(sent.max_cap, stored.max_cap) &&
    !changes(sent.upsize_max_cap, stored.upsize_max_cap)
  ) {
    return none;
  }
  if (mode === 'on') {
    return { refuse: capCurrencyRefusalMessage(programCurrency, capCurrency) };
  }
  logger.warn(
    `cap_currency_save_would_refuse mode=${mode} offer=${String(stored._id ?? '')} cap_currency=${capCurrency} program_currency=${programCurrency}`,
  );
  return { refuse: null, patch: { cap_currency: null } };
}

/** The decision as a write patch, or the 400 it refuses with. */
export function capCurrencySavePatch(
  stored: StoredCaps | null | undefined,
  sent: SentCaps,
  mode: CapCurrencyGuardMode,
): { cap_currency?: null } {
  const decision = capCurrencySaveDecision(stored, sent, mode);
  if ('patch' in decision) return decision.patch;
  throw new BadRequestException(decision.refuse);
}
