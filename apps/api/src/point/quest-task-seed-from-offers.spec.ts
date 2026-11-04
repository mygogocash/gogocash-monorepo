import { Types } from 'mongoose';

import { matchesMongoFilter } from '../test-support/matches-mongo-filter';
import { stableLegacyTaskKey } from './quest-task.contract';
import {
  SEED_OFFER_FIELDS,
  SEED_OFFER_FILTER,
  planQuestTaskSeed,
} from './quest-task-seed-from-offers';

/**
 * Seeding writes the offer-derived tasks a legacy quest already behaves as if
 * it had, so the six synthesised rows become real, editable records.
 *
 * The whole operation is only safe because it is a NO-OP at seed time: every
 * seeded task carries the price of the offer it came from, so neither the
 * catalogue nor the payout manifest moves. Tests that pin that property are
 * the safety contract and must not be weakened.
 */
const questId = new Types.ObjectId('6a43f952106c296bf96389be');
const offerA = new Types.ObjectId('6a43f952106c296bf96389c1');
const offerB = new Types.ObjectId('6a43f952106c296bf96389c2');

const offer = (
  _id: Types.ObjectId,
  overrides: Record<string, unknown> = {},
) => ({
  _id,
  offer_id: 101,
  merchant_id: 10,
  extra_point: 50,
  offer_name_display: 'Brand A',
  ...overrides,
});

const legacyQuest = (overrides: Record<string, unknown> = {}) => ({
  _id: questId,
  title: 'Quest',
  reward_model: 'legacy_v1',
  config_revision: 4,
  tasks: [],
  end_date: new Date('2099-01-01T00:00:00.000Z'),
  ...overrides,
});

