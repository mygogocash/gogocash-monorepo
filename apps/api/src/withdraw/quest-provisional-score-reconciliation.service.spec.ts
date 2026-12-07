import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import { CURRENT_QUEST_SCORE_SCOPE } from 'src/tasks/quest-conversion-score-operator';

import { MongoQuestProvisionalScoreReconciliationAdapter } from './quest-provisional-score-reconciliation.mongo.adapter';
import { QuestProvisionalScoreReconciliationService } from './quest-provisional-score-reconciliation.service';

type QueryStub = {
  sort: jest.Mock;
  limit: jest.Mock;
  select: jest.Mock;
  lean: jest.Mock;
};

const WINDOW_END = new Date(CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at);
const GRACE_END = new Date(CURRENT_QUEST_SCORE_SCOPE.arrival_grace_end_at);
const RUN_AT = new Date(WINDOW_END.getTime() + 60_000);
const CURSOR = new Types.ObjectId('000000000000000000000001');
const HIGH_WATER = new Types.ObjectId('00000000000000000000000f');

function queryStub<T>(value: T): QueryStub {
  const query = {} as QueryStub;
  query.sort = jest.fn(() => query);
  query.limit = jest.fn(() => query);
  query.select = jest.fn(() => query);
  query.lean = jest.fn().mockResolvedValue(value);
  return query;
}

function setEnabledEnv(mode: 'shadow' | 'live' = 'shadow'): void {
  process.env.QUEST_PROVISIONAL_SCORE_MODE = mode;
  process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'true';
  process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS =
    CURRENT_QUEST_SCORE_SCOPE.quest_id;
}

function makeHarness(input?: {
  quest?: unknown;
  lease?: Record<string, unknown> | null;
  leaseError?: unknown;
  tail?: unknown;
  conversions?: Array<{ _id: Types.ObjectId; conversion_id: number }>;
  syncError?: unknown;
}) {
  const questQuery = queryStub(
    input?.quest === undefined ? { _id: 1 } : input.quest,
  );
  const tailQuery = queryStub(
    input?.tail === undefined
      ? { _id: HIGH_WATER, conversion_id: 999 }
      : input.tail,
  );
  const conversionsQuery = queryStub(input?.conversions ?? []);
  const questModel = {
    findOne: jest.fn(() => questQuery),
  };
  const conversionModel = {
    findOne: jest.fn(() => tailQuery),
    find: jest.fn(() => conversionsQuery),
  };
  const leaseModel = {
    findOneAndUpdate: jest.fn(
      async (_filter: unknown, update: { $set: { owner_token: string } }) => {
        if (input?.leaseError) throw input.leaseError;
        if (input?.lease === null) return null;
        return {
          ...(input?.lease ?? {}),
          owner_token: update.$set.owner_token,
        };
      },
    ),
    updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
  };
  const jobService = {
    syncConversionByConversionId: input?.syncError
      ? jest.fn().mockRejectedValue(input.syncError)
      : jest.fn().mockResolvedValue({ fetched: 1 }),
  };
  const service = new QuestProvisionalScoreReconciliationService(
    questModel as never,
    conversionModel as never,
    leaseModel as never,
    jobService as never,
    new MongoQuestProvisionalScoreReconciliationAdapter(leaseModel as never),
  );
  return {
    service,
    questModel,
    conversionModel,
    leaseModel,
    jobService,
    questQuery,
    tailQuery,
    conversionsQuery,
  };
}

