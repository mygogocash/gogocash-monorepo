import { questTypeMatch } from '../point/quest-type';

import mongoose, { QueryFilter } from 'mongoose';
import type { Quest } from '../point/schemas/quest.schema';
import { createHash } from 'node:crypto';
import { canonicalConversionIdentity } from '../quest-task-engine/conversion-provider-identity';

const IDENTITY_PART = /^[^:\s]+$/;

function identityPart(value: unknown, label: string): string {
  const normalized = String(value ?? '').trim();
  if (!IDENTITY_PART.test(normalized)) {
    throw new Error(`Invalid ${label} identity component`);
  }
  return normalized;
}

export function isLegacyRewardModel(value: unknown): boolean {
  return value === undefined || value === null || value === 'legacy_v1';
}

export function legacyQuestRewardFilter(): QueryFilter<Quest> {
  return {
    // Pinned to GGQ, and to legacy economics. Its remaining caller is the
    // special-point round, which pays a bonus defined by the monthly
    // campaign's own rules out of a CLOSED quest. A sponsor quest has no such
    // round, so one reaching payout-ready state must not be swept up here.
    //
    // The RANK prize moved to `questRankPayoutFilter` below. Widening this one
    // would have changed the special-point round as a side effect of a decision
    // that was only ever about prizes.
    ...questTypeMatch('ggq'),
    $or: [
      { reward_model: mongoose.trusted({ $exists: false }) },
      { reward_model: 'legacy_v1' },
    ],
  } as QueryFilter<Quest>;
}

/**
 * Which quests may have their RANK prize paid.
 *
 * Empty on purpose: eligibility for a prize is about the STATE of a quest, not
 * its kind or its scoring. The caller already requires closed, reconciled at
 * the current version, an un-run payout, a matching config checksum and a due
 * distribution schedule — and then pays from a frozen, human-attested winner
 * list keyed by that quest id, with idempotency keys that carry the quest id
 * and rank. Every one of those is per quest already.
 *
 * So a sponsor quest pays by exactly the same rules as the monthly campaign,
 * counted on its own board. Founder call 2026-09-02: same logic, worked out
 * separately per quest — the same shape as one quest page serving every quest
 * while each supplies its own tasks.
 *
 * A function rather than a bare constant so the intent is greppable and the
 * next person adding a condition has an obvious home for it.
 */
export function questRankPayoutFilter(): QueryFilter<Quest> {
  return {} as QueryFilter<Quest>;
}

export function legacyPurchasePointKey(
  conversionOrSource: Record<string, unknown> | unknown,
  conversionId?: unknown,
  providerAccount?: unknown,
): string {
  const conversion =
    conversionOrSource && typeof conversionOrSource === 'object'
      ? (conversionOrSource as Record<string, unknown>)
      : {
          source: conversionOrSource,
          conversion_id: conversionId,
          provider_account: providerAccount ?? 'default',
        };
  return `legacy:purchase:conversion:${canonicalConversionIdentity(conversion)}`;
}

export function legacySpecialPointKey(
  questId: unknown,
  userId: unknown,
): string {
  return `legacy:quest:${identityPart(questId, 'quest')}:special-next-round:user:${identityPart(userId, 'user')}`;
}

export function legacySocialPayoutKey(
  questId: unknown,
  userId: unknown,
  type: unknown,
  action: unknown,
): string {
  return `legacy:quest:${identityPart(questId, 'quest')}:social:${identityPart(type, 'social type')}:${identityPart(action, 'social action')}:user:${identityPart(userId, 'user')}`;
}

export function legacyRankPayoutKey(
  questId: unknown,
  userId: unknown,
  rank: number,
): string {
  if (!Number.isSafeInteger(rank) || rank < 1) {
    throw new Error('Invalid quest rank');
  }
  return `legacy:quest:${identityPart(questId, 'quest')}:rank:${rank}:user:${identityPart(userId, 'user')}`;
}

export function legacySyntheticConversionId(payoutKey: string): number {
  const normalized = payoutKey.trim();
  if (!normalized) throw new Error('Invalid payout identity');
  // Network conversion ids are positive. A stable negative 48-bit hash keeps
  // synthetic quest rows deterministic across crashes while remaining a safe
  // JavaScript integer and avoiding Date.now() collisions between workers.
  const value = Number.parseInt(
    createHash('sha256').update(normalized).digest('hex').slice(0, 12),
    16,
  );
  return -(value || 1);
}
