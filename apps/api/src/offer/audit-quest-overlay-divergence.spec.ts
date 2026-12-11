import {
  AUDIT_OFFER_FILTER,
  AUDIT_QUEST_PROJECTION,
} from '../../scripts/audit-quest-overlay-divergence';
import { planQuestOverlayDivergence } from '../quest-provisional-score/quest-overlay-divergence';
import { SEED_OFFER_FILTER } from '../point/quest-task-seed-from-offers';
import { CASHBACK_ALLOWED_CLAUSE } from './cashback-allowed';

/*
 * #3118: `npm run audit:quest-overlay-divergence` is the read-only pre-flight
 * for the quest overlay. It must price the same offers the seed and the quest
 * board price, so a programme the partner forbids cashback on is not counted.
 */
describe('audit:quest-overlay-divergence offer filter (#3118)', () => {
  it('leaves out a programme the partner forbids cashback on', () => {
    expect(AUDIT_OFFER_FILTER).toMatchObject(CASHBACK_ALLOWED_CLAUSE);
  });

  it('is the seed set with the overlay threshold, not a drifted copy', () => {
    expect(AUDIT_OFFER_FILTER).toEqual({
      extra_point: { $gt: 1 },
      ...SEED_OFFER_FILTER,
    });
  });
});

/*
 * Review round 2 (L2): the audit reads quests through
 * `AUDIT_QUEST_PROJECTION`. Without `start_date` a January 2027 quest reads as
 * starting before the task-brands-only rule, and the audit would report the
 * brands the overlay adds for it although no brand number prices it.
 */
describe('audit:quest-overlay-divergence quest projection', () => {
  /** What `QuestModel.find({}, projection).lean()` hands back. */
  function readThrough(
    doc: Record<string, unknown>,
    projection: Readonly<Record<string, number>>,
  ): Record<string, unknown> {
    return Object.fromEntries(
      Object.entries(doc).filter(([field]) => projection[field] === 1),
    );
  }

  it('given a January 2027 quest with partial task coverage > then it is counted as task-brands-only, not as divergent', () => {
    const january = readThrough(
      {
        _id: 'jan',
        title: 'GGQ January 2027',
        reward_model: 'legacy_v1',
        tasks: [{ task_type: 'brand_purchase', merchant_id: 1, points: 70 }],
        start_date: new Date('2026-12-31T17:00:00.000Z'),
        end_date: new Date('2027-01-31T16:59:59.999Z'),
        status: 'open',
      },
      AUDIT_QUEST_PROJECTION,
    );

    const plan = planQuestOverlayDivergence(
      [january],
      [
        { merchant_id: 1, extra_point: 50 },
        { merchant_id: 2, extra_point: 50 },
      ],
    );

    expect(plan.task_brands_only_skipped).toBe(1);
    expect(plan.divergent).toEqual([]);
  });
});
