import { Types } from 'mongoose';

import { QuestProvisionalScoreCoordinator } from './quest-provisional-score.coordinator';

describe('QuestProvisionalScoreCoordinator gap scanner', () => {
  const previousMode = process.env.QUEST_PROVISIONAL_SCORE_MODE;
  const previousConsumer = process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED;
  const previousQuestIds = process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS;

  afterEach(() => {
    restoreEnv('QUEST_PROVISIONAL_SCORE_MODE', previousMode);
    restoreEnv('QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED', previousConsumer);
    restoreEnv('QUEST_PROVISIONAL_SCORE_QUEST_IDS', previousQuestIds);
    jest.restoreAllMocks();
  });

  it('stays fail closed while the score mode is off', async () => {
    process.env.QUEST_PROVISIONAL_SCORE_MODE = 'off';
    process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'true';
    const leaseModel = { findOneAndUpdate: jest.fn() };
    const coordinator = makeCoordinator({ leaseModel });

    await coordinator.scheduledGapScan();

    expect(leaseModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('hashes a malformed durable row so the gap scanner can quarantine it downstream', () => {
    const coordinator = makeCoordinator({});

    expect(() =>
      coordinator.sourcePayloadHash({
        _id: new Types.ObjectId(),
        conversion_status: 'pending',
      }),
    ).not.toThrow();
    expect(
      coordinator.sourcePayloadHash({
        _id: new Types.ObjectId('68886cf00000000000000001'),
        conversion_status: 'pending',
      }),
    ).toMatch(/^[a-f0-9]{64}$/);
  });

  it('enqueues a corrected out-of-window snapshot when the conversion already has score state', async () => {
    process.env.QUEST_PROVISIONAL_SCORE_MODE = 'shadow';
    const questId = new Types.ObjectId('6a43f952106c296bf96389be');
    process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = questId.toHexString();
    const conversionId = new Types.ObjectId('68886cf00000000000000001');
    const questFind = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([{ _id: questId }]),
      }),
    });
    const bulkWrite = jest.fn().mockResolvedValue({ upsertedCount: 1 });
    const coordinator = new QuestProvisionalScoreCoordinator(
      {} as never,
      { find: questFind } as never,
      { bulkWrite } as never,
      {} as never,
      {
        distinct: jest.fn().mockResolvedValue([questId]),
      } as never,
    );

    await coordinator.enqueueConversionDocument(
      {
        _id: conversionId,
        conversion_id: 123,
        datetime_conversion: new Date('2026-08-01T00:00:00.000Z'),
        conversion_status: 'pending',
      },
      new Date('2026-08-02T00:00:00.000Z'),
    );

    expect(questFind).toHaveBeenCalledWith(
      expect.objectContaining({
        $or: expect.arrayContaining([{ _id: { $in: [questId] } }]),
      }),
    );
    expect(bulkWrite).toHaveBeenCalledTimes(1);
  });

  it('persists an exact timestamp and ObjectId cursor for a full batch', async () => {
    process.env.QUEST_PROVISIONAL_SCORE_MODE = 'shadow';
    process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'true';
    const cursorAt = new Date('2026-07-28T05:00:00.000Z');
    const cursorId = new Types.ObjectId('68886cf00000000000000001');
    const lastAt = new Date('2026-07-28T05:00:01.000Z');
    const conversions = Array.from({ length: 500 }, (_, index) => ({
      _id:
        index === 499
          ? new Types.ObjectId('68886cf100000000000001f4')
          : new Types.ObjectId(),
      updatedAt: lastAt,
      lifecycle_transition_version: index === 499 ? 12 : undefined,
    }));
    const lean = jest.fn().mockResolvedValue(conversions);
    const limit = jest.fn().mockReturnValue({ lean });
    const sort = jest.fn().mockReturnValue({ limit });
    const find = jest.fn().mockReturnValue({ sort });
    const leaseModel = {
      findOneAndUpdate: jest.fn().mockResolvedValue({
        owner_token: expect.any(String),
        last_completed_at: cursorAt,
        last_completed_id: cursorId,
      }),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    leaseModel.findOneAndUpdate.mockImplementation(
      async (_filter: unknown, update: { $set: { owner_token: string } }) => ({
        owner_token: update.$set.owner_token,
        last_completed_at: cursorAt,
        last_completed_id: cursorId,
      }),
    );
    const coordinator = makeCoordinator({
      conversionModel: { find },
      leaseModel,
    });
    jest.spyOn(coordinator, 'enqueueConversionDocument').mockResolvedValue(1);

    await coordinator.scheduledGapScan();

    expect(find).toHaveBeenCalledWith({
      $or: [
        { updatedAt: { $gt: cursorAt, $lte: expect.any(Date) } },
        { updatedAt: cursorAt, _id: { $gt: cursorId } },
      ],
    });
    expect(leaseModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        lease_key: 'quest-provisional-score:gap-scan:v1',
      }),
      expect.objectContaining({
        $set: expect.objectContaining({
          last_completed_at: lastAt,
          last_completed_id: conversions[499]._id,
        }),
      }),
    );
    expect(leaseModel.updateOne.mock.calls[0][1].$unset).toEqual({
      last_error_code: 1,
    });
    expect(coordinator.enqueueConversionDocument).toHaveBeenLastCalledWith(
      conversions[499],
      lastAt,
      { transitionVersion: 12 },
    );
  });

  // Jest's default 5s budget is not enough for this one under a full
  // `--runInBand` run: it drives fake timers across a deliberately slow enqueue,
  // so its wall-clock cost tracks how contended the machine is rather than how
  // much work the test does. It passes in isolation and times out in CI, which
  // is the flake documented in #1370 — an explicit budget is the remedy that
  // issue recommends, and it keeps a genuine hang still failing.
  it('renews lease ownership while a slow conversion enqueue is in flight', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-07-28T05:15:00.000Z'));
    process.env.QUEST_PROVISIONAL_SCORE_MODE = 'shadow';
    process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'true';
    const conversion = {
      _id: new Types.ObjectId('68886cf00000000000000003'),
      updatedAt: new Date('2026-07-28T05:14:59.000Z'),
    };
    const lean = jest.fn().mockResolvedValue([conversion]);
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
    const coordinator = makeCoordinator({
      conversionModel: { find },
      leaseModel,
    });
    let finishEnqueue!: () => void;
    const slowEnqueue = new Promise<number>((resolve) => {
      finishEnqueue = () => resolve(1);
    });
    jest
      .spyOn(coordinator, 'enqueueConversionDocument')
      .mockReturnValue(slowEnqueue);

    try {
      const scan = coordinator.scheduledGapScan();
      await Promise.resolve();
      await Promise.resolve();
      expect(coordinator.enqueueConversionDocument).toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(15_000);

      expect(leaseModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          lease_key: 'quest-provisional-score:gap-scan:v1',
          owner_token: expect.any(String),
        }),
        {
          $set: {
            expires_at: new Date('2026-07-28T05:16:10.000Z'),
          },
        },
      );

      finishEnqueue();
      await scan;
    } finally {
      jest.useRealTimers();
    }
  }, 30_000);

  it('fails closed without checkpointing when the heartbeat loses its lease', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-07-28T05:20:00.000Z'));
    process.env.QUEST_PROVISIONAL_SCORE_MODE = 'shadow';
    process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'true';
    const conversion = {
      _id: new Types.ObjectId('68886cf00000000000000004'),
      updatedAt: new Date('2026-07-28T05:19:59.000Z'),
    };
    const lean = jest.fn().mockResolvedValue([conversion]);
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
      updateOne: jest
        .fn()
        .mockResolvedValueOnce({ matchedCount: 0 })
        .mockResolvedValue({ matchedCount: 0 }),
    };
    const coordinator = makeCoordinator({
      conversionModel: { find },
      leaseModel,
    });
    let finishEnqueue!: () => void;
    const slowEnqueue = new Promise<number>((resolve) => {
      finishEnqueue = () => resolve(1);
    });
    jest
      .spyOn(coordinator, 'enqueueConversionDocument')
      .mockReturnValue(slowEnqueue);

    try {
      const scan = coordinator.scheduledGapScan();
      await Promise.resolve();
      await Promise.resolve();
      await jest.advanceTimersByTimeAsync(15_000);
      finishEnqueue();

      await expect(scan).rejects.toThrow(/gap-scan lease was lost/i);
      expect(leaseModel.updateOne).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          $set: expect.objectContaining({
            last_completed_at: expect.any(Date),
          }),
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('uses the durable acceptance time so a pre-grace write survives delayed recovery', async () => {
    process.env.QUEST_PROVISIONAL_SCORE_MODE = 'shadow';
    const acceptedAt = new Date('2026-08-07T16:59:59.900Z');
    const conversion = {
      _id: new Types.ObjectId('68886cf00000000000000001'),
      source: 'involve',
      provider_account: 'default',
      provider_conversion_id: 'recovered-before-grace',
      conversion_id: 93,
      datetime_conversion: new Date('2026-07-20T00:00:00.000Z'),
      updatedAt: acceptedAt,
    };
    const conversionModel = {
      findOne: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue(conversion),
      }),
    };
    const coordinator = makeCoordinator({ conversionModel });
    const enqueue = jest
      .spyOn(coordinator, 'enqueueConversionDocument')
      .mockResolvedValue(1);

    await coordinator.enqueuePersistedConversion(conversion);

    expect(enqueue).toHaveBeenCalledWith(conversion, acceptedAt, {});
  });

  it('advances to the scan time and clears the ObjectId cursor after the tail', async () => {
    process.env.QUEST_PROVISIONAL_SCORE_MODE = 'live';
    process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'true';
    const cursorAt = new Date('2026-07-28T05:00:00.000Z');
    const cursorId = new Types.ObjectId('68886cf00000000000000001');
    const lean = jest.fn().mockResolvedValue([]);
    const limit = jest.fn().mockReturnValue({ lean });
    const sort = jest.fn().mockReturnValue({ limit });
    const leaseModel = {
      findOneAndUpdate: jest
        .fn()
        .mockImplementation(
          async (
            _filter: unknown,
            update: { $set: { owner_token: string } },
          ) => ({
            owner_token: update.$set.owner_token,
            last_completed_at: cursorAt,
            last_completed_id: cursorId,
          }),
        ),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    const coordinator = makeCoordinator({
      conversionModel: {
        find: jest.fn().mockReturnValue({ sort }),
      },
      leaseModel,
    });

    await coordinator.scheduledGapScan();

    const update = leaseModel.updateOne.mock.calls[0][1];
    expect(update.$set.last_completed_at.getTime()).toBeGreaterThan(
      cursorAt.getTime(),
    );
    expect(update.$unset).toEqual({
      last_error_code: 1,
      last_completed_id: 1,
    });
  });

  it('advances a non-empty short tail to the scan boundary', async () => {
    process.env.QUEST_PROVISIONAL_SCORE_MODE = 'shadow';
    process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'true';
    const cursorAt = new Date('2026-07-28T05:00:00.000Z');
    const rowAt = new Date('2026-07-28T05:00:01.000Z');
    const conversion = {
      _id: new Types.ObjectId('68886cf00000000000000001'),
      updatedAt: rowAt,
    };
    const lean = jest.fn().mockResolvedValue([conversion]);
    const limit = jest.fn().mockReturnValue({ lean });
    const sort = jest.fn().mockReturnValue({ limit });
    const leaseModel = {
      findOneAndUpdate: jest
        .fn()
        .mockImplementation(
          async (
            _filter: unknown,
            update: { $set: { owner_token: string } },
          ) => ({
            owner_token: update.$set.owner_token,
            last_completed_at: cursorAt,
          }),
        ),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    const coordinator = makeCoordinator({
      conversionModel: {
        find: jest.fn().mockReturnValue({ sort }),
      },
      leaseModel,
    });
    jest.spyOn(coordinator, 'enqueueConversionDocument').mockResolvedValue(1);

    await coordinator.scheduledGapScan();

    const update = leaseModel.updateOne.mock.calls[0][1];
    expect(update.$set.last_completed_at.getTime()).toBeGreaterThan(
      rowAt.getTime(),
    );
    expect(update.$set).not.toHaveProperty('last_completed_id');
    expect(update.$unset).toEqual({
      last_error_code: 1,
      last_completed_id: 1,
    });
  });
});

function makeCoordinator(overrides: {
  conversionModel?: Record<string, unknown>;
  leaseModel?: Record<string, unknown>;
  stateModel?: Record<string, unknown>;
}): QuestProvisionalScoreCoordinator {
  return new QuestProvisionalScoreCoordinator(
    (overrides.conversionModel ?? {}) as never,
    {} as never,
    {} as never,
    (overrides.leaseModel ?? {}) as never,
    (overrides.stateModel ?? {}) as never,
  );
}

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}