describe('planQuestTaskSeed', () => {
  it('given a legacy quest with no stored tasks > then it seeds one task per qualifying offer', () => {
    const plan = planQuestTaskSeed(
      [legacyQuest()],
      [
        offer(offerA),
        offer(offerB, { offer_id: 102, merchant_id: 20, extra_point: 30 }),
      ],
    );

    expect(plan.seeds).toHaveLength(1);
    expect(plan.seeds[0].quest_id).toBe(questId.toHexString());
    expect(plan.seeds[0].tasks).toEqual([
      {
        task_key: stableLegacyTaskKey(questId.toHexString(), offerA),
        task_type: 'brand_purchase',
        offer: offerA,
        offer_id: 101,
        merchant_id: 10,
        points: 50,
        extra_point: 50,
        sort_order: 0,
        enabled: true,
        wording_en: 'Make an order on Brand A',
        wording_th: 'สั่งซื้อที่ Brand A',
      },
      expect.objectContaining({
        merchant_id: 20,
        points: 30,
        extra_point: 30,
        sort_order: 1,
      }),
    ]);
  });

  // Safety contract: seeding must not reprice anything.
  it('given any qualifying offer > then the seeded points equal that offer extra_point exactly', () => {
    const plan = planQuestTaskSeed(
      [legacyQuest()],
      [offer(offerA, { extra_point: 37 })],
    );

    expect(plan.seeds[0].tasks[0]).toEqual(
      expect.objectContaining({ points: 37, extra_point: 37 }),
    );
  });

  // Guard: a one-way repair, never an editing primitive.
  it('given a quest that already stores tasks > then it is skipped, not rewritten', () => {
    const plan = planQuestTaskSeed(
      [legacyQuest({ tasks: [{ task_key: 'task_existing' }] })],
      [offer(offerA)],
    );

    expect(plan.seeds).toEqual([]);
    expect(plan.skipped).toEqual([
      { quest_id: questId.toHexString(), reason: 'already_has_tasks' },
    ]);
  });

  it('given a task_v2 quest > then it is skipped, because it never used the offer fallback', () => {
    const plan = planQuestTaskSeed(
      [legacyQuest({ reward_model: 'task_v2' })],
      [offer(offerA)],
    );

    expect(plan.seeds).toEqual([]);
    expect(plan.skipped[0].reason).toBe('task_v2');
  });

  it('given no qualifying offers > then the quest is skipped rather than seeded empty', () => {
    const plan = planQuestTaskSeed([legacyQuest()], []);

    expect(plan.seeds).toEqual([]);
    expect(plan.skipped[0].reason).toBe('no_qualifying_offers');
  });

  // Both orderings, because "last one wins" would pass a single ordering while
  // silently seeding the cheaper offer when the catalogue happens to sort the
  // dearer one first — which it does, since it sorts by extra_point DESC.
  it.each([
    ['cheaper first', 50, 80],
    ['dearer first', 80, 50],
  ])(
    'given two offers for one merchant, %s > then it seeds a single task at the higher price',
    (_label, firstPrice, secondPrice) => {
      const plan = planQuestTaskSeed(
        [legacyQuest()],
        [
          offer(offerA, { extra_point: firstPrice }),
          offer(offerB, { offer_id: 102, extra_point: secondPrice }),
        ],
      );

      // Scoring prices a merchant once; two tasks would render a duplicate brand.
      expect(plan.seeds[0].tasks).toHaveLength(1);
      expect(plan.seeds[0].tasks[0]).toEqual(
        expect.objectContaining({ merchant_id: 10, points: 80 }),
      );
    },
  );

  it.each([
    ['missing merchant_id', { merchant_id: undefined }, 'invalid_merchant_id'],
    ['missing offer_id', { offer_id: undefined }, 'invalid_offer_id'],
    ['unqualifying price', { extra_point: 1 }, 'points_out_of_range'],
    ['non-integer price', { extra_point: 12.5 }, 'points_out_of_range'],
    ['price above the cap', { extra_point: 10_001 }, 'points_out_of_range'],
  ])(
    'given an offer with %s > then it is rejected with a reason, never silently dropped',
    (_label, overrides, reason) => {
      const plan = planQuestTaskSeed(
        [legacyQuest()],
        [offer(offerA, overrides)],
      );

      expect(plan.seeds).toEqual([]);
      expect(plan.rejected_offers).toEqual([
        { offer: offerA.toHexString(), reason },
      ]);
    },
  );

  /**
   * The settlement fence. A finished quest's leaderboard is recomputed from
   * whatever `getQuestExtraPointTasksForRange` returns for its window, so
   * seeding it with TODAY's offer prices would reprice a campaign that has
   * already paid out. Six of the seven production quests are historical.
   */
  it('given a quest whose window has closed > then it is skipped, never repriced with current offers', () => {
    const plan = planQuestTaskSeed(
      [
        legacyQuest({
          end_date: new Date('2026-06-30T00:00:00.000Z'),
        }),
      ],
      [offer(offerA)],
      new Date('2026-08-01T00:00:00.000Z'),
    );

    expect(plan.seeds).toEqual([]);
    expect(plan.skipped).toEqual([
      { quest_id: questId.toHexString(), reason: 'window_closed' },
    ]);
  });

  it('given a quest still running > then it seeds', () => {
    const plan = planQuestTaskSeed(
      [legacyQuest({ end_date: new Date('2026-09-30T00:00:00.000Z') })],
      [offer(offerA)],
      new Date('2026-08-01T00:00:00.000Z'),
    );

    expect(plan.seeds).toHaveLength(1);
  });

  it('given a quest with no end_date > then it is skipped rather than assumed open', () => {
    const plan = planQuestTaskSeed(
      [legacyQuest({ end_date: undefined })],
      [offer(offerA)],
      new Date('2026-08-01T00:00:00.000Z'),
    );

    expect(plan.skipped[0].reason).toBe('window_closed');
  });

  it('given a quest > then it carries the revision the write must compare and set against', () => {
    const plan = planQuestTaskSeed([legacyQuest()], [offer(offerA)]);

    expect(plan.seeds[0].expected_config_revision).toBe(4);
    expect(plan.scanned).toBe(1);
  });

  it('given an offer with no display name > then wording falls back to the plain offer name', () => {
    const plan = planQuestTaskSeed(
      [legacyQuest()],
      [
        offer(offerA, {
          offer_name_display: '  ',
          offer_name: 'Fallback Brand',
        }),
      ],
    );

    expect(plan.seeds[0].tasks[0]).toEqual(
      expect.objectContaining({
        wording_en: 'Make an order on Fallback Brand',
      }),
    );
  });

  // #3118: the partner forbids cashback on this programme, so the catalogue does
  // not read the row. Seeding it would store a price nobody sees.
  it('given an offer the partner forbids cashback on > then it is rejected with a reason, never seeded', () => {
    const plan = planQuestTaskSeed(
      [legacyQuest()],
      [offer(offerA, { cashback_allowed: false })],
    );

    expect(plan.seeds).toEqual([]);
    expect(plan.skipped).toEqual([
      { quest_id: questId.toHexString(), reason: 'no_qualifying_offers' },
    ]);
    expect(plan.rejected_offers).toEqual([
      { offer: offerA.toHexString(), reason: 'cashback_not_allowed' },
    ]);
  });

  it('given a flagged offer and an unflagged offer for one merchant > then it seeds the unflagged price, as the catalogue does', () => {
    const plan = planQuestTaskSeed(
      [legacyQuest()],
      [
        offer(offerA, { extra_point: 80, cashback_allowed: false }),
        offer(offerB, { offer_id: 102, extra_point: 50 }),
      ],
    );

    expect(plan.seeds[0].tasks).toHaveLength(1);
    expect(plan.seeds[0].tasks[0]).toEqual(
      expect.objectContaining({ merchant_id: 10, offer_id: 102, points: 50 }),
    );
    expect(plan.rejected_offers).toEqual([
      { offer: offerA.toHexString(), reason: 'cashback_not_allowed' },
    ]);
  });

  it.each([
    ['absent', {}],
    ['null', { cashback_allowed: null }],
    ['true', { cashback_allowed: true }],
  ])(
    'given an offer whose cashback flag is %s > then it is still seeded',
    (_label, flag) => {
      const plan = planQuestTaskSeed([legacyQuest()], [offer(offerA, flag)]);

      expect(plan.rejected_offers).toEqual([]);
      expect(plan.seeds[0].tasks).toHaveLength(1);
    },
  );

  // The script queries with SEED_OFFER_FILTER, so this is the set the seed reads.
  it('given a programme the partner forbids cashback on > then the seed filter leaves it out', () => {
    expect(
      matchesMongoFilter(SEED_OFFER_FILTER, {
        status: 'active',
        cashback_allowed: false,
      }),
    ).toBe(false);
  });

  it.each([
    ['absent', {}],
    ['null', { cashback_allowed: null }],
    ['true', { cashback_allowed: true }],
  ])(
    'given a cashback flag that is %s > then the seed filter keeps the programme',
    (_label, flag) => {
      expect(
        matchesMongoFilter(SEED_OFFER_FILTER, { status: 'active', ...flag }),
      ).toBe(true);
    },
  );

  it('given the fields the seed reads > then they include cashback_allowed, so the planner can see the flag', () => {
    expect(SEED_OFFER_FIELDS.split(' ')).toContain('cashback_allowed');
  });
});
