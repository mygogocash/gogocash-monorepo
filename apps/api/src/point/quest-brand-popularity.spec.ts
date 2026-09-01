import {
  DEFAULT_BRAND_POPULARITY_LIMIT,
  fillBrandSlots,
  mostConvertingMerchantsPipeline,
  rankMerchantsByPopularity,
} from './quest-brand-popularity';

describe('mostConvertingMerchantsPipeline', () => {
  const stageNamed = (pipeline: Record<string, unknown>[], name: string) =>
    pipeline.find((stage) => name in stage) as Record<string, any>;

  it('counts only approved conversions', () => {
    const match = stageNamed(mostConvertingMerchantsPipeline(), '$match')
      .$match as Record<string, any>;
    // Pending and rejected rows are not evidence a member completed a
    // purchase; counting them would let a brand with heavy rejections outrank
    // one that genuinely converts.
    expect(match.conversion_status).toHaveProperty('$in');
    expect(Array.isArray(match.conversion_status.$in)).toBe(true);
    expect(match.conversion_status.$in.length).toBeGreaterThan(0);
  });

  it('given no date filter > then the ranking is all time', () => {
    const match = stageNamed(mostConvertingMerchantsPipeline(), '$match')
      .$match as Record<string, any>;
    expect(match).not.toHaveProperty('datetime_conversion');
    expect(JSON.stringify(match)).not.toContain('$gte');
  });

  it('groups by merchant and sorts by conversions, highest first', () => {
    const pipeline = mostConvertingMerchantsPipeline();
    expect(stageNamed(pipeline, '$group').$group).toMatchObject({
      _id: '$merchant_id',
      conversions: { $sum: 1 },
    });
    expect(stageNamed(pipeline, '$sort').$sort.conversions).toBe(-1);
  });

  it('breaks ties deterministically so the task list cannot shuffle between requests', () => {
    expect(
      stageNamed(mostConvertingMerchantsPipeline(), '$sort').$sort,
    ).toEqual({ conversions: -1, _id: 1 });
  });

  it('given brands already on the quest > then they are excluded from the candidates', () => {
    const match = stageNamed(
      mostConvertingMerchantsPipeline({ excludeMerchantIds: [7, 9, 7] }),
      '$match',
    ).$match as Record<string, any>;
    // Deduped: asking Mongo to exclude the same id twice is noise.
    expect(match.merchant_id).toEqual({ $nin: [7, 9] });
  });

  it('given nothing to exclude > then it still skips rows with no merchant', () => {
    const match = stageNamed(mostConvertingMerchantsPipeline(), '$match')
      .$match as Record<string, any>;
    expect(match.merchant_id).toEqual({ $ne: null });
  });

  it('applies a bounded limit', () => {
    expect(stageNamed(mostConvertingMerchantsPipeline(), '$limit').$limit).toBe(
      DEFAULT_BRAND_POPULARITY_LIMIT,
    );
    expect(
      stageNamed(mostConvertingMerchantsPipeline({ limit: 3 }), '$limit')
        .$limit,
    ).toBe(3);
    // A zero or negative limit would return an empty ranking and silently
    // leave the quest unfilled, so it floors at one.
    expect(
      stageNamed(mostConvertingMerchantsPipeline({ limit: 0 }), '$limit')
        .$limit,
    ).toBe(1);
  });
});

describe('rankMerchantsByPopularity', () => {
  it('orders by conversions, then by merchant id on a tie', () => {
    expect(
      rankMerchantsByPopularity([
        { _id: 5, conversions: 10 },
        { _id: 2, conversions: 90 },
        { _id: 4, conversions: 10 },
      ]),
    ).toEqual([2, 4, 5]);
  });

  it('drops rows with no usable merchant id rather than emitting NaN', () => {
    expect(
      rankMerchantsByPopularity([
        { _id: undefined as never, conversions: 99 },
        { _id: 3, conversions: 1 },
      ]),
    ).toEqual([3]);
  });
});

/**
 * The operator's brief: "if 9 most conversion brand was there, pick number 10."
 * Auto-fill tops the list up — it never reorders or replaces what a human chose.
 */
describe('fillBrandSlots', () => {
  it('given nine chosen and a target of ten > then it adds exactly one', () => {
    const chosen = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const filled = fillBrandSlots(chosen, [3, 1, 10, 11], 10);
    expect(filled).toHaveLength(10);
    expect(filled.slice(0, 9)).toEqual(chosen);
    // 3 and 1 are already chosen, so the first genuinely new candidate wins.
    expect(filled[9]).toBe(10);
  });

  it('keeps the operator order untouched', () => {
    expect(fillBrandSlots([9, 1, 5], [2], 4)).toEqual([9, 1, 5, 2]);
  });

  it('given an empty quest > then it fills entirely from the ranking', () => {
    expect(fillBrandSlots([], [4, 8, 2], 3)).toEqual([4, 8, 2]);
  });

  it('given more chosen than the target > then nothing is removed', () => {
    // Auto-fill must never take a slot away from a human decision.
    expect(fillBrandSlots([1, 2, 3], [4], 2)).toEqual([1, 2, 3]);
  });

  it('given too few candidates > then it fills what it can without duplicating', () => {
    expect(fillBrandSlots([1], [1, 2], 5)).toEqual([1, 2]);
  });
});
