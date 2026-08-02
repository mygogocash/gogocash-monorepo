import { QuestPriceBookEntry } from './quest-economics-snapshot';

/**
 * An append-only award grant (issue #1300).
 *
 * Merchant bonus stops being a recompute from live `quest.tasks` and becomes a
 * sum over these rows. That is what makes "already-awarded points are never
 * retroactively revoked" a property of the data model rather than a promise:
 * removing a task stops *future* grants, it cannot unwrite an existing row.
 *
 * `economics_epoch` is part of the identity, not just metadata. A retried
 * uplift batch must collide instead of allocating a fresh `grant_seq` — without
 * the epoch in the key, a replay after partial failure pays the delta twice.
 */
export type QuestTaskAwardGrant = {
  merchant_id: number;
  grant_seq: number;
  points: number;
  economics_epoch: number;
};

export type GrantApplyMode = 'future_only' | 'uplift_existing';

export type DeriveGrantWritesInput = {
  economics_epoch: number;
  price_book: readonly QuestPriceBookEntry[];
  /** Merchants the user currently has `score_active` states for. */
  active_merchant_ids: readonly number[];
  /**
   * Earliest `score_conversion_at` per merchant for this user. Required to
   * grant a merchant carrying `priced_since`; absent means we cannot prove the
   * purchase post-dates the brand's addition, so no grant is minted.
   */
  merchant_qualified_at?: ReadonlyMap<number, Date>;
  existing_grants: readonly QuestTaskAwardGrant[];
  apply_to: GrantApplyMode;
};

export function deriveGrantWrites(
  input: DeriveGrantWritesInput,
): QuestTaskAwardGrant[] {
  const entryByMerchant = new Map(
    input.price_book.map((entry) => [entry.merchant_id, entry]),
  );
  const writes: QuestTaskAwardGrant[] = [];

  for (const merchantId of [...new Set(input.active_merchant_ids)].sort(
    (a, b) => a - b,
  )) {
    const entry = entryByMerchant.get(merchantId);
    if (entry === undefined || !(entry.points > 0)) continue;
    const price = entry.points;

    // D2: a merchant added mid-campaign only pays for activity that post-dates
    // its addition. Fail closed — an unknown qualifying time is not a grant.
    if (entry.priced_since) {
      const qualifiedAt = input.merchant_qualified_at?.get(merchantId);
      if (!qualifiedAt || qualifiedAt < entry.priced_since) continue;
    }

    const existing = input.existing_grants.filter(
      (grant) => grant.merchant_id === merchantId,
    );
    if (existing.length === 0) {
      writes.push({
        merchant_id: merchantId,
        grant_seq: 1,
        points: price,
        economics_epoch: input.economics_epoch,
      });
      continue;
    }

    if (input.apply_to !== 'uplift_existing') continue;
    // D6: a grant already recorded at this epoch means this batch is a replay.
    // Allocating a fresh grant_seq here would pay the delta a second time.
    if (
      existing.some((grant) => grant.economics_epoch === input.economics_epoch)
    ) {
      continue;
    }

    const granted = existing.reduce((sum, grant) => sum + grant.points, 0);
    const delta = price - granted;
    // Reprice-down is always future-only: the data model has no claw-back path,
    // so a lower price simply stops applying to users already granted.
    if (delta <= 0) continue;

    writes.push({
      merchant_id: merchantId,
      grant_seq: Math.max(...existing.map((grant) => grant.grant_seq)) + 1,
      points: delta,
      economics_epoch: input.economics_epoch,
    });
  }

  return writes;
}

/**
 * Grants are filtered by live qualification, never deleted — so a fraud
 * reversal that clears a user's `score_active` states still removes the bonus,
 * while an admin removing a task leaves earned points intact.
 */
export function grantedMerchantBonus(
  grants: readonly QuestTaskAwardGrant[],
  activeMerchantIds: readonly number[],
): number {
  const active = new Set(activeMerchantIds);
  return grants.reduce(
    (sum, grant) => (active.has(grant.merchant_id) ? sum + grant.points : sum),
    0,
  );
}