describe('QuestProvisionalScoreReconciliationService', () => {
  const originalEnv = {
    mode: process.env.QUEST_PROVISIONAL_SCORE_MODE,
    consumer: process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED,
    questIds: process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS,
    reconciliation: process.env.INVOLVE_RECONCILIATION_ENABLED,
  };

  // #5211: the partner re-read switch stops this re-read too, so every test
  // starts with it unset (on).
  beforeEach(() => {
    delete process.env.INVOLVE_RECONCILIATION_ENABLED;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    if (originalEnv.reconciliation === undefined) {
      delete process.env.INVOLVE_RECONCILIATION_ENABLED;
    } else {
      process.env.INVOLVE_RECONCILIATION_ENABLED = originalEnv.reconciliation;
    }
    if (originalEnv.mode === undefined) {
      delete process.env.QUEST_PROVISIONAL_SCORE_MODE;
    } else {
      process.env.QUEST_PROVISIONAL_SCORE_MODE = originalEnv.mode;
    }
    if (originalEnv.consumer === undefined) {
      delete process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED;
    } else {
      process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED =
        originalEnv.consumer;
    }
    if (originalEnv.questIds === undefined) {
      delete process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS;
    } else {
      process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = originalEnv.questIds;
    }
  });

  it.each([
    {
      name: 'mode is off',
      configure: () => {
        setEnabledEnv();
        process.env.QUEST_PROVISIONAL_SCORE_MODE = 'off';
      },
      now: RUN_AT,
    },
    {
      name: 'consumer is disabled',
      configure: () => {
        setEnabledEnv();
        process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'false';
      },
      now: RUN_AT,
    },
    {
      name: 'Quest is not allowlisted',
      configure: () => {
        setEnabledEnv();
        process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = '';
      },
      now: RUN_AT,
    },
    {
      name: 'grace has not started',
      configure: () => setEnabledEnv(),
      now: new Date(WINDOW_END.getTime() - 1),
    },
    {
      name: 'grace end-exclusive boundary is reached',
      configure: () => setEnabledEnv(),
      now: GRACE_END,
    },
  ])('does no work when $name', async ({ configure, now }) => {
    configure();
    const harness = makeHarness();

    await expect(harness.service.reconcileOnce(now)).resolves.toBe(0);

    expect(harness.questModel.findOne).not.toHaveBeenCalled();
    expect(harness.leaseModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(
      harness.jobService.syncConversionByConversionId,
    ).not.toHaveBeenCalled();
  });

  it.each(['shadow', 'live'] as const)(
    'starts at the exact window-end boundary in %s mode',
    async (mode) => {
      setEnabledEnv(mode);
      const harness = makeHarness({ tail: null });

      await expect(harness.service.reconcileOnce(WINDOW_END)).resolves.toBe(0);

      expect(harness.questModel.findOne).toHaveBeenCalledTimes(1);
      expect(harness.leaseModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(harness.leaseModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          lease_key: 'quest-provisional-score:authoritative-reconciliation:v1',
        }),
        expect.objectContaining({
          $set: expect.objectContaining({
            last_reconciliation_at: WINDOW_END,
          }),
        }),
      );
    },
  );

  it('fails closed when the allowlisted Quest policy snapshot does not match', async () => {
    setEnabledEnv();
    const harness = makeHarness({ quest: null });

    await expect(harness.service.reconcileOnce(RUN_AT)).resolves.toBe(0);

    expect(harness.questModel.findOne).toHaveBeenCalledTimes(1);
    expect(harness.leaseModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(
      harness.jobService.syncConversionByConversionId,
    ).not.toHaveBeenCalled();
  });

  it('does no provider work when another replica owns the singleton lease', async () => {
    setEnabledEnv();
    const harness = makeHarness({ lease: null });

    await expect(harness.service.reconcileOnce(RUN_AT)).resolves.toBe(0);

    expect(harness.leaseModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        lease_key: 'quest-provisional-score:authoritative-reconciliation:v1',
        $and: expect.any(Array),
      }),
      expect.any(Object),
      { upsert: true, returnDocument: 'after' },
    );
    expect(harness.conversionModel.findOne).not.toHaveBeenCalled();
    expect(
      harness.jobService.syncConversionByConversionId,
    ).not.toHaveBeenCalled();
  });

  it('treats a duplicate-key lease race as a clean losing replica', async () => {
    setEnabledEnv();
    const harness = makeHarness({ leaseError: { code: 11000 } });

    await expect(harness.service.reconcileOnce(RUN_AT)).resolves.toBe(0);

    expect(harness.conversionModel.findOne).not.toHaveBeenCalled();
    expect(
      harness.jobService.syncConversionByConversionId,
    ).not.toHaveBeenCalled();
  });

  it('does no provider work after losing the owner-token renewal fence', async () => {
    setEnabledEnv();
    const harness = makeHarness({
      lease: { reconciliation_high_water_id: HIGH_WATER },
      conversions: [
        {
          _id: new Types.ObjectId('000000000000000000000002'),
          conversion_id: 92,
        },
      ],
    });
    harness.leaseModel.updateOne.mockResolvedValueOnce({ matchedCount: 0 });

    await expect(harness.service.reconcileOnce(RUN_AT)).resolves.toBe(0);

    expect(harness.leaseModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        lease_key: 'quest-provisional-score:authoritative-reconciliation:v1',
        owner_token: expect.any(String),
        expires_at: { $gt: RUN_AT },
      }),
      expect.any(Object),
    );
    expect(
      harness.jobService.syncConversionByConversionId,
    ).not.toHaveBeenCalled();
  });

  it('captures a high-water snapshot and checkpoints exact IDs sequentially', async () => {
    setEnabledEnv();
    const first = {
      _id: new Types.ObjectId('000000000000000000000002'),
      conversion_id: 102,
    };
    const second = {
      _id: new Types.ObjectId('000000000000000000000003'),
      conversion_id: 103,
    };
    const harness = makeHarness({
      tail: { _id: HIGH_WATER, conversion_id: 999 },
      conversions: [first, second],
    });

    await expect(harness.service.reconcileOnce(RUN_AT)).resolves.toBe(2);

    expect(
      harness.jobService.syncConversionByConversionId,
    ).toHaveBeenNthCalledWith(1, '102');
    expect(
      harness.jobService.syncConversionByConversionId,
    ).toHaveBeenNthCalledWith(2, '103');
    const updates = harness.leaseModel.updateOne.mock.calls.map(
      (call) => call[1] as Record<string, Record<string, unknown>>,
    );
    expect(
      updates.some(
        (update) =>
          String(update.$set?.reconciliation_high_water_id) ===
          String(HIGH_WATER),
      ),
    ).toBe(true);
    expect(
      updates
        .map((update) => update.$set?.reconciliation_cursor_id)
        .filter(Boolean)
        .map(String),
    ).toEqual([String(first._id), String(second._id)]);
    expect(
      updates.some(
        (update) =>
          update.$unset?.reconciliation_high_water_id === 1 &&
          update.$unset?.reconciliation_cursor_id === 1,
      ),
    ).toBe(true);
  });

  it('resumes strictly after the persisted cursor and never crosses high-water', async () => {
    setEnabledEnv();
    const row = {
      _id: new Types.ObjectId('000000000000000000000002'),
      conversion_id: 202,
    };
    const harness = makeHarness({
      lease: {
        reconciliation_cursor_id: CURSOR,
        reconciliation_high_water_id: HIGH_WATER,
      },
      conversions: [row],
    });

    await expect(harness.service.reconcileOnce(RUN_AT)).resolves.toBe(1);

    expect(harness.conversionModel.findOne).not.toHaveBeenCalled();
    expect(harness.conversionModel.find).toHaveBeenCalledWith(
      expect.objectContaining({
        conversion_status: {
          $in: expect.arrayContaining(['pending', 'yet_to_consume']),
        },
        _id: { $gt: CURSOR, $lte: HIGH_WATER },
      }),
    );
    expect(
      harness.jobService.syncConversionByConversionId,
    ).toHaveBeenCalledWith('202');
  });

  it('stops at ten sequential pulls and persists the cursor for the next tick', async () => {
    setEnabledEnv();
    const conversions = Array.from({ length: 10 }, (_, index) => ({
      _id: new Types.ObjectId((index + 1).toString(16).padStart(24, '0')),
      conversion_id: 300 + index,
    }));
    const harness = makeHarness({
      tail: { _id: HIGH_WATER, conversion_id: 999 },
      conversions,
    });

    await expect(harness.service.reconcileOnce(RUN_AT)).resolves.toBe(10);

    expect(
      harness.jobService.syncConversionByConversionId,
    ).toHaveBeenCalledTimes(10);
    const finalCall =
      harness.leaseModel.updateOne.mock.calls[
        harness.leaseModel.updateOne.mock.calls.length - 1
      ];
    const finalUpdate = finalCall?.[1] as {
      $set?: Record<string, unknown>;
      $unset?: Record<string, unknown>;
    };
    expect(finalUpdate.$set?.expires_at).toEqual(RUN_AT);
    expect(finalUpdate.$unset?.reconciliation_high_water_id).toBeUndefined();
  });

  it('honors sanitized 429 Retry-After, keeps the cursor, and persists backoff', async () => {
    setEnabledEnv();
    const first = {
      _id: new Types.ObjectId('000000000000000000000002'),
      conversion_id: 402,
    };
    const second = {
      _id: new Types.ObjectId('000000000000000000000003'),
      conversion_id: 403,
    };
    const harness = makeHarness({
      lease: {
        reconciliation_cursor_id: CURSOR,
        reconciliation_high_water_id: HIGH_WATER,
        backoff_attempts: 0,
      },
      conversions: [first, second],
      syncError: {
        code: 'INVOLVE_CONVERSION_SYNC_RATE_LIMITED',
        statusCode: 429,
        retryAfterMs: 120_000,
      },
    });

    await expect(harness.service.reconcileOnce(RUN_AT)).resolves.toBe(0);

    expect(
      harness.jobService.syncConversionByConversionId,
    ).toHaveBeenCalledTimes(1);
    const failureCall =
      harness.leaseModel.updateOne.mock.calls[
        harness.leaseModel.updateOne.mock.calls.length - 1
      ];
    const failureUpdate = failureCall?.[1] as {
      $set: Record<string, unknown>;
    };
    expect(failureUpdate.$set).toEqual(
      expect.objectContaining({
        expires_at: RUN_AT,
        backoff_until: new Date(RUN_AT.getTime() + 120_000),
        backoff_attempts: 1,
        last_error_code: 'provider_rate_limited',
      }),
    );
    const cursorWrites = harness.leaseModel.updateOne.mock.calls.filter(
      (call) =>
        (
          call[1] as {
            $set?: { reconciliation_cursor_id?: Types.ObjectId };
          }
        ).$set?.reconciliation_cursor_id,
    );
    expect(cursorWrites).toHaveLength(0);
  });

  it('parses Retry-After headers when an upstream error preserves Axios metadata', async () => {
    setEnabledEnv();
    const harness = makeHarness({
      lease: { reconciliation_high_water_id: HIGH_WATER },
      conversions: [
        {
          _id: new Types.ObjectId('000000000000000000000002'),
          conversion_id: 502,
        },
      ],
      syncError: {
        response: {
          status: 429,
          headers: { 'retry-after': '90' },
        },
      },
    });

    await expect(harness.service.reconcileOnce(RUN_AT)).resolves.toBe(0);

    const failureCall =
      harness.leaseModel.updateOne.mock.calls[
        harness.leaseModel.updateOne.mock.calls.length - 1
      ];
    const failureUpdate = failureCall?.[1] as {
      $set: Record<string, unknown>;
    };
    expect(failureUpdate.$set.backoff_until).toEqual(
      new Date(RUN_AT.getTime() + 90_000),
    );
    expect(failureUpdate.$set.last_error_code).toBe('provider_rate_limited');
  });

  it('fails closed without advancing when an exact-ID pull is not unique', async () => {
    setEnabledEnv();
    const harness = makeHarness({
      lease: { reconciliation_high_water_id: HIGH_WATER },
      conversions: [
        {
          _id: new Types.ObjectId('000000000000000000000002'),
          conversion_id: 602,
        },
      ],
    });
    harness.jobService.syncConversionByConversionId.mockResolvedValue({
      fetched: 0,
    });

    await expect(harness.service.reconcileOnce(RUN_AT)).resolves.toBe(0);

    const failureCall =
      harness.leaseModel.updateOne.mock.calls[
        harness.leaseModel.updateOne.mock.calls.length - 1
      ];
    expect(failureCall?.[1]).toEqual(
      expect.objectContaining({
        $set: expect.objectContaining({
          last_error_code: 'authoritative_sync_failed',
          backoff_attempts: 1,
        }),
      }),
    );
    expect(
      harness.leaseModel.updateOne.mock.calls.some((call) =>
        Boolean(
          (
            call[1] as {
              $set?: { reconciliation_cursor_id?: Types.ObjectId };
            }
          ).$set?.reconciliation_cursor_id,
        ),
      ),
    ).toBe(false);
  });

  it('keeps high-water and marks the cycle incomplete when grace closes mid-batch', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(GRACE_END.getTime() - 1));
    setEnabledEnv();
    const harness = makeHarness({
      conversions: [
        {
          _id: new Types.ObjectId('000000000000000000000002'),
          conversion_id: 702,
        },
        {
          _id: new Types.ObjectId('000000000000000000000003'),
          conversion_id: 703,
        },
      ],
    });
    harness.jobService.syncConversionByConversionId.mockImplementation(
      async () => {
        jest.setSystemTime(GRACE_END);
        return { fetched: 1 };
      },
    );

    await expect(harness.service.reconcileOnce()).resolves.toBe(1);

    expect(
      harness.jobService.syncConversionByConversionId,
    ).toHaveBeenCalledTimes(1);
    const finalCall =
      harness.leaseModel.updateOne.mock.calls[
        harness.leaseModel.updateOne.mock.calls.length - 1
      ];
    expect(finalCall?.[1]).toEqual({
      $set: {
        expires_at: GRACE_END,
        last_error_code: 'grace_closed_incomplete',
      },
    });
    expect(
      harness.leaseModel.updateOne.mock.calls.some(
        (call) =>
          (
            call[1] as {
              $unset?: { reconciliation_high_water_id?: number };
            }
          ).$unset?.reconciliation_high_water_id === 1,
      ),
    ).toBe(false);
  });

  it('does not mark a cycle complete when its final provider call crosses grace', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(GRACE_END.getTime() - 1));
    setEnabledEnv();
    const harness = makeHarness({
      conversions: [
        {
          _id: new Types.ObjectId('000000000000000000000002'),
          conversion_id: 802,
        },
      ],
    });
    harness.jobService.syncConversionByConversionId.mockImplementation(
      async () => {
        jest.setSystemTime(GRACE_END);
        return { fetched: 1 };
      },
    );

    await expect(harness.service.reconcileOnce()).resolves.toBe(1);

    const finalCall =
      harness.leaseModel.updateOne.mock.calls[
        harness.leaseModel.updateOne.mock.calls.length - 1
      ];
    expect(finalCall?.[1]).toEqual({
      $set: {
        expires_at: GRACE_END,
        last_error_code: 'grace_closed_incomplete',
      },
    });
    expect(
      harness.leaseModel.updateOne.mock.calls.some(
        (call) =>
          (
            call[1] as {
              $unset?: { reconciliation_high_water_id?: number };
            }
          ).$unset?.reconciliation_high_water_id === 1,
      ),
    ).toBe(false);
  });

  it('pre-marks an unfinished cycle when backoff cannot guarantee another grace tick', async () => {
    const nearGrace = new Date(GRACE_END.getTime() - 45_000);
    setEnabledEnv();
    const harness = makeHarness({
      lease: { reconciliation_high_water_id: HIGH_WATER },
      conversions: [
        {
          _id: new Types.ObjectId('000000000000000000000002'),
          conversion_id: 902,
        },
      ],
      syncError: {
        code: 'INVOLVE_CONVERSION_SYNC_RATE_LIMITED',
        statusCode: 429,
        retryAfterMs: 30_000,
      },
    });

    await expect(harness.service.reconcileOnce(nearGrace)).resolves.toBe(0);

    const finalCall =
      harness.leaseModel.updateOne.mock.calls[
        harness.leaseModel.updateOne.mock.calls.length - 1
      ];
    expect(finalCall?.[1]).toEqual(
      expect.objectContaining({
        $set: expect.objectContaining({
          backoff_until: new Date(nearGrace.getTime() + 30_000),
          last_error_code: 'grace_closed_incomplete',
        }),
      }),
    );
  });

  // #5211 (founder, 4 Nov 2026: "Yes, obey the switch"): one switch stops
  // every partner re-read, this one too, on top of its own two switches.
  describe('and the partner re-read switch INVOLVE_RECONCILIATION_ENABLED (#5211)', () => {
    const SKIPPED =
      'quest_provisional_score_authoritative_reconciliation_skipped reason=involve_reconciliation_disabled';
    const SAVED_LEASE = {
      reconciliation_cursor_id: CURSOR,
      reconciliation_high_water_id: HIGH_WATER,
    };
    const ROWS = [
      {
        _id: new Types.ObjectId('000000000000000000000002'),
        conversion_id: 1102,
      },
      {
        _id: new Types.ObjectId('000000000000000000000003'),
        conversion_id: 1103,
      },
    ];
    let warn: jest.SpyInstance;

    beforeEach(() => {
      warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
    });

    it('switched off > then a tick its own switches would run reads nothing, writes nothing, calls Involve for nothing and logs one line with no member data', async () => {
      setEnabledEnv();
      process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
      const harness = makeHarness({ lease: SAVED_LEASE, conversions: ROWS });

      await expect(harness.service.reconcileOnce(RUN_AT)).resolves.toBe(0);

      expect(harness.questModel.findOne).not.toHaveBeenCalled();
      expect(harness.leaseModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(harness.leaseModel.updateOne).not.toHaveBeenCalled();
      expect(harness.conversionModel.findOne).not.toHaveBeenCalled();
      expect(harness.conversionModel.find).not.toHaveBeenCalled();
      expect(
        harness.jobService.syncConversionByConversionId,
      ).not.toHaveBeenCalled();
      expect(warn.mock.calls).toEqual([[SKIPPED]]);
    });

    it.each([
      {
        name: 'its mode is off',
        configure: () => {
          setEnabledEnv();
          process.env.QUEST_PROVISIONAL_SCORE_MODE = 'off';
        },
        now: RUN_AT,
      },
      {
        name: 'its consumer is disabled',
        configure: () => {
          setEnabledEnv();
          process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'false';
        },
        now: RUN_AT,
      },
      {
        name: 'the Quest is not allowlisted',
        configure: () => {
          setEnabledEnv();
          process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = '';
        },
        now: RUN_AT,
      },
      {
        name: 'grace has not started',
        configure: () => setEnabledEnv(),
        now: new Date(WINDOW_END.getTime() - 1),
      },
      {
        name: 'grace has ended',
        configure: () => setEnabledEnv(),
        now: GRACE_END,
      },
    ])(
      'switched off while $name > then the tick logs nothing, since its own checks come first',
      async ({ configure, now }) => {
        configure();
        process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
        const harness = makeHarness();

        await expect(harness.service.reconcileOnce(now)).resolves.toBe(0);

        expect(harness.questModel.findOne).not.toHaveBeenCalled();
        expect(warn).not.toHaveBeenCalled();
      },
    );

    it('flipped between ticks > then each tick reads it afresh, and the first tick back on carries on from the saved cursor with one batch of at most 10, making up nothing', async () => {
      setEnabledEnv();
      const harness = makeHarness({ lease: SAVED_LEASE, conversions: ROWS });
      const tick = (minutes: number) =>
        harness.service.reconcileOnce(
          new Date(RUN_AT.getTime() + minutes * 60_000),
        );

      process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
      await expect(tick(0)).resolves.toBe(0);
      await expect(tick(1)).resolves.toBe(0);
      expect(harness.leaseModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(
        harness.jobService.syncConversionByConversionId,
      ).not.toHaveBeenCalled();

      delete process.env.INVOLVE_RECONCILIATION_ENABLED;
      await expect(tick(2)).resolves.toBe(2);
      expect(harness.leaseModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(harness.conversionModel.find).toHaveBeenCalledTimes(1);
      expect(harness.conversionModel.find).toHaveBeenCalledWith(
        expect.objectContaining({ _id: { $gt: CURSOR, $lte: HIGH_WATER } }),
      );
      expect(harness.conversionsQuery.limit).toHaveBeenCalledWith(10);
      expect(
        harness.jobService.syncConversionByConversionId.mock.calls,
      ).toEqual([['1102'], ['1103']]);

      process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
      await expect(tick(3)).resolves.toBe(0);
      expect(
        harness.jobService.syncConversionByConversionId,
      ).toHaveBeenCalledTimes(2);
      expect(warn.mock.calls).toEqual([[SKIPPED], [SKIPPED], [SKIPPED]]);
    });

    it.each(['true', '1', '0', '', 'False', 'FALSE', ' false'])(
      'set to %p > then the tick still runs, since only the exact word false stops it',
      async (value) => {
        setEnabledEnv();
        process.env.INVOLVE_RECONCILIATION_ENABLED = value;
        const harness = makeHarness({
          lease: SAVED_LEASE,
          conversions: [ROWS[0]],
        });

        await expect(harness.service.reconcileOnce(RUN_AT)).resolves.toBe(1);

        expect(
          harness.jobService.syncConversionByConversionId,
        ).toHaveBeenCalledWith('1102');
        expect(warn).not.toHaveBeenCalled();
      },
    );
  });
});
