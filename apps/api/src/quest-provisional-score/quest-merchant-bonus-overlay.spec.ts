import {
  TASK_BRANDS_ONLY_FROM,
  questPaysTaskBrandsOnly,
  mergeMerchantPriceCatalogue,
  resolveMerchantBonusPoints,
} from './quest-merchant-bonus-overlay';

/**
 * The overlay replaces the all-or-nothing rule in `merchantBonuses`
 * (quest-provisional-score.service.ts:889-923), where a single matching task
 * suppressed the Offer fallback for that user entirely.
 *
 * Overlay resolves PER MERCHANT: a stored task prices its own merchant, every
 * other qualifying offer keeps paying `extra_point`. That keeps new offers
 * auto-joining the quest (founder decision) while making a task's price the
 * thing an admin can edit.
 *
 * The two no-op cases below are the safety contract for the live campaign and
 * must not be weakened: the running quest has zero stored tasks, and Phase 2
 * seeds tasks at prices identical to the offers they came from.
 */
const OFFERS = [
  { merchant_id: 1, extra_point: 50 },
  { merchant_id: 2, extra_point: 50 },
  { merchant_id: 3, extra_point: 50 },
];

describe('resolveMerchantBonusPoints', () => {
  it('given no user merchants > then it scores zero without consulting config', () => {
    expect(resolveMerchantBonusPoints([], OFFERS, [])).toBe(0);
  });

  // Safety contract 1: the live quest today.
  it('given zero stored tasks > then every merchant prices from the live offer catalogue', () => {
    expect(resolveMerchantBonusPoints([], OFFERS, [1])).toBe(50);
    expect(resolveMerchantBonusPoints([], OFFERS, [1, 3])).toBe(100);
    expect(resolveMerchantBonusPoints([], OFFERS, [1, 2, 3])).toBe(150);
  });

  // Safety contract 2: Phase 2 seeding must not move a single score.
  it('given tasks seeded at the offer price > then totals are identical to no tasks at all', () => {
    const seeded = [
      { task_type: 'brand_purchase', merchant_id: 1, points: 50 },
      { task_type: 'brand_purchase', merchant_id: 2, points: 50 },
      { task_type: 'brand_purchase', merchant_id: 3, points: 50 },
    ];
    for (const merchants of [[1], [3], [1, 3], [2, 3], [1, 2, 3]]) {
      expect(resolveMerchantBonusPoints(seeded, OFFERS, merchants)).toBe(
        resolveMerchantBonusPoints([], OFFERS, merchants),
      );
    }
  });

  it('given a task priced above its offer > then that merchant uses the task price and others still use offers', () => {
    const tasks = [{ task_type: 'brand_purchase', merchant_id: 1, points: 70 }];
    expect(resolveMerchantBonusPoints(tasks, OFFERS, [1])).toBe(70);
    // The divergence from the old all-or-nothing rule: merchant 3 keeps paying.
    expect(resolveMerchantBonusPoints(tasks, OFFERS, [1, 3])).toBe(120);
  });

  it('given a task priced below its offer > then the task still wins for that merchant', () => {
    const tasks = [{ task_type: 'brand_purchase', merchant_id: 1, points: 10 }];
    expect(resolveMerchantBonusPoints(tasks, OFFERS, [1])).toBe(10);
  });

  it('given a merchant with neither task nor qualifying offer > then it contributes nothing', () => {
    expect(resolveMerchantBonusPoints([], OFFERS, [99])).toBe(0);
    expect(
      resolveMerchantBonusPoints([], [{ merchant_id: 4, extra_point: 1 }], [4]),
    ).toBe(0);
  });

  it('given a disabled or non-brand_purchase task > then that merchant falls through to its offer', () => {
    const ignored = [
      {
        task_type: 'brand_purchase',
        merchant_id: 1,
        points: 70,
        enabled: false,
      },
      { task_type: 'friend_referral', merchant_id: 2, points: 70 },
    ];
    expect(resolveMerchantBonusPoints(ignored, OFFERS, [1, 2])).toBe(100);
  });

  it('given a task priced at or below 1 > then it is not a price and the offer applies', () => {
    const tasks = [{ task_type: 'brand_purchase', merchant_id: 1, points: 1 }];
    expect(resolveMerchantBonusPoints(tasks, OFFERS, [1])).toBe(50);
  });

  it('given duplicate tasks for one merchant > then the highest price wins, matching the old Math.max fold', () => {
    const tasks = [
      { task_type: 'brand_purchase', merchant_id: 1, points: 60 },
      { task_type: 'brand_purchase', merchant_id: 1, points: 80 },
    ];
    expect(resolveMerchantBonusPoints(tasks, OFFERS, [1])).toBe(80);
  });

  it('given the same merchant listed twice by the caller > then it is priced once', () => {
    expect(resolveMerchantBonusPoints([], OFFERS, [1, 1])).toBe(50);
  });

  it('given a legacy task using extra_point instead of points > then it still prices', () => {
    const tasks = [
      { task_type: 'brand_purchase', merchant_id: 1, extra_point: 70 },
    ];
    expect(resolveMerchantBonusPoints(tasks, OFFERS, [1])).toBe(70);
  });

  it('given a task with an undefined task_type > then it is treated as brand_purchase', () => {
    const tasks = [{ merchant_id: 1, points: 70 }];
    expect(resolveMerchantBonusPoints(tasks, OFFERS, [1])).toBe(70);
  });
});

