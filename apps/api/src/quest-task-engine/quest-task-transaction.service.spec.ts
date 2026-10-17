import { QUEST_TASK_V2_REQUIRED_INDEXES } from './quest-task-index.contract';
import { QuestTaskTransactionService } from './quest-task-transaction.service';

describe('QuestTaskTransactionService', () => {
  const originalEnv = process.env;

  afterEach(() => {
    process.env = originalEnv;
    jest.restoreAllMocks();
  });

  function connection(
    hello: Record<string, unknown>,
    mutateIndexes?: (
      indexes: Map<string, Array<Record<string, unknown>>>,
    ) => void,
  ) {
    const indexes = new Map<string, Array<Record<string, unknown>>>();
    for (const required of QUEST_TASK_V2_REQUIRED_INDEXES) {
      const entries = indexes.get(required.collection) ?? [];
      entries.push({
        name: required.name,
        key: required.key,
        ...(required.unique ? { unique: true } : {}),
        ...(required.partialFilterExpression
          ? { partialFilterExpression: required.partialFilterExpression }
          : {}),
      });
      indexes.set(required.collection, entries);
    }
    mutateIndexes?.(indexes);
    const fenceUpdate = jest
      .fn()
      .mockResolvedValue({ matchedCount: 1, upsertedCount: 0 });
    const fenceFindOne = jest.fn().mockResolvedValue({
      _id: 'task-v2-source-config-v1',
      fence_key: 'task-v2-source-config-v1',
      revision: 0,
    });
    const indexRead = jest.fn().mockImplementation(async (name: string) => {
      if (!indexes.has(name)) {
        throw {
          name: 'MongoServerError',
          code: 26,
          codeName: 'NamespaceNotFound',
        };
      }
      return indexes.get(name)!;
    });
    const value = {
      db: {
        admin: () => ({ command: jest.fn().mockResolvedValue(hello) }),
        collection: (name: string) => ({
          indexes: jest.fn().mockImplementation(() => indexRead(name)),
          findOne:
            name === 'quest_source_config_fence'
              ? fenceFindOne
              : jest.fn().mockResolvedValue(null),
          updateOne:
            name === 'quest_source_config_fence' ? fenceUpdate : jest.fn(),
        }),
      },
    };
    return { value, indexes, fenceUpdate, fenceFindOne, indexRead };
  }

  it('keeps task-v2 disabled unless explicitly true', () => {
    process.env = { ...originalEnv };
    delete process.env.QUEST_TASK_V2_ENABLED;
    const service = new QuestTaskTransactionService({} as never);
    expect(service.enabled).toBe(false);
  });

  it('requires durable journaling while disabled once the rollout fence exists', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'false' };
    const fixture = connection({
      setName: 'rs0',
      logicalSessionTimeoutMinutes: 30,
    });
    const service = new QuestTaskTransactionService(fixture.value as never);

    await expect(service.durableJournalRequired()).resolves.toBe(true);
  });

  it('keeps pre-migration flag-off environments on the legacy journal path', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'false' };
    const fixture = connection(
      { logicalSessionTimeoutMinutes: 30 },
      (indexes) => {
        indexes.clear();
      },
    );
    fixture.fenceFindOne.mockResolvedValue(null);
    const service = new QuestTaskTransactionService(fixture.value as never);

    await expect(service.durableJournalRequired()).resolves.toBe(false);
  });

  it('keeps a baseline-only flag-off database on the legacy journal path', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'false' };
    const fixture = connection(
      { logicalSessionTimeoutMinutes: 30 },
      (indexes) => {
        indexes.clear();
        indexes.set('conversions', [
          { name: '_id_', key: { _id: 1 } },
          { name: 'conversion_id_1', key: { conversion_id: 1 } },
        ]);
        indexes.set('points', [
          { name: '_id_', key: { _id: 1 } },
          {
            name: 'uniq_point_idempotency_key',
            key: { idempotency_key: 1 },
            unique: true,
            partialFilterExpression: {
              idempotency_key: { $type: 'string', $gt: '' },
            },
          },
        ]);
      },
    );
    fixture.fenceFindOne.mockResolvedValue(null);
    const service = new QuestTaskTransactionService(fixture.value as never);

    await expect(service.durableJournalRequired()).resolves.toBe(false);
  });

  it('fails closed when the reconciliation-owned point index has the wrong options', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'false' };
    const fixture = connection(
      { logicalSessionTimeoutMinutes: 30 },
      (indexes) => {
        indexes.clear();
        indexes.set('conversions', [
          { name: '_id_', key: { _id: 1 } },
          { name: 'conversion_id_1', key: { conversion_id: 1 } },
        ]);
        indexes.set('points', [
          { name: '_id_', key: { _id: 1 } },
          {
            name: 'uniq_point_idempotency_key',
            key: { idempotency_key: 1 },
            unique: false,
            partialFilterExpression: {
              idempotency_key: { $type: 'string', $gt: '' },
            },
          },
        ]);
      },
    );
    fixture.fenceFindOne.mockResolvedValue(null);
    const service = new QuestTaskTransactionService(fixture.value as never);

    await expect(service.durableJournalRequired()).rejects.toEqual(
      expect.objectContaining({
        message: expect.stringContaining(
          'canonical source/config fence is missing',
        ),
      }),
    );
  });

  it('fails closed for a wrong-option task-v2 index artifact without a fence', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'false' };
    const fixture = connection(
      { logicalSessionTimeoutMinutes: 30 },
      (indexes) => {
        indexes.clear();
        indexes.set('quest_outbox', [
          { name: '_id_', key: { _id: 1 } },
          {
            name: 'uniq_quest_outbox_source_event',
            key: { source_type: 1, source_event_id: 1 },
            unique: false,
          },
        ]);
      },
    );
    fixture.fenceFindOne.mockResolvedValue(null);
    const service = new QuestTaskTransactionService(fixture.value as never);

    await expect(service.durableJournalRequired()).rejects.toEqual(
      expect.objectContaining({
        message: expect.stringContaining(
          'canonical source/config fence is missing',
        ),
      }),
    );
  });

  it('keeps the legacy path when a quest collection exists with only _id_ (#1874)', async () => {
    // Production 2026-08-17: the 5th unmatched_attribution release wrote
    // quest_conversion_quarantine via the legacy path. Mongoose created the
    // collection with only `_id_`. The next 51 releases then 503'd because
    // collection existence was treated as "task-v2 preparation".
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'false' };
    const fixture = connection(
      { logicalSessionTimeoutMinutes: 30 },
      (indexes) => {
        indexes.clear();
        indexes.set('conversions', [
          { name: '_id_', key: { _id: 1 } },
          { name: 'conversion_id_1', key: { conversion_id: 1 } },
        ]);
        indexes.set('points', [
          { name: '_id_', key: { _id: 1 } },
          {
            name: 'uniq_point_idempotency_key',
            key: { idempotency_key: 1 },
            unique: true,
            partialFilterExpression: {
              idempotency_key: { $type: 'string', $gt: '' },
            },
          },
        ]);
        indexes.set('quest_conversion_quarantine', [
          { name: '_id_', key: { _id: 1 } },
        ]);
      },
    );
    fixture.fenceFindOne.mockResolvedValue(null);
    const service = new QuestTaskTransactionService(fixture.value as never);

    await expect(service.durableJournalRequired()).resolves.toBe(false);
  });

  it('keeps the legacy path when an unrelated task-v2 collection exists with only _id_', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'false' };
    const fixture = connection(
      { logicalSessionTimeoutMinutes: 30 },
      (indexes) => {
        indexes.clear();
        indexes.set('quest_task_progress', [{ name: '_id_', key: { _id: 1 } }]);
      },
    );
    fixture.fenceFindOne.mockResolvedValue(null);
    const service = new QuestTaskTransactionService(fixture.value as never);

    await expect(service.durableJournalRequired()).resolves.toBe(false);
  });

  it('fails closed when the canonical fence was deleted after task-v2 preparation', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'false' };
    const fixture = connection({
      setName: 'rs0',
      logicalSessionTimeoutMinutes: 30,
    });
    fixture.fenceFindOne.mockResolvedValue(null);
    const service = new QuestTaskTransactionService(fixture.value as never);

    await expect(service.durableJournalRequired()).rejects.toEqual(
      expect.objectContaining({
        message: expect.stringContaining(
          'canonical source/config fence is missing',
        ),
      }),
    );
  });

  it('fails closed when the canonical fence has the wrong key', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'false' };
    const fixture = connection({ logicalSessionTimeoutMinutes: 30 });
    fixture.fenceFindOne.mockResolvedValue({
      _id: 'task-v2-source-config-v1',
      fence_key: 'wrong-fence-key',
      revision: 0,
    });
    const service = new QuestTaskTransactionService(fixture.value as never);

    await expect(service.durableJournalRequired()).rejects.toEqual(
      expect.objectContaining({
        message: expect.stringContaining(
          'canonical source/config fence is malformed',
        ),
      }),
    );
  });

  it('fails closed when disabled-period journal readiness cannot be read', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'false' };
    const fixture = connection({ logicalSessionTimeoutMinutes: 30 });
    fixture.fenceFindOne.mockRejectedValue(new Error('mongo unavailable'));
    const service = new QuestTaskTransactionService(fixture.value as never);

    await expect(service.durableJournalRequired()).rejects.toEqual(
      expect.objectContaining({
        message: expect.stringContaining('could not be verified'),
      }),
    );
  });

  it('keeps an untouched flag-off database on the legacy path when Mongo reports NamespaceNotFound indexes', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'false' };
    const fixture = connection({ logicalSessionTimeoutMinutes: 30 });
    fixture.fenceFindOne.mockResolvedValue(null);
    fixture.indexRead.mockRejectedValue({
      name: 'MongoServerError',
      code: 26,
      codeName: 'NamespaceNotFound',
    });
    const service = new QuestTaskTransactionService(fixture.value as never);

    await expect(service.durableJournalRequired()).resolves.toBe(false);
  });

  it('fails closed when the canonical fence is missing its revision', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'false' };
    const fixture = connection({ logicalSessionTimeoutMinutes: 30 });
    fixture.fenceFindOne.mockResolvedValue({
      _id: 'task-v2-source-config-v1',
      fence_key: 'task-v2-source-config-v1',
    });
    const service = new QuestTaskTransactionService(fixture.value as never);

    await expect(service.durableJournalRequired()).rejects.toEqual(
      expect.objectContaining({
        message: expect.stringContaining(
          'canonical source/config fence is malformed',
        ),
      }),
    );
  });

  it('validates the existing canonical fence before enabled mode requires durable journaling', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
    const fixture = connection({
      setName: 'rs0',
      logicalSessionTimeoutMinutes: 30,
    });
    fixture.fenceFindOne.mockResolvedValue({
      _id: 'task-v2-source-config-v1',
      fence_key: 'task-v2-source-config-v1',
      revision: -1,
    });
    const service = new QuestTaskTransactionService(fixture.value as never);

    await expect(service.durableJournalRequired()).rejects.toEqual(
      expect.objectContaining({
        message: expect.stringContaining(
          'canonical source/config fence is malformed',
        ),
      }),
    );
    expect(fixture.fenceUpdate).not.toHaveBeenCalled();
  });

  it.each([
    [{ setName: 'rs0', logicalSessionTimeoutMinutes: 30 }, 'replica-set'],
    [{ msg: 'isdbgrid', logicalSessionTimeoutMinutes: 30 }, 'mongos'],
  ])('accepts transaction-capable topology %j', async (hello, topology) => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
    const service = new QuestTaskTransactionService(
      connection(hello).value as never,
    );

    await expect(service.assertReady()).resolves.toMatchObject({
      supported: true,
      topology,
      logical_sessions: true,
    });
  });

  it.each([
    [{ logicalSessionTimeoutMinutes: 30 }, 'standalone'],
    [{ setName: 'rs0' }, 'logical sessions'],
  ])(
    'rejects unsupported topology %j before source mutation',
    async (hello, reason) => {
      process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
      const service = new QuestTaskTransactionService({
        db: {
          admin: () => ({ command: jest.fn().mockResolvedValue(hello) }),
        },
      } as never);

      await expect(service.assertReady()).rejects.toEqual(
        expect.objectContaining({
          message: expect.stringContaining(reason),
        }),
      );
    },
  );

  it('blocks task-v2 before mutation until provider identity indexes are migrated', async () => {
    const fixture = connection(
      { setName: 'rs0', logicalSessionTimeoutMinutes: 30 },
      (indexes) =>
        indexes.set(
          'conversions',
          indexes
            .get('conversions')!
            .filter(
              (index) => index.name !== 'uniq_conversion_provider_identity',
            ),
        ),
    );
    const service = new QuestTaskTransactionService(fixture.value as never);

    await expect(service.assertReady()).rejects.toEqual(
      expect.objectContaining({
        message: expect.stringContaining(
          'conversions.uniq_conversion_provider_identity',
        ),
      }),
    );
    expect(fixture.fenceUpdate).not.toHaveBeenCalled();
  });

  it('blocks before canonical fence validation when an exact-once index has wrong options', async () => {
    const fixture = connection(
      { setName: 'rs0', logicalSessionTimeoutMinutes: 30 },
      (indexes) => {
        const point = indexes
          .get('points')!
          .find((index) => index.name === 'uniq_point_idempotency_key')!;
        point.partialFilterExpression = {
          idempotency_key: { $type: 'string' },
        };
      },
    );
    const service = new QuestTaskTransactionService(fixture.value as never);

    await expect(service.assertReady()).rejects.toEqual(
      expect.objectContaining({
        message: expect.stringContaining('points.uniq_point_idempotency_key'),
      }),
    );
    expect(fixture.fenceUpdate).not.toHaveBeenCalled();
  });

  it('re-verifies indexes once the readiness window passes and fails closed after drift', async () => {
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const fixture = connection({
      setName: 'rs0',
      logicalSessionTimeoutMinutes: 30,
    });
    const service = new QuestTaskTransactionService(fixture.value as never);
    await expect(service.assertReady()).resolves.toMatchObject({
      supported: true,
    });
    fixture.indexes.set(
      'quest_outbox',
      fixture.indexes
        .get('quest_outbox')!
        .filter((index) => index.name !== 'uniq_quest_outbox_source_event'),
    );

    nowSpy.mockReturnValue(1_000_000 + 30_000);
    await expect(service.assertReady()).rejects.toEqual(
      expect.objectContaining({
        message: expect.stringContaining(
          'quest_outbox.uniq_quest_outbox_source_event',
        ),
      }),
    );
    expect(fixture.fenceUpdate).not.toHaveBeenCalled();
  });

  it('fails closed when enabled readiness finds the canonical fence deleted after preparation', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const fixture = connection({
      setName: 'rs0',
      logicalSessionTimeoutMinutes: 30,
    });
    const service = new QuestTaskTransactionService(fixture.value as never);

    await expect(service.assertReady()).resolves.toMatchObject({
      supported: true,
    });
    fixture.fenceFindOne.mockResolvedValue(null);

    nowSpy.mockReturnValue(1_000_000 + 30_000);
    await expect(service.assertReady()).rejects.toEqual(
      expect.objectContaining({
        message: expect.stringContaining(
          'canonical source/config fence is missing',
        ),
      }),
    );
    expect(fixture.fenceUpdate).not.toHaveBeenCalled();
  });
});

