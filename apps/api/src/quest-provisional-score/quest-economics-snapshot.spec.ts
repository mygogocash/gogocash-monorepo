import {
  questEconomicsHash,
  questEconomicsPriceBook,
  resolveEconomicsEpoch,
} from './quest-economics-snapshot';

describe('resolveEconomicsEpoch', () => {
  it('given provisional_scoring with no economics_epoch > then it resolves epoch 1', () => {
    expect(resolveEconomicsEpoch(undefined)).toBe(1);
    expect(resolveEconomicsEpoch(null)).toBe(1);
  });

  it('given a valid epoch > then it resolves that epoch', () => {
    expect(resolveEconomicsEpoch(2)).toBe(2);
  });

  it('given economics_epoch 0 or non-integer > then it resolves null so the caller can quarantine', () => {
    for (const invalid of [0, -1, 1.5, '2', Number.NaN, Infinity]) {
      expect(resolveEconomicsEpoch(invalid)).toBeNull();
    }
  });
});

describe('questEconomicsPriceBook', () => {
  it('given configured brand_purchase tasks > then it returns bonus_source quest_tasks with max points per merchant', () => {
    expect(
      questEconomicsPriceBook(
        [
          { task_type: 'brand_purchase', merchant_id: 7, points: 50 },
          { task_type: 'brand_purchase', merchant_id: 7, points: 80 },
          { task_type: 'brand_purchase', merchant_id: 9, points: 30 },
        ],
        [],
      ),
    ).toEqual({
      bonus_source: 'quest_tasks',
      price_book: [
        { merchant_id: 7, points: 80 },
        { merchant_id: 9, points: 30 },
      ],
    });
  });

  it('given zero enabled brand_purchase tasks > then it materializes bonus_source offer_fallback with the resolved per-merchant prices', () => {
    expect(
      questEconomicsPriceBook(
        [
          {
            task_type: 'brand_purchase',
            merchant_id: 7,
            points: 50,
            enabled: false,
          },
        ],
        [
          { merchant_id: 12, points: 25 },
          { merchant_id: 4, points: 10 },
        ],
      ),
    ).toEqual({
      bonus_source: 'offer_fallback',
      price_book: [
        { merchant_id: 4, points: 10 },
        { merchant_id: 12, points: 25 },
      ],
    });
  });

  it('given a task with points <= 1 > then that merchant is excluded', () => {
    expect(
      questEconomicsPriceBook(
        [
          { task_type: 'brand_purchase', merchant_id: 7, points: 1 },
          { task_type: 'brand_purchase', merchant_id: 9, points: 40 },
        ],
        [],
      ).price_book,
    ).toEqual([{ merchant_id: 9, points: 40 }]);
  });

  it('given a legacy task with no task_type > then it is treated as brand_purchase and priced from extra_point', () => {
    expect(
      questEconomicsPriceBook([{ merchant_id: 3, extra_point: 20 }], [])
        .price_book,
    ).toEqual([{ merchant_id: 3, points: 20 }]);
  });

  it('given non brand_purchase tasks only > then it falls back rather than pricing them', () => {
    expect(
      questEconomicsPriceBook(
        [{ task_type: 'friend_referral', merchant_id: 7, points: 50 }],
        [{ merchant_id: 4, points: 10 }],
      ),
    ).toEqual({
      bonus_source: 'offer_fallback',
      price_book: [{ merchant_id: 4, points: 10 }],
    });
  });
});

describe('questEconomicsHash', () => {
  it('given two task arrays differing only in sort_order > then the hash is identical', () => {
    const a = questEconomicsPriceBook(
      [
        {
          task_type: 'brand_purchase',
          merchant_id: 7,
          points: 50,
          sort_order: 1,
        },
        {
          task_type: 'brand_purchase',
          merchant_id: 9,
          points: 30,
          sort_order: 2,
        },
      ],
      [],
    );
    const b = questEconomicsPriceBook(
      [
        {
          task_type: 'brand_purchase',
          merchant_id: 9,
          points: 30,
          sort_order: 9,
        },
        {
          task_type: 'brand_purchase',
          merchant_id: 7,
          points: 50,
          sort_order: 4,
        },
      ],
      [],
    );

    expect(questEconomicsHash(a)).toBe(questEconomicsHash(b));
  });

  it('given a merchant repriced 50 to 100 > then the hash changes', () => {
    const before = questEconomicsPriceBook(
      [{ task_type: 'brand_purchase', merchant_id: 7, points: 50 }],
      [],
    );
    const after = questEconomicsPriceBook(
      [{ task_type: 'brand_purchase', merchant_id: 7, points: 100 }],
      [],
    );

    expect(questEconomicsHash(after)).not.toBe(questEconomicsHash(before));
  });

  it('given the same price book from different bonus sources > then the hash differs', () => {
    expect(
      questEconomicsHash({
        bonus_source: 'quest_tasks',
        price_book: [{ merchant_id: 7, points: 50 }],
      }),
    ).not.toBe(
      questEconomicsHash({
        bonus_source: 'offer_fallback',
        price_book: [{ merchant_id: 7, points: 50 }],
      }),
    );
  });
});
