import { BadRequestException } from '@nestjs/common';
import {
  ADMIN_V2_REWARD_CAP_MINOR,
  ADMIN_V2_REWARD_CAP_TEXT,
} from '@gogocash/contracts';

/**
 * #3504 S0, founder decision A (1 Nov 2026): one reward pays at most
 * 10,000.00 THB or 300.00 USD (`ADMIN_V2_REWARD_CAP_MINOR`), compared in whole
 * satang or cents. Create Reward's old conversion path accepts up to 6
 * decimals, so any fraction of a minor unit counts as one more: 10,000.001
 * THB is over. Built from the amount's decimal digits with integer
 * arithmetic only, never a float product. Quest rank prizes never reach it.
 */
const REWARD_OVER_CAP = 'REWARD_OVER_CAP';
const PLAIN_DECIMAL = /^(\d+)(?:\.(\d+))?$/;

/** Whole minor units, a fraction of one counted up; null when not a plain positive decimal. */
function minorUnitsRoundedUp(amount: number): number | null {
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const match = PLAIN_DECIMAL.exec(String(amount));
  if (!match) return null;
  const fraction = match[2] ?? '';
  const cents = Number(fraction.slice(0, 2).padEnd(2, '0'));
  const rest = /[1-9]/.test(fraction.slice(2)) ? 1 : 0;
  return Number(match[1]) * 100 + cents + rest;
}

/** 400 `REWARD_OVER_CAP` above the cap, or for an amount it cannot read. */
export function assertRewardWithinCap(
  amount: number,
  currency: 'THB' | 'USD',
): void {
  const minor = minorUnitsRoundedUp(amount);
  if (minor !== null && minor <= ADMIN_V2_REWARD_CAP_MINOR[currency]) return;
  throw new BadRequestException({
    code: REWARD_OVER_CAP,
    message: `A reward can be at most ${ADMIN_V2_REWARD_CAP_TEXT[currency]} ${currency}. Nothing was credited.`,
  });
}
