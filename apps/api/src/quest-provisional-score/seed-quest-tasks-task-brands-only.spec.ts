import { Types } from 'mongoose';
import {
  SEED_QUEST_PROJECTION,
  planSeedForQuests,
  runSeed,
  type SeedDeps,
  withoutTaskBrandsOnlyQuests,
} from '../../scripts/seed-quest-tasks-from-offers';

/**
 * Product rule, 6 Dec 2026: from the January 2027 GGQ each month has its own
 * task brands and there is no default set. The seed script copies every brand
 * with its own extra_point into a quest's empty task list, which is exactly a
 * default set, so it must leave quests starting on or after 1 Jan 2027
 * Bangkok alone and say why.
 */
describe('seed-quest-tasks-from-offers and the task-brands-only rule', () => {
  it('given a January 2027 quest and a December 2026 quest > then only December is offered for seeding', () => {
    const january = {
      _id: 'jan',
      start_date: new Date('2026-12-31T17:00:00.000Z'),
      tasks: [],
    };
    const december = {
      _id: 'dec',
      start_date: new Date('2026-11-30T17:00:00.000Z'),
      tasks: [],
    };

    expect(withoutTaskBrandsOnlyQuests([january, december])).toEqual({
      seedable: [december],
      skipped: [{ quest_id: 'jan', reason: 'task_brands_only' }],
    });
  });

  /**
   * Review round 2 (L2): the script's own wiring. `main` reads quests through
   * `SEED_QUEST_PROJECTION` and plans with `planSeedForQuests`. A projection
   * without `start_date`, or a planner fed every quest instead of the
   * seedable ones, would seed the January 2027 quest from brand numbers.
   */
  describe('the wiring main() runs', () => {
    // Both quests are still open here, so only the rule can keep January out.
    const NOW = new Date('2026-12-20T05:00:00.000Z');
    const januaryId = new Types.ObjectId().toHexString();
    const decemberId = new Types.ObjectId().toHexString();

    /** A quest as stored, with fields the script does not read. */
    function storedQuest(id: string, start: string, end: string) {
      return {
        _id: id,
        title: `GGQ ${start}`,
        reward_model: 'legacy_v1',
        tasks: [],
        config_revision: 0,
        start_date: new Date(start),
        end_date: new Date(end),
        status: 'open',
        publication_status: 'published',
        quest_type: 'ggq',
      };
    }

    /** What `QuestModel.find({}, projection).lean()` hands back. */
    function readThrough(
      doc: Record<string, unknown>,
      projection: Readonly<Record<string, number>>,
    ): Record<string, unknown> {
      return Object.fromEntries(
        Object.entries(doc).filter(([field]) => projection[field] === 1),
      );
    }

    const offers = [
      {
        _id: new Types.ObjectId(),
        offer_id: 11,
        merchant_id: 101,
        extra_point: 150,
        offer_name: 'Central',
        cashback_allowed: true,
      },
    ];

    it('given a January 2027 and a December 2026 quest read as main reads them > then only December is seeded', () => {
      const quests = [
        storedQuest(
          januaryId,
          '2026-12-31T17:00:00.000Z',
          '2027-01-31T16:59:59.999Z',
        ),
        storedQuest(
          decemberId,
          '2026-11-30T17:00:00.000Z',
          '2026-12-31T16:59:59.999Z',
        ),
      ].map((quest) => readThrough(quest, SEED_QUEST_PROJECTION));

      const { plan, taskBrandsOnly } = planSeedForQuests(quests, offers, NOW);

      expect(taskBrandsOnly).toEqual([
        { quest_id: januaryId, reason: 'task_brands_only' },
      ]);
      expect(plan.seeds.map((seed) => seed.quest_id)).toEqual([decemberId]);
      expect(plan.seeds[0].tasks.map((task) => task.merchant_id)).toEqual([
        101,
      ]);
    });

    // Review round 3 (#7962): `main()` is only connection wiring around
    // `runSeed`, so the run itself is pinned: it reads quests through the
    // projection and plans through `planSeedForQuests`.
    describe('runSeed, the body of main()', () => {
      const stored = [
        storedQuest(
          januaryId,
          '2026-12-31T17:00:00.000Z',
          '2027-01-31T16:59:59.999Z',
        ),
        storedQuest(
          decemberId,
          '2026-11-30T17:00:00.000Z',
          '2026-12-31T16:59:59.999Z',
        ),
      ];

      function deps(): SeedDeps & {
        loadQuests: jest.Mock;
        applySeed: jest.Mock;
        stdout: jest.Mock;
      } {
        return {
          now: NOW,
          loadQuests: jest.fn(async (projection) =>
            stored.map((quest) => readThrough(quest, projection)),
          ),
          loadOffers: jest.fn(async () => offers),
          applySeed: jest.fn(async () => 'applied' as const),
          stdout: jest.fn(),
        };
      }

      it('given a dry run > then January is reported as task_brands_only, only December is planned, and nothing is written', async () => {
        const io = deps();

        const report = await runSeed({ apply: false, confirmed: false }, io);

        expect(io.loadQuests).toHaveBeenCalledWith(SEED_QUEST_PROJECTION);
        expect(report.skipped).toEqual([
          { quest_id: januaryId, reason: 'task_brands_only' },
        ]);
        expect(
          (report.seeds as Array<{ quest_id: string }>).map(
            (seed) => seed.quest_id,
          ),
        ).toEqual([decemberId]);
        expect(io.applySeed).not.toHaveBeenCalled();
        expect(JSON.parse(io.stdout.mock.calls[0][0])).toEqual(report);
      });

      it('given --apply with confirmation > then only December is written', async () => {
        const io = deps();

        await runSeed({ apply: true, confirmed: true }, io);

        expect(io.applySeed.mock.calls.map(([seed]) => seed.quest_id)).toEqual([
          decemberId,
        ]);
      });

      it('given --apply without confirmation > then it refuses before reading anything', async () => {
        const io = deps();

        await expect(
          runSeed({ apply: true, confirmed: false }, io),
        ).rejects.toThrow(/--confirm-quest-task-seed/);
        expect(io.loadQuests).not.toHaveBeenCalled();
        expect(io.applySeed).not.toHaveBeenCalled();
      });
    });
  });
});
