import { bangkokDayKey } from 'src/utils/bangkok-day';

import type { DraftBudget } from './support-ai-draft.engine';
import type { SupportAiStorePort } from './support-ai-store.port';

/** The monthly cap Fronk approved (12 Nov 2026 plan), in USD. */
const DEFAULT_MONTHLY_CAP_USD = 50;
const MICROS_PER_USD = 1_000_000;

/**
 * The cap in micro-dollars, from `SUPPORT_AI_MONTHLY_CAP_USD` (a whole
 * number of dollars, 1 to 1000). Anything else falls back to the approved
 * 50, so a typo can never lift the cap.
 */
export function monthlyCapMicros(
  env: NodeJS.Dict<string> = process.env,
): number {
  const raw = env.SUPPORT_AI_MONTHLY_CAP_USD?.trim();
  const usd = raw && /^\d{1,4}$/.test(raw) ? Number(raw) : NaN;
  const capUsd =
    Number.isInteger(usd) && usd >= 1 && usd <= 1000
      ? usd
      : DEFAULT_MONTHLY_CAP_USD;
  return capUsd * MICROS_PER_USD;
}

/** A model call's cost in whole micro-dollars, rounded up (never under-counts). */
export function costMicros(costUsd: number): number {
  if (!Number.isFinite(costUsd) || costUsd <= 0) return 0;
  return Math.ceil(costUsd * MICROS_PER_USD);
}

/**
 * The monthly spend cap, per Bangkok month. Calls already running when the
 * cap is reached still finish and are counted, so a month can pass the cap
 * by the cost of the calls in flight (cents), never more.
 */
export function storeBudget(
  store: SupportAiStorePort,
  now: () => Date = () => new Date(),
  capMicros: number = monthlyCapMicros(),
): DraftBudget {
  const month = () => bangkokDayKey(now()).slice(0, 7);
  return {
    canSpend: async () => (await store.monthSpendMicros(month())) < capMicros,
    record: async (costUsd) => {
      const micros = costMicros(costUsd);
      if (micros > 0) await store.addSpendMicros(month(), micros);
    },
  };
}
