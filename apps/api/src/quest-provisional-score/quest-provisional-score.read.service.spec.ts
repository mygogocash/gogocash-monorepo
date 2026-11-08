import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';

import { canonicalQuestScoreProjectionEvidence } from './quest-provisional-score.evidence';
import { QuestProvisionalScoreReadService } from './quest-provisional-score.read.service';

const questId = '6a43f952106c296bf96389be';
const scoring = {
  policy: 'tracked_pending_v1' as const,
  state: 'live' as const,
  projection_version: 1,
  window_start_at: new Date('2026-06-30T17:00:00.000Z'),
  window_end_exclusive_at: new Date('2026-07-31T17:00:00.000Z'),
  arrival_grace_end_at: new Date('2026-08-07T17:00:00.000Z'),
  frozen_at: null,
};

describe('QuestProvisionalScoreReadService', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      QUEST_PROVISIONAL_SCORE_MODE: 'live',
      QUEST_PROVISIONAL_SCORE_QUEST_IDS: questId,
    };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('exposes only the exact optional public scoring contract', () => {
    const service = new QuestProvisionalScoreReadService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    expect(
      service.publicMetadata({
        _id: new Types.ObjectId(questId),
        provisional_scoring: scoring,
      }),
    ).toEqual({
      policy: 'tracked_pending_v1',
      state: 'live',
      projection_version: 1,
      window_start_at: '2026-06-30T17:00:00.000Z',
      window_end_exclusive_at: '2026-07-31T17:00:00.000Z',
      arrival_grace_end_at: '2026-08-07T17:00:00.000Z',
      frozen_at: null,
    });
  });

  it('fails closed for an absent allowlist, shadow pointer, or master-mode mismatch', () => {
    const service = new QuestProvisionalScoreReadService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const quest = {
      _id: new Types.ObjectId(questId),
      provisional_scoring: scoring,
    };
    expect(service.shouldServeProjection(quest)).toBe(true);
    expect(
      service.shouldServeProjection({
        ...quest,
        provisional_scoring: { ...scoring, state: 'shadow' },
      }),
    ).toBe(false);
    process.env.QUEST_PROVISIONAL_SCORE_MODE = 'off';
    expect(service.shouldServeProjection(quest)).toBe(false);
    expect(service.publicMetadata(quest)).toBeUndefined();
    process.env.QUEST_PROVISIONAL_SCORE_MODE = 'shadow';
    expect(service.publicMetadata(quest)).toBeUndefined();
    expect(
      service.publicMetadata({
        ...quest,
        provisional_scoring: { ...scoring, state: 'shadow' },
      }),
    ).toMatchObject({ state: 'shadow' });
    process.env.QUEST_PROVISIONAL_SCORE_MODE = 'live';
    delete process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS;
    expect(service.publicMetadata(quest)).toBeUndefined();
  });

  it('builds deterministic score-desc and user-id-asc ranking', async () => {
    let pipeline: unknown[] = [];
    const projectionModel = {
      aggregate: jest.fn((value) => {
        pipeline = value;
        return Promise.resolve([]);
      }),
    };
    const service = new QuestProvisionalScoreReadService(
      {} as never,
      projectionModel as never,
      {} as never,
      {} as never,
    );
    await service.leaderboard({
      _id: new Types.ObjectId(questId),
      provisional_scoring: scoring,
    });
    expect(pipeline).toContainEqual({
      $match: expect.objectContaining({ score: { $gt: 0 } }),
    });
    expect(pipeline).toContainEqual({ $sort: { score: -1, user_id: 1 } });
    expect(projectionModel.aggregate).toHaveBeenCalledTimes(1);
  });

  it('uses the same ranked projection evidence for protected admin status', async () => {
    const rows = [
      {
        user_id: new Types.ObjectId('000000000000000000000002'),
        conversion_points: 90,
        merchant_bonus_points: 10,
        threshold_bonus_points: 0,
        referral_points: 0,
        social_points: 0,
        score: 100,
        source_high_water: 'event-2',
        projected_at: new Date('2026-07-02T00:00:00.000Z'),
      },
      {
        user_id: new Types.ObjectId('000000000000000000000001'),
        conversion_points: 80,
        merchant_bonus_points: 20,
        threshold_bonus_points: 0,
        referral_points: 0,
        social_points: 0,
        score: 100,
        source_high_water: 'event-1',
        projected_at: new Date('2026-07-01T00:00:00.000Z'),
      },
    ];
    let projectionPipeline: unknown[] = [];
    const projectionModel = {
      aggregate: jest.fn((pipeline) => {
        projectionPipeline = pipeline;
        return Promise.resolve(rows);
      }),
    };
    const questModel = {
      findById: jest.fn(() => ({
        lean: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(questId),
          provisional_scoring: scoring,
        }),
      })),
    };
    const jobModel = {
      aggregate: jest.fn().mockResolvedValue([]),
      findOne: jest.fn((filter: { status?: unknown }) => ({
        sort: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        lean: jest
          .fn()
          .mockResolvedValue(
            filter.status === 'completed'
              ? { completed_at: new Date('2026-07-02T00:01:00.000Z') }
              : null,
          ),
      })),
    };
    const leaseModel = {
      findOne: jest.fn(() => ({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(null),
      })),
    };
    const service = new QuestProvisionalScoreReadService(
      questModel as never,
      projectionModel as never,
      jobModel as never,
      leaseModel as never,
    );

    const status = await service.adminStatus(questId);
    const evidence = canonicalQuestScoreProjectionEvidence(rows);

    expect(status).toMatchObject({
      projection_rows: 2,
      projection_hash: evidence.projectionHash,
      ranked_leaderboard_hash: evidence.rankedLeaderboardHash,
      tie_cohorts_hash: evidence.tieCohortsHash,
      tie_cohorts: 1,
      high_water_mark: '2026-07-02T00:00:00.000Z',
    });
    expect(projectionPipeline).toContainEqual({
      $match: expect.objectContaining({ score: { $gt: 0 } }),
    });
    expect(projectionPipeline).toContainEqual({
      $match: { '_admin_user.0': { $exists: true } },
    });
    expect(projectionPipeline).toContainEqual({
      $sort: { score: -1, user_id: 1 },
    });
  });

  /*
   * Founder report, 8 Nov 2026: a new month's Quest tab showed no leaderboard.
   * A month's board counts tracked (pending) purchases only once THAT month's
   * quest is switched on: its own `provisional_scoring` AND its id in
   * QUEST_PROVISIONAL_SCORE_QUEST_IDS, with the mode live. Nothing does this
   * when a month turns over (knowledge/rewards/quest-month-rollover.md); until
   * someone does, the quest is served the legacy board, which counts a purchase
   * only once the shop confirms it, so early in a month it is empty. These pin
   * that gate in the shape the rollover takes, so the switch the founder must
   * flip is named by a test, and flipping it is shown not to move October.
   */
  describe('a new month before and after its switch-on (rollover)', () => {
    const OCTOBER_ID = 'a00000000000000000000010';
    const NOVEMBER_ID = 'a00000000000000000000011';
    const october = {
      _id: new Types.ObjectId(OCTOBER_ID),
      provisional_scoring: {
        ...scoring,
        state: 'frozen' as const,
        window_start_at: new Date('2026-09-30T17:00:00.000Z'),
        window_end_exclusive_at: new Date('2026-10-31T17:00:00.000Z'),
        arrival_grace_end_at: new Date('2026-11-06T17:00:00.000Z'),
        frozen_at: new Date('2026-11-06T17:00:00.000Z'),
      },
    };
    const novemberWindow = {
      ...scoring,
      window_start_at: new Date('2026-10-31T17:00:00.000Z'),
      window_end_exclusive_at: new Date('2026-11-30T17:00:00.000Z'),
      arrival_grace_end_at: new Date('2026-12-06T17:00:00.000Z'),
    };
    const service = () =>
      new QuestProvisionalScoreReadService(
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );

    beforeEach(() => {
      // Last month's allowlist, carried over the turn of the month.
      process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = OCTOBER_ID;
    });

    it('given a new month quest with no provisional_scoring > then it is not served the live board and the app is sent no scoring', () => {
      const november = { _id: new Types.ObjectId(NOVEMBER_ID) };
      expect(service().shouldServeProjection(november)).toBe(false);
      expect(service().publicMetadata(november)).toBeUndefined();
    });

    it('given the new month configured but missing from QUEST_PROVISIONAL_SCORE_QUEST_IDS > then it still is not served the live board', () => {
      const november = {
        _id: new Types.ObjectId(NOVEMBER_ID),
        provisional_scoring: novemberWindow,
      };
      expect(service().shouldServeProjection(november)).toBe(false);
      expect(service().publicMetadata(november)).toBeUndefined();
      // The closed month keeps its frozen board meanwhile.
      expect(service().shouldServeProjection(october)).toBe(true);
    });

    it('given the new month configured and allowlisted beside the old one > then it is served live and the closed month stays frozen', () => {
      process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = `${OCTOBER_ID},${NOVEMBER_ID}`;
      const november = {
        _id: new Types.ObjectId(NOVEMBER_ID),
        provisional_scoring: novemberWindow,
      };
      expect(service().shouldServeProjection(november)).toBe(true);
      expect(service().publicMetadata(november)).toMatchObject({
        state: 'live',
        window_start_at: '2026-10-31T17:00:00.000Z',
        window_end_exclusive_at: '2026-11-30T17:00:00.000Z',
      });
      expect(service().shouldServeProjection(october)).toBe(true);
      expect(service().publicMetadata(october)).toMatchObject({
        state: 'frozen',
        frozen_at: '2026-11-06T17:00:00.000Z',
      });
    });

    it('given the master mode is not live > then even a configured, allowlisted new month is not served', () => {
      process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = `${OCTOBER_ID},${NOVEMBER_ID}`;
      delete process.env.QUEST_PROVISIONAL_SCORE_MODE;
      const november = {
        _id: new Types.ObjectId(NOVEMBER_ID),
        provisional_scoring: novemberWindow,
      };
      expect(service().shouldServeProjection(november)).toBe(false);
      expect(service().publicMetadata(november)).toBeUndefined();
    });
  });

  describe('liveScoring (#4246 BE-14)', () => {
    function serviceWithQuest(quest: unknown | null) {
      const questModel = {
        findById: jest.fn(() => ({
          lean: jest.fn().mockResolvedValue(quest),
        })),
      };
      return new QuestProvisionalScoreReadService(
        questModel as never,
        {} as never,
        {} as never,
        {} as never,
      );
    }

    it('reports live when the quest is allowlisted and mode is live', async () => {
      const service = serviceWithQuest({
        _id: new Types.ObjectId(questId),
        provisional_scoring: scoring,
      });
      await expect(service.liveScoring(questId)).resolves.toEqual({
        quest_id: questId,
        configured: true,
        mode: 'live',
        live: true,
      });
    });

    it('reports configured false when the quest is not in QUEST_PROVISIONAL_SCORE_QUEST_IDS', async () => {
      process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS =
        'aaaaaaaaaaaaaaaaaaaaaaaa';
      const service = serviceWithQuest({
        _id: new Types.ObjectId(questId),
        provisional_scoring: scoring,
      });
      await expect(service.liveScoring(questId)).resolves.toEqual({
        quest_id: questId,
        configured: false,
        mode: 'live',
        live: false,
      });
    });

    it('reports shadow as configured but not live', async () => {
      process.env.QUEST_PROVISIONAL_SCORE_MODE = 'shadow';
      const service = serviceWithQuest({
        _id: new Types.ObjectId(questId),
        provisional_scoring: scoring,
      });
      await expect(service.liveScoring(questId)).resolves.toEqual({
        quest_id: questId,
        configured: true,
        mode: 'shadow',
        live: false,
      });
    });

    it('refuses an invalid quest id with the score-status words', async () => {
      const service = serviceWithQuest(null);
      await expect(service.liveScoring('not-an-object-id')).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.liveScoring('not-an-object-id')).rejects.toThrow(
        'Invalid quest id',
      );
    });

    it('refuses a missing quest with the score-status words', async () => {
      const service = serviceWithQuest(null);
      await expect(service.liveScoring(questId)).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.liveScoring(questId)).rejects.toThrow(
        'Quest not found',
      );
    });
  });
});
