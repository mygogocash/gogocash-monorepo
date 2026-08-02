import { createHash } from 'node:crypto';

/**
 * An immutable, epoch-addressed snapshot of quest task economics.
 *
 * The scorer reads this instead of live `quest.tasks` so that a rebuild is a
 * deterministic function of stored data rather than of whatever config happens
 * to be current. See issue #1300.
 *
 * `bonus_source` is materialized here on purpose. `merchantBonuses`
 * (quest-provisional-score.service.ts:881-936) decides configured-vs-fallback
 * *after* filtering to a single user's merchants, so the same quest can resolve
 * to different sources for different users. Deciding once, at quest level,
 * removes that per-user nondeterminism.
 */
export type QuestPriceBookEntry = {
  merchant_id: number;
  points: number;
  /**
   * When this merchant first entered the price book. Set only for merchants
   * added after epoch 1, so a brand introduced mid-campaign cannot pay out for
   * purchases made before it was announced.
   */
  priced_since?: Date;
};

export type QuestEconomicsSnapshot = {
  bonus_source: 'quest_tasks' | 'offer_fallback';
  price_book: QuestPriceBookEntry[];
};

/**
 * Resolves the economics epoch of a quest's `provisional_scoring` block.
 *
 * Absent means epoch 1: every quest that predates issue #1300 has exactly one
 * set of economics, so the field is additive and existing documents stay valid.
 * Anything present but malformed returns `null` — the caller quarantines rather
 * than guessing, because silently defaulting a corrupt epoch to 1 would score
 * users against the wrong price book.
 */
export function resolveEconomicsEpoch(value: unknown): number | null {
  if (value === undefined || value === null) return 1;
  if (typeof value !== 'number') return null;
  if (!Number.isSafeInteger(value) || value < 1) return null;
  return value;
}

/** Mirrors the task predicate in `merchantBonuses`, minus its per-user merchant filter. */
function isPricedBrandTask(task: Record<string, unknown>): boolean {
  return (
    task.enabled !== false &&
    (task.task_type === undefined || task.task_type === 'brand_purchase') &&
    Number(task.points ?? task.extra_point) > 1
  );
}

/** Highest price wins per merchant, matching `merchantBonuses`'s `Math.max` fold. */
function foldMaxPerMerchant(
  entries: readonly QuestPriceBookEntry[],
): QuestPriceBookEntry[] {
  const byMerchant = new Map<number, number>();
  for (const entry of entries) {
    if (
      Number.isFinite(entry.merchant_id) &&
      Number.isFinite(entry.points) &&
      entry.points > 0
    ) {
      byMerchant.set(
        entry.merchant_id,
        Math.max(byMerchant.get(entry.merchant_id) ?? 0, entry.points),
      );
    }
  }
  return [...byMerchant.entries()]
    .map(([merchant_id, points]) => ({ merchant_id, points }))
    .sort((a, b) => a.merchant_id - b.merchant_id);
}

export function questEconomicsPriceBook(
  tasks: readonly Record<string, unknown>[],
  offerFallback: readonly QuestPriceBookEntry[],
): QuestEconomicsSnapshot {
  const configured = foldMaxPerMerchant(
    tasks.filter(isPricedBrandTask).map((task) => ({
      merchant_id: Number(task.merchant_id),
      points: Number(task.points ?? task.extra_point),
    })),
  );
  if (configured.length > 0) {
    return { bonus_source: 'quest_tasks', price_book: configured };
  }
  return {
    bonus_source: 'offer_fallback',
    price_book: foldMaxPerMerchant(offerFallback),
  };
}

export function questEconomicsHash(snapshot: QuestEconomicsSnapshot): string {
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}
