import { planQuestOverlayDivergence } from './quest-overlay-divergence';

/**
 * The gate for wiring the overlay into the scorers.
 *
 * Both no-op cases are provable in the unit tests already, but only against
 * synthetic data. This planner answers the question that decides whether the
 * wiring is safe against the REAL database: how many quests would actually
 * score differently, and which merchants would newly price for them.
 *
 * It reuses the shipped `mergeMerchantPriceCatalogue`, so the audit cannot
 * drift from the behaviour it is auditing.
 */
const OFFERS = [
  { merchant_id: 1, extra_point: 50 },
  { merchant_id: 2, extra_point: 50 },
  { merchant_id: 3, extra_point: 50 },
];

const questWith = (
  tasks: Record<string, unknown>[],
  extra: Record<string, unknown> = {},
) => ({ _id: 'q1', title: 'Quest', tasks, ...extra });

describe('planQuestOverlayDivergence', () => {
  it('given a quest with zero stored tasks > then it is not divergent', () => {
    const plan = planQuestOverlayDivergence([questWith([])], OFFERS);
    expect(plan.scanned).toBe(1);
    expect(plan.with_stored_tasks).toBe(0);
    expect(plan.divergent).toEqual([]);
  });

  it('given tasks covering every qualifying offer merchant > then it is not divergent', () => {
    const plan = planQuestOverlayDivergence(
      [
        questWith([
          { task_type: 'brand_purchase', merchant_id: 1, points: 50 },
          { task_type: 'brand_purchase', merchant_id: 2, points: 50 },
          { task_type: 'brand_purchase', merchant_id: 3, points: 50 },
        ]),
      ],
      OFFERS,
    );
    expect(plan.with_stored_tasks).toBe(1);
    expect(plan.divergent).toEqual([]);
  });

  it('given partial task coverage > then it is divergent and names the merchants the overlay adds', () => {
    const plan = planQuestOverlayDivergence(
      [
        questWith([
          { task_type: 'brand_purchase', merchant_id: 1, points: 70 },
        ]),
      ],
      OFFERS,
    );
    expect(plan.divergent).toHaveLength(1);
    expect(plan.divergent[0]).toMatchObject({
      quest_id: 'q1',
      task_merchant_ids: [1],
      added_merchant_ids: [2, 3],
    });
  });

  it('given a task_v2 quest > then it is skipped, because the overlay never adds an offer fallback there', () => {
    const plan = planQuestOverlayDivergence(
      [
        questWith(
          [{ task_type: 'brand_purchase', merchant_id: 1, points: 70 }],
          { reward_model: 'task_v2' },
        ),
      ],
      OFFERS,
    );
    expect(plan.task_v2_skipped).toBe(1);
    expect(plan.divergent).toEqual([]);
  });

  it('given a disabled task > then it is not coverage, so its merchant is one the overlay adds', () => {
    const plan = planQuestOverlayDivergence(
      [
        questWith([
          { task_type: 'brand_purchase', merchant_id: 1, points: 70 },
          {
            task_type: 'brand_purchase',
            merchant_id: 2,
            points: 70,
            enabled: false,
          },
        ]),
      ],
      OFFERS,
    );
    expect(plan.divergent[0].added_merchant_ids).toEqual([2, 3]);
  });

  it('given an empty offer catalogue > then nothing can be added and nothing is divergent', () => {
    const plan = planQuestOverlayDivergence(
      [
        questWith([
          { task_type: 'brand_purchase', merchant_id: 1, points: 70 },
        ]),
      ],
      [],
    );
    expect(plan.with_stored_tasks).toBe(1);
    expect(plan.divergent).toEqual([]);
  });

  it('given a mixed corpus > then the counts separate stranded, seeded and divergent quests', () => {
    const plan = planQuestOverlayDivergence(
      [
        questWith([], { _id: 'stranded' }),
        questWith(
          [
            { task_type: 'brand_purchase', merchant_id: 1, points: 50 },
            { task_type: 'brand_purchase', merchant_id: 2, points: 50 },
            { task_type: 'brand_purchase', merchant_id: 3, points: 50 },
          ],
          { _id: 'seeded' },
        ),
        questWith(
          [{ task_type: 'brand_purchase', merchant_id: 1, points: 70 }],
          {
            _id: 'partial',
          },
        ),
      ],
      OFFERS,
    );
    expect(plan.scanned).toBe(3);
    expect(plan.with_stored_tasks).toBe(2);
    expect(plan.divergent.map((entry) => entry.quest_id)).toEqual(['partial']);
  });

  // The offer catalogue is not de-duplicated, so one merchant can arrive twice
  // and out of order. A report that double-lists a merchant overstates the
  // blast radius of wiring the overlay, which is the decision this feeds.
  it('given duplicate and unordered offers > then added merchants are listed once, ascending', () => {
    const plan = planQuestOverlayDivergence(
      [
        questWith([
          { task_type: 'brand_purchase', merchant_id: 1, points: 70 },
        ]),
      ],
      [
        { merchant_id: 3, extra_point: 50 },
        { merchant_id: 2, extra_point: 50 },
        { merchant_id: 3, extra_point: 40 },
      ],
    );
    expect(plan.divergent[0].added_merchant_ids).toEqual([2, 3]);
  });

  // Product rule, 6 Dec 2026: a quest starting on or after 1 Jan 2027 Bangkok
  // prices its own task brands only, so the overlay never adds a merchant to
  // it. Reporting one would send an operator after a payout that cannot move.
  it('given a January 2027 quest with partial task coverage > then it is not divergent and is counted as task brands only', () => {
    const plan = planQuestOverlayDivergence(
      [
        questWith(
          [{ task_type: 'brand_purchase', merchant_id: 1, points: 70 }],
          { start_date: new Date('2026-12-31T17:00:00.000Z') },
        ),
        questWith(
          [{ task_type: 'brand_purchase', merchant_id: 1, points: 70 }],
          { _id: 'q2', start_date: new Date('2026-11-30T17:00:00.000Z') },
        ),
      ],
      OFFERS,
    );
    expect(plan.task_brands_only_skipped).toBe(1);
    expect(plan.divergent.map((entry) => entry.quest_id)).toEqual(['q2']);
  });
});