/**
 * `getQuestExtraPointTasksForRange` (point.service.ts) needs the merged
 * CATALOGUE, not a per-user total: it returns a list that feeds the legacy
 * leaderboard aggregation. Its legacy list is deliberately un-deduped and
 * sort_order-ordered, so the merge must preserve both properties or the no-op
 * contract is only true by content and not by shape.
 */
describe('mergeMerchantPriceCatalogue', () => {
  it('given no task prices > then the offer catalogue passes through unchanged and in order', () => {
    expect(mergeMerchantPriceCatalogue([], OFFERS)).toEqual(OFFERS);
  });

  it('given task prices covering every offer merchant > then the result is exactly the task list', () => {
    const tasks = [
      { merchant_id: 3, extra_point: 50 },
      { merchant_id: 1, extra_point: 50 },
      { merchant_id: 2, extra_point: 50 },
    ];
    expect(mergeMerchantPriceCatalogue(tasks, OFFERS)).toEqual(tasks);
  });

  it('given partial task coverage > then uncovered offer merchants are appended after the tasks', () => {
    const tasks = [{ merchant_id: 1, extra_point: 70 }];
    expect(mergeMerchantPriceCatalogue(tasks, OFFERS)).toEqual([
      { merchant_id: 1, extra_point: 70 },
      { merchant_id: 2, extra_point: 50 },
      { merchant_id: 3, extra_point: 50 },
    ]);
  });

  it('given a task merchant absent from the offer catalogue > then it still prices', () => {
    const tasks = [{ merchant_id: 99, extra_point: 25 }];
    expect(mergeMerchantPriceCatalogue(tasks, [])).toEqual(tasks);
  });

  /**
   * The consumer sums this list per entry:
   *   $sum: catalogue.map(o => $cond[$in[o.merchant_id, unique_merchants], o.extra_point, 0])
   * (point.service.ts, getQuestRankListOfPoint). Its own comment reads
   * "ให้แต้มพิเศษ (ครั้งเดียว)" — award the bonus ONCE — so a merchant appearing
   * twice double-pays, against the stated intent. Every other pricing path in
   * the codebase already folds max-per-merchant.
   */
  it('given duplicate entries for one merchant > then the merchant is priced once, at the highest price', () => {
    const tasks = [
      { merchant_id: 1, extra_point: 60 },
      { merchant_id: 1, extra_point: 80 },
    ];
    expect(mergeMerchantPriceCatalogue(tasks, OFFERS)).toEqual([
      { merchant_id: 1, extra_point: 80 },
      { merchant_id: 2, extra_point: 50 },
      { merchant_id: 3, extra_point: 50 },
    ]);
  });

  // Both orderings: "keep the last one seen" passes a single ordering while
  // silently taking the cheaper offer when the dearer sorts first — and the
  // catalogue query sorts by extra_point DESC, so the dearer DOES come first.
  it.each([
    ['dearer last', 40, 90],
    ['dearer first', 90, 40],
  ])(
    'given two qualifying offers for one merchant, %s > then it is priced once, at the higher one',
    (_label, firstPrice, secondPrice) => {
      expect(
        mergeMerchantPriceCatalogue(
          [],
          [
            { merchant_id: 7, extra_point: firstPrice },
            { merchant_id: 8, extra_point: 50 },
            { merchant_id: 7, extra_point: secondPrice },
          ],
        ),
      ).toEqual([
        { merchant_id: 7, extra_point: 90 },
        { merchant_id: 8, extra_point: 50 },
      ]);
    },
  );

  it('given any inputs > then neither input array is mutated', () => {
    const tasks = [{ merchant_id: 1, extra_point: 70 }];
    mergeMerchantPriceCatalogue(tasks, OFFERS);
    expect(tasks).toEqual([{ merchant_id: 1, extra_point: 70 }]);
    expect(OFFERS).toHaveLength(3);
  });
});

describe('questPaysTaskBrandsOnly', () => {
  it('starts at 1 Jan 2027 00:00 Bangkok', () => {
    expect(TASK_BRANDS_ONLY_FROM.toISOString()).toBe(
      '2026-12-31T17:00:00.000Z',
    );
  });

  it.each([
    ['the January 2027 GGQ start', new Date('2026-12-31T17:00:00.000Z'), true],
    ['a minute after', new Date('2026-12-31T17:01:00.000Z'), true],
    ['an ISO string start', '2027-02-01T00:00:00+07:00', true],
    ['one millisecond before', new Date('2026-12-31T16:59:59.999Z'), false],
    [
      'the December 2026 GGQ start',
      new Date('2026-11-30T17:00:00.000Z'),
      false,
    ],
    ['no start date', undefined, false],
    ['an unreadable start date', 'not a date', false],
  ])('given %s > then %s', (_label, start_date, expected) => {
    expect(questPaysTaskBrandsOnly({ start_date })).toBe(expected);
  });

  it('given no quest > then false', () => {
    expect(questPaysTaskBrandsOnly(null)).toBe(false);
  });
});
