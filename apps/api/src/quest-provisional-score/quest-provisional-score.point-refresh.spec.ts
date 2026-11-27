import { Types } from 'mongoose';

import { QuestProvisionalScorePointRefresh } from './quest-provisional-score.point-refresh';

describe('Quest provisional-score Point refresh scanner', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('stays fail closed while the consumer is disabled', async () => {
    process.env.QUEST_PROVISIONAL_SCORE_MODE = 'shadow';
    process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'false';
    const leaseModel = { findOneAndUpdate: jest.fn() };
    const scanner = new QuestProvisionalScorePointRefresh(
      {} as never,
      leaseModel as never,
      {} as never,
    );

    await scanner.scheduledPointGapScan();

    expect(leaseModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('refreshes referral/social projections from the durable Point timestamp', async () => {
    process.env.QUEST_PROVISIONAL_SCORE_MODE = 'live';
    process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'true';
    const updatedAt = new Date('2026-07-28T05:00:01.000Z');
    const point = {
      _id: new Types.ObjectId('68886cf00000000000000001'),
      type: 'add',
      action: 'referral',
      updatedAt,
    };
    const lean = jest.fn().mockResolvedValue([point]);
    const limit = jest.fn().mockReturnValue({ lean });
    const sort = jest.fn().mockReturnValue({ limit });
    const find = jest.fn().mockReturnValue({ sort });
    const leaseModel = {
      findOneAndUpdate: jest
        .fn()
        .mockImplementation(
          async (
            _filter: unknown,
            update: { $set: { owner_token: string } },
          ) => ({
            owner_token: update.$set.owner_token,
            last_completed_at: new Date('2026-07-28T05:00:00.000Z'),
          }),
        ),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    const scoreService = {
      refreshPointDerivedProjection: jest.fn().mockResolvedValue(1),
    };
    const scanner = new QuestProvisionalScorePointRefresh(
      { find } as never,
      leaseModel as never,
      scoreService as never,
    );

    await scanner.scheduledPointGapScan();

    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        $and: expect.arrayContaining([
          {
            $or: [
              { action: 'referral', type: 'add' },
              { action: { $regex: '^reward_quest_social' }, type: 'add' },
              {
                action: 'quest_task_v2',
                type: { $in: ['add', 'remove'] },
                idempotency_key: { $regex: ':referrer:' },
              },
            ],
          },
        ]),
      }),
    );
    expect(scoreService.refreshPointDerivedProjection).toHaveBeenCalledWith(
      point._id,
      updatedAt,
    );
    expect(leaseModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        lease_key: 'quest-provisional-score:point-gap-scan:v1',
      }),
      expect.objectContaining({
        $set: expect.objectContaining({
          last_completed_at: expect.any(Date),
          point_scan_completed_at: expect.any(Date),
        }),
        $unset: expect.objectContaining({
          last_completed_id: 1,
          last_error_code: 1,
        }),
      }),
    );
  });

  it('re-scans an overlap so a Point inserted between query and checkpoint is recovered', async () => {
    jest.useFakeTimers();
    const firstScanAt = new Date('2026-07-28T05:10:00.000Z');
    jest.setSystemTime(firstScanAt);
    process.env.QUEST_PROVISIONAL_SCORE_MODE = 'shadow';
    process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'true';
    const inserted = {
      _id: new Types.ObjectId('68886cf00000000000000002'),
      type: 'add',
      action: 'referral',
      updatedAt: new Date('2026-07-28T05:09:59.000Z'),
    };
    const pointPages: unknown[][] = [[], [inserted]];
    const observedFilters: unknown[] = [];
    const find = jest.fn((filter?: unknown) => {
      observedFilters.push(filter);
      const lean = jest.fn().mockResolvedValue(pointPages.shift() ?? []);
      const limit = jest.fn().mockReturnValue({ lean });
      const sort = jest.fn().mockReturnValue({ limit });
      return { sort };
    });
    let persistedLease: Record<string, unknown> = {};
    const leaseModel = {
      findOneAndUpdate: jest.fn().mockImplementation(
        async (
          _filter: unknown,
          update: {
            $set: { owner_token: string; expires_at: Date };
          },
        ) => ({
          ...persistedLease,
          owner_token: update.$set.owner_token,
          expires_at: update.$set.expires_at,
        }),
      ),
      updateOne: jest.fn().mockImplementation(
        async (
          _filter: unknown,
          update: {
            $set?: Record<string, unknown>;
            $unset?: Record<string, unknown>;
          },
        ) => {
          persistedLease = {
            ...persistedLease,
            ...update.$set,
          };
          for (const key of Object.keys(update.$unset ?? {})) {
            delete persistedLease[key];
          }
          return { matchedCount: 1 };
        },
      ),
    };
    const scoreService = {
      refreshPointDerivedProjection: jest.fn().mockResolvedValue(1),
    };
    const scanner = new QuestProvisionalScorePointRefresh(
      { find } as never,
      leaseModel as never,
      scoreService as never,
    );

    try {
      await scanner.scheduledPointGapScan();
      expect(persistedLease.last_completed_at).toEqual(
        new Date(firstScanAt.getTime() - 2 * 60_000),
      );

      jest.setSystemTime(new Date(firstScanAt.getTime() + 60_000));
      await scanner.scheduledPointGapScan();

      expect(scoreService.refreshPointDerivedProjection).toHaveBeenCalledWith(
        inserted._id,
        inserted.updatedAt,
      );
      const secondFilter = observedFilters[1] as {
        $and: Array<{ updatedAt?: { $gt: Date; $lte: Date } }>;
      };
      expect(secondFilter.$and[1]).toEqual({
        updatedAt: {
          $gt: new Date(firstScanAt.getTime() - 2 * 60_000),
          $lte: new Date(firstScanAt.getTime() + 60_000),
        },
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('renews lease ownership while a slow projection refresh is in flight', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-07-28T05:15:00.000Z'));
    process.env.QUEST_PROVISIONAL_SCORE_MODE = 'shadow';
    process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'true';
    const point = {
      _id: new Types.ObjectId('68886cf00000000000000003'),
      type: 'add',
      action: 'referral',
      updatedAt: new Date('2026-07-28T05:14:59.000Z'),
    };
    const lean = jest.fn().mockResolvedValue([point]);
    const limit = jest.fn().mockReturnValue({ lean });
    const sort = jest.fn().mockReturnValue({ limit });
    const find = jest.fn().mockReturnValue({ sort });
    const leaseModel = {
      findOneAndUpdate: jest
        .fn()
        .mockImplementation(
          async (
            _filter: unknown,
            update: { $set: { owner_token: string } },
          ) => ({
            owner_token: update.$set.owner_token,
          }),
        ),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    let finishRefresh!: () => void;
    const slowRefresh = new Promise<void>((resolve) => {
      finishRefresh = resolve;
    });
    const scoreService = {
      refreshPointDerivedProjection: jest.fn().mockReturnValue(slowRefresh),
    };
    const scanner = new QuestProvisionalScorePointRefresh(
      { find } as never,
      leaseModel as never,
      scoreService as never,
    );

    try {
      const scan = scanner.scheduledPointGapScan();
      // The port awaits the model through one more promise than the old
      // direct call. The refresh must still have started before the beat.
      for (let step = 0; step < 6; step += 1) await Promise.resolve();
      expect(scoreService.refreshPointDerivedProjection).toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(8_000);

      expect(leaseModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          lease_key: 'quest-provisional-score:point-gap-scan:v1',
          owner_token: expect.any(String),
        }),
        {
          $set: {
            expires_at: new Date('2026-07-28T05:15:33.000Z'),
          },
        },
      );

      finishRefresh();
      await scan;
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not publish a caught-up marker when a 500-row page may have more work', async () => {
    process.env.QUEST_PROVISIONAL_SCORE_MODE = 'shadow';
    process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'true';
    const updatedAt = new Date('2026-07-28T05:20:00.000Z');
    const points = Array.from({ length: 500 }, (_, index) => ({
      _id: new Types.ObjectId((index + 1).toString(16).padStart(24, '0')),
      type: 'add',
      action: 'referral',
      updatedAt,
    }));
    const lean = jest.fn().mockResolvedValue(points);
    const limit = jest.fn().mockReturnValue({ lean });
    const sort = jest.fn().mockReturnValue({ limit });
    const find = jest.fn().mockReturnValue({ sort });
    const leaseModel = {
      findOneAndUpdate: jest
        .fn()
        .mockImplementation(
          async (
            _filter: unknown,
            update: { $set: { owner_token: string } },
          ) => ({
            owner_token: update.$set.owner_token,
            point_scan_completed_at: new Date('2026-07-28T05:19:00.000Z'),
          }),
        ),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    const scoreService = {
      refreshPointDerivedProjection: jest.fn().mockResolvedValue(1),
    };
    const scanner = new QuestProvisionalScorePointRefresh(
      { find } as never,
      leaseModel as never,
      scoreService as never,
    );

    await scanner.scheduledPointGapScan();

    expect(scoreService.refreshPointDerivedProjection).toHaveBeenCalledTimes(
      500,
    );
    const checkpoint = leaseModel.updateOne.mock.calls[
      leaseModel.updateOne.mock.calls.length - 1
    ]?.[1] as {
      $set: Record<string, unknown>;
      $unset: Record<string, unknown>;
    };
    expect(checkpoint.$set.last_completed_at).toEqual(updatedAt);
    expect(checkpoint.$set.last_completed_id).toEqual(
      points[points.length - 1]?._id,
    );
    expect(checkpoint.$set.point_scan_completed_at).toBeUndefined();
    expect(checkpoint.$unset.point_scan_completed_at).toBe(1);
    expect(checkpoint.$unset.last_completed_id).toBeUndefined();
  });
});
