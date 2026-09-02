import {
  isLegacyRewardModel,
  legacyPurchasePointKey,
  legacyQuestRewardFilter,
  questRankPayoutFilter,
  legacyRankPayoutKey,
  legacySyntheticConversionId,
  legacySocialPayoutKey,
  legacySpecialPointKey,
} from './legacy-reward-identity';

describe('legacy reward identities', () => {
  it('reads a missing reward_model as legacy but never admits task_v2 or unknown models', () => {
    expect(isLegacyRewardModel(undefined)).toBe(true);
    expect(isLegacyRewardModel('legacy_v1')).toBe(true);
    expect(isLegacyRewardModel('task_v2')).toBe(false);
    expect(isLegacyRewardModel('future_v3')).toBe(false);

    // Pinned to GGQ. Both callers pay real money out of a CLOSED quest —
    // the special-point round and the rank payout — using machinery built for
    // the monthly campaign. Sponsor payouts are not designed yet, so a sponsor
    // quest that reached payout-ready state must not fall into this path by
    // accident. Unpinning is a deliberate act when sponsor payouts are built.
    expect(legacyQuestRewardFilter()).toEqual({
      quest_type: { $in: ['ggq', null] },
      $or: [
        { reward_model: { $exists: false } },
        { reward_model: 'legacy_v1' },
      ],
    });
  });

  /**
   * The RANK prize is the one thing every quest has in the same shape: a table
   * of positions and amounts, paid once the quest closes.
   *
   * It gets its own eligibility filter because the payer already works on ONE
   * named quest — it reads a frozen, human-attested winner list keyed by that
   * quest id and pays that quest's own prize table, with idempotency keys that
   * carry the quest id. Nothing in that machinery is specific to a quest KIND
   * or to a scoring model; only the filter in front of it was.
   *
   * Deliberately NOT the same filter as the special-point round. That round is
   * legacy economics belonging to the monthly campaign, and widening it would
   * be a second money path changed as a side effect of this one.
   */
  it('lets the rank prize be paid for any quest, on its own numbers', () => {
    expect(questRankPayoutFilter()).toEqual({});
  });

  it('builds deterministic store-specific recipient identities', () => {
    expect(legacyPurchasePointKey('involve', 123)).toBe(
      'legacy:purchase:conversion:involve:default:123',
    );
    expect(legacySpecialPointKey('quest-a', 'user-a')).toBe(
      'legacy:quest:quest-a:special-next-round:user:user-a',
    );
    expect(
      legacySocialPayoutKey('quest-a', 'user-a', 'facebook', 'share'),
    ).toBe('legacy:quest:quest-a:social:facebook:share:user:user-a');
    expect(legacyRankPayoutKey('quest-a', 'user-a', 2)).toBe(
      'legacy:quest:quest-a:rank:2:user:user-a',
    );
  });

  it('uses the canonical provider account and provider conversion id address', () => {
    expect(
      legacyPurchasePointKey({
        source: ' INVOLVE ',
        network_account: 'publisher/th',
        conversion_id: 123,
        provider_conversion_id: 'provider:9001',
      }),
    ).toBe('legacy:purchase:conversion:involve:publisher%2Fth:provider%3A9001');
  });

  it('rejects empty or delimiter-bearing identity components', () => {
    expect(() => legacySpecialPointKey('', 'user-a')).toThrow(/quest/i);
    expect(() =>
      legacySocialPayoutKey('quest-a', 'user:a', 'facebook', 'share'),
    ).toThrow(/identity/i);
    expect(() => legacyRankPayoutKey('quest-a', 'user-a', 0)).toThrow(/rank/i);
  });

  it('derives a stable negative synthetic conversion id from the durable payout key', () => {
    const key = legacyRankPayoutKey('quest-a', 'user-a', 1);
    expect(legacySyntheticConversionId(key)).toBe(
      legacySyntheticConversionId(key),
    );
    expect(legacySyntheticConversionId(key)).toBeLessThan(0);
    expect(Number.isSafeInteger(legacySyntheticConversionId(key))).toBe(true);
    expect(legacySyntheticConversionId(key)).not.toBe(
      legacySyntheticConversionId(legacyRankPayoutKey('quest-a', 'user-b', 1)),
    );
  });
});