// The outbox drain calls assertReady up to 20 times a second and every
// conversion ingest calls it once. Each check is a `hello`, one listIndexes
// per task-v2 collection and a fence read, so a verified result is reused for
// 30 s. Failures are never reused: a blocked environment recovers on the next
// call after it is fixed.
describe('QuestTaskTransactionService readiness memo', () => {
  function readyConnection() {
    const hello = jest
      .fn()
      .mockResolvedValue({ setName: 'rs0', logicalSessionTimeoutMinutes: 30 });
    const indexes = new Map<string, Array<Record<string, unknown>>>();
    for (const required of QUEST_TASK_V2_REQUIRED_INDEXES) {
      const entries = indexes.get(required.collection) ?? [];
      entries.push({
        name: required.name,
        key: required.key,
        ...(required.unique ? { unique: true } : {}),
        ...(required.partialFilterExpression
          ? { partialFilterExpression: required.partialFilterExpression }
          : {}),
      });
      indexes.set(required.collection, entries);
    }
    const indexRead = jest.fn(async (name: string) => indexes.get(name) ?? []);
    const fenceFindOne = jest.fn().mockResolvedValue({
      _id: 'task-v2-source-config-v1',
      fence_key: 'task-v2-source-config-v1',
      revision: 0,
    });
    const value = {
      db: {
        admin: () => ({ command: hello }),
        collection: (name: string) => ({
          indexes: () => indexRead(name),
          findOne:
            name === 'quest_source_config_fence'
              ? fenceFindOne
              : jest.fn().mockResolvedValue(null),
        }),
      },
    };
    return { value, hello, indexRead, fenceFindOne };
  }

  afterEach(() => jest.restoreAllMocks());

  it('given repeated checks within 30 s > then the database is asked once', async () => {
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const fixture = readyConnection();
    const service = new QuestTaskTransactionService(fixture.value as never);

    await service.assertReady();
    const indexReadsPerCheck = fixture.indexRead.mock.calls.length;
    expect(indexReadsPerCheck).toBeGreaterThan(0);

    nowSpy.mockReturnValue(1_000_000 + 29_999);
    await expect(service.assertReady()).resolves.toMatchObject({
      supported: true,
      topology: 'replica-set',
    });
    expect(fixture.hello).toHaveBeenCalledTimes(1);
    expect(fixture.indexRead).toHaveBeenCalledTimes(indexReadsPerCheck);
    expect(fixture.fenceFindOne).toHaveBeenCalledTimes(1);

    nowSpy.mockReturnValue(1_000_000 + 30_000);
    await service.assertReady();
    expect(fixture.hello).toHaveBeenCalledTimes(2);
    expect(fixture.indexRead).toHaveBeenCalledTimes(indexReadsPerCheck * 2);
  });

  it('given concurrent checks > then they share one in-flight verification', async () => {
    const fixture = readyConnection();
    const service = new QuestTaskTransactionService(fixture.value as never);

    const results = await Promise.all([
      service.assertReady(),
      service.assertReady(),
      service.assertEnabledAndReady().catch(() => 'disabled'),
      service.assertReady(),
    ]);

    expect(fixture.hello).toHaveBeenCalledTimes(1);
    expect(results[0]).toEqual(results[1]);
    expect(results[3]).toEqual(results[0]);
  });

  it('given a failed check > then it is not reused and the next call re-verifies', async () => {
    const fixture = readyConnection();
    fixture.fenceFindOne.mockResolvedValueOnce(null);
    const service = new QuestTaskTransactionService(fixture.value as never);

    await expect(service.assertReady()).rejects.toEqual(
      expect.objectContaining({
        message: expect.stringContaining(
          'canonical source/config fence is missing',
        ),
      }),
    );
    await expect(service.assertReady()).resolves.toMatchObject({
      supported: true,
    });
    expect(fixture.hello).toHaveBeenCalledTimes(2);
  });

  it('given a cached success > then assertEnabledAndReady still refuses while the flag is off', async () => {
    const originalFlag = process.env.QUEST_TASK_V2_ENABLED;
    const fixture = readyConnection();
    const service = new QuestTaskTransactionService(fixture.value as never);
    try {
      process.env.QUEST_TASK_V2_ENABLED = 'true';
      await expect(service.assertEnabledAndReady()).resolves.toMatchObject({
        supported: true,
      });
      process.env.QUEST_TASK_V2_ENABLED = 'false';
      await expect(service.assertEnabledAndReady()).rejects.toEqual(
        expect.objectContaining({
          message: expect.stringContaining('disabled by QUEST_TASK_V2_ENABLED'),
        }),
      );
    } finally {
      if (originalFlag === undefined) delete process.env.QUEST_TASK_V2_ENABLED;
      else process.env.QUEST_TASK_V2_ENABLED = originalFlag;
    }
  });
});

describe('QuestTaskTransactionService readiness memo, stuck check', () => {
  afterEach(() => jest.restoreAllMocks());

  it('given a check stuck for 10 s > then the next caller starts a fresh one instead of waiting', async () => {
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const service = new QuestTaskTransactionService({} as never);
    const verify = jest
      .spyOn(
        service as unknown as { verifyReady: () => Promise<unknown> },
        'verifyReady',
      )
      .mockReturnValueOnce(new Promise(() => undefined))
      .mockResolvedValueOnce({ supported: true });

    void service.assertReady();
    nowSpy.mockReturnValue(1_000_000 + 9_999);
    void service.assertReady();
    expect(verify).toHaveBeenCalledTimes(1);

    nowSpy.mockReturnValue(1_000_000 + 10_000);
    await expect(service.assertReady()).resolves.toEqual({ supported: true });
    expect(verify).toHaveBeenCalledTimes(2);
  });
});
