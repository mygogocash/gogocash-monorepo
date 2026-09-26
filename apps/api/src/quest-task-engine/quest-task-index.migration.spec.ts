import { QUEST_TASK_V2_REQUIRED_INDEXES } from './quest-task-index.contract';
import {
  migrateQuestTaskIndexes,
  migrateQuestTaskV2Preparation,
} from './quest-task-index.migration';

function database() {
  const indexes = new Map<string, Array<Record<string, unknown>>>();
  let fence: Record<string, unknown> | null = null;
  const createIndex = jest.fn(
    async (
      collection: string,
      key: Record<string, number>,
      options: Record<string, unknown>,
    ) => {
      const entries = indexes.get(collection) ?? [];
      entries.push({ key, ...options });
      indexes.set(collection, entries);
      return String(options.name);
    },
  );
  const fenceUpdate = jest.fn().mockImplementation(async (_filter, update) => {
    if (!fence) {
      fence = update.$setOnInsert;
      return { matchedCount: 0, upsertedCount: 1 };
    }
    return { matchedCount: 1, upsertedCount: 0 };
  });
  const value = {
    collection: (name: string) => ({
      indexes: jest
        .fn()
        .mockImplementation(async () => indexes.get(name) ?? []),
      createIndex: jest
        .fn()
        .mockImplementation((key, options) => createIndex(name, key, options)),
      updateOne: fenceUpdate,
      findOne: jest.fn().mockImplementation(async () => fence),
    }),
  };
  return {
    value,
    indexes,
    createIndex,
    fenceUpdate,
    setFence(value: Record<string, unknown> | null) {
      fence = value;
    },
  };
}

describe('quest task-v2 index migration', () => {
  it('creates every exact identity index and seeds the canonical fence', async () => {
    const fixture = database();

    await expect(
      migrateQuestTaskIndexes(fixture.value as never, { apply: true }),
    ).resolves.toMatchObject({
      task_v2_indexes_ready: true,
      canonical_fence_ready: true,
      missing_task_v2_indexes: [],
      created_task_v2_indexes: QUEST_TASK_V2_REQUIRED_INDEXES.map(
        (index) => `${index.collection}.${index.name}`,
      ),
    });
    expect(fixture.createIndex).toHaveBeenCalledTimes(
      QUEST_TASK_V2_REQUIRED_INDEXES.length,
    );
  });

  it('dry-runs without writes and reports every missing identity index', async () => {
    const fixture = database();

    const report = await migrateQuestTaskIndexes(fixture.value as never, {
      apply: false,
    });

    expect(report.task_v2_indexes_ready).toBe(false);
    expect(report.missing_task_v2_indexes).toHaveLength(
      QUEST_TASK_V2_REQUIRED_INDEXES.length,
    );
    expect(fixture.createIndex).not.toHaveBeenCalled();
  });

  it('fails closed instead of replacing a same-name index with wrong options', async () => {
    const fixture = database();
    fixture.indexes.set('points', [
      {
        name: 'uniq_point_idempotency_key',
        key: { idempotency_key: 1 },
        unique: true,
        partialFilterExpression: { idempotency_key: { $type: 'string' } },
      },
    ]);

    await expect(
      migrateQuestTaskIndexes(fixture.value as never, { apply: true }),
    ).rejects.toThrow('exists with the wrong key or options');
    // points is the LAST contract entry: a midway throw would leave 18 task-v2
    // indexes and no fence, which 503s every sign-up and conversion ingest.
    expect(fixture.createIndex).not.toHaveBeenCalled();
    expect(fixture.fenceUpdate).not.toHaveBeenCalled();
  });

  it('refuses a same-key index under another name before creating any index', async () => {
    const fixture = database();
    fixture.indexes.set('points', [
      {
        name: 'idempotency_key_1',
        key: { idempotency_key: 1 },
        unique: true,
        partialFilterExpression: {
          idempotency_key: { $type: 'string', $gt: '' },
        },
      },
    ]);

    await expect(
      migrateQuestTaskIndexes(fixture.value as never, { apply: true }),
    ).rejects.toThrow('points.idempotency_key_1');
    expect(fixture.createIndex).not.toHaveBeenCalled();
    expect(fixture.fenceUpdate).not.toHaveBeenCalled();
  });

  it.each([-1, 1.5])(
    'rejects malformed canonical fence revision %p before applying index writes',
    async (revision) => {
      const fixture = database();
      fixture.setFence({
        _id: 'task-v2-source-config-v1',
        fence_key: 'task-v2-source-config-v1',
        revision,
      });

      await expect(
        migrateQuestTaskIndexes(fixture.value as never, { apply: true }),
      ).rejects.toThrow('canonical fence is malformed');
      expect(fixture.createIndex).not.toHaveBeenCalled();
      expect(fixture.fenceUpdate).not.toHaveBeenCalled();
    },
  );
});

type IndexRecord = Record<string, unknown> & {
  name: string;
  key: Record<string, number>;
};

const standaloneHello = {
  isWritablePrimary: true,
  logicalSessionTimeoutMinutes: 30,
};

function preparationDatabase(
  options: {
    hello?: Record<string, unknown>;
    indexes?: Record<string, IndexRecord[]>;
    duplicates?: Record<string, Array<Record<string, unknown>>>;
    fence?: Record<string, unknown> | null;
  } = {},
) {
  const indexes = new Map<string, IndexRecord[]>(
    Object.entries(options.indexes ?? {}),
  );
  const writes: string[] = [];
  const pipelines = new Map<string, unknown[][]>();
  let fence: Record<string, unknown> | null = options.fence ?? null;
  function makeCollection(name: string) {
    return {
      countDocuments: jest.fn(async () => 0),
      aggregate: jest.fn((pipeline: unknown[]) => {
        pipelines.set(name, [...(pipelines.get(name) ?? []), pipeline]);
        return { toArray: async () => options.duplicates?.[name] ?? [] };
      }),
      indexes: jest.fn(async () => indexes.get(name) ?? []),
      updateMany: jest.fn(async () => {
        writes.push(`${name}.updateMany`);
        return { modifiedCount: 0 };
      }),
      createIndex: jest.fn(
        async (key: Record<string, number>, opts: Record<string, unknown>) => {
          writes.push(`${name}.createIndex:${String(opts.name)}`);
          indexes.set(name, [
            ...(indexes.get(name) ?? []),
            { key, ...opts, name: String(opts.name) },
          ]);
          return String(opts.name);
        },
      ),
      dropIndex: jest.fn(async (indexName: string) => {
        writes.push(`${name}.dropIndex:${indexName}`);
        indexes.set(
          name,
          (indexes.get(name) ?? []).filter((index) => index.name !== indexName),
        );
      }),
      updateOne: jest.fn(
        async (
          _filter: unknown,
          update: { $setOnInsert: Record<string, unknown> },
        ) => {
          writes.push(`${name}.updateOne`);
          fence ??= update.$setOnInsert;
          return { matchedCount: 0, upsertedCount: 1 };
        },
      ),
      findOne: jest.fn(async () => fence),
    };
  }
  const collections = new Map<string, ReturnType<typeof makeCollection>>();
  const collection = (name: string) => {
    if (!collections.has(name)) collections.set(name, makeCollection(name));
    return collections.get(name)!;
  };
  const hello = jest.fn(
    async () =>
      options.hello ?? { setName: 'rs0', logicalSessionTimeoutMinutes: 30 },
  );
  return {
    db: { admin: () => ({ command: hello }), collection },
    hello,
    writes,
    pipelines,
    collection,
    expectNoWrites() {
      expect(writes).toEqual([]);
      for (const entry of collections.values()) {
        expect(entry.updateMany).not.toHaveBeenCalled();
        expect(entry.createIndex).not.toHaveBeenCalled();
        expect(entry.dropIndex).not.toHaveBeenCalled();
        expect(entry.updateOne).not.toHaveBeenCalled();
      }
    },
  };
}

const outboxDuplicate = {
  _id: { source_type: 'account_registration', source_event_id: 'user-1' },
  count: 2,
};
const pointsDuplicate = {
  _id: { idempotency_key: 'quest:1:user-1' },
  count: 2,
};

describe('task-v2 preparation preflight', () => {
  it('dry-run reports duplicate quest_outbox source events as a blocker without writing', async () => {
    const fixture = preparationDatabase({
      duplicates: { quest_outbox: [outboxDuplicate] },
    });

    const report = await migrateQuestTaskV2Preparation(fixture.db as never, {
      apply: false,
    });

    expect(report.unique_index_duplicates).toEqual([
      {
        index: 'quest_outbox.uniq_quest_outbox_source_event',
        key: { source_type: 1, source_event_id: 1 },
        duplicates: [outboxDuplicate],
      },
    ]);
    expect(report.blockers).toEqual([
      expect.stringContaining('quest_outbox.uniq_quest_outbox_source_event'),
    ]);
    expect(report.ready_to_apply).toBe(false);
    expect(report.migration_complete).toBe(false);
    // A unique index stores a missing field as null, so the scan coalesces
    // missing to null instead of grouping it apart.
    expect(fixture.pipelines.get('quest_outbox')).toEqual([
      [
        {
          $group: {
            _id: {
              source_type: { $ifNull: ['$source_type', null] },
              source_event_id: { $ifNull: ['$source_event_id', null] },
            },
            count: { $sum: 1 },
          },
        },
        { $match: { count: { $gt: 1 } } },
        { $limit: 26 },
      ],
    ]);
    fixture.expectNoWrites();
  });

  it('apply with duplicate quest_outbox source events performs no write at all', async () => {
    const fixture = preparationDatabase({
      duplicates: { quest_outbox: [outboxDuplicate] },
    });

    await expect(
      migrateQuestTaskV2Preparation(fixture.db as never, { apply: true }),
    ).rejects.toThrow('quest_outbox.uniq_quest_outbox_source_event');
    fixture.expectNoWrites();
  });

  it('a duplicate points.idempotency_key blocks apply before the first createIndex', async () => {
    const fixture = preparationDatabase({
      duplicates: { points: [pointsDuplicate] },
    });

    await expect(
      migrateQuestTaskV2Preparation(fixture.db as never, { apply: true }),
    ).rejects.toThrow('points.uniq_point_idempotency_key');
    fixture.expectNoWrites();
    // Duplicates only count inside the partial filter the index will use.
    expect(fixture.pipelines.get('points')?.[0]?.[0]).toEqual({
      $match: { idempotency_key: { $type: 'string', $gt: '' } },
    });
  });

  it('a standalone topology is reported and refuses apply before the backfill', async () => {
    const dryRun = preparationDatabase({ hello: standaloneHello });
    const report = await migrateQuestTaskV2Preparation(dryRun.db as never, {
      apply: false,
    });
    expect(dryRun.hello).toHaveBeenCalledWith({ hello: 1 });
    expect(report.topology).toEqual({
      ready: false,
      set_name: null,
      logical_session_timeout_minutes: 30,
    });
    expect(report.blockers).toEqual([expect.stringContaining('replica set')]);
    expect(report.ready_to_apply).toBe(false);

    const fixture = preparationDatabase({ hello: standaloneHello });
    await expect(
      migrateQuestTaskV2Preparation(fixture.db as never, { apply: true }),
    ).rejects.toThrow('replica set');
    expect(fixture.collection('conversions').updateMany).not.toHaveBeenCalled();
    fixture.expectNoWrites();
  });

  it('a replica set without logical sessions is not ready', async () => {
    const fixture = preparationDatabase({ hello: { setName: 'rs0' } });

    const report = await migrateQuestTaskV2Preparation(fixture.db as never, {
      apply: false,
    });

    expect(report.topology).toEqual({
      ready: false,
      set_name: 'rs0',
      logical_session_timeout_minutes: null,
    });
    expect(report.ready_to_apply).toBe(false);
  });

  it('reports and blocks a same-key index that exists under a different name', async () => {
    const existing = {
      name: 'source_type_1_source_event_id_1',
      key: { source_type: 1, source_event_id: 1 },
      unique: true,
    };
    const dryRun = preparationDatabase({
      indexes: { quest_outbox: [existing] },
    });

    const report = await migrateQuestTaskV2Preparation(dryRun.db as never, {
      apply: false,
    });

    expect(report.index_key_conflicts).toEqual([
      {
        index: 'quest_outbox.uniq_quest_outbox_source_event',
        existing_index: 'quest_outbox.source_type_1_source_event_id_1',
        key: { source_type: 1, source_event_id: 1 },
      },
    ]);
    expect(report.blockers).toEqual([
      expect.stringContaining('quest_outbox.source_type_1_source_event_id_1'),
    ]);
    expect(report.ready_to_apply).toBe(false);

    const fixture = preparationDatabase({
      indexes: { quest_outbox: [existing] },
    });
    await expect(
      migrateQuestTaskV2Preparation(fixture.db as never, { apply: true }),
    ).rejects.toThrow('quest_outbox.source_type_1_source_event_id_1');
    fixture.expectNoWrites();
  });

  it('blocks a same-name index with a drifted spec before any write', async () => {
    const drifted = {
      name: 'uniq_point_idempotency_key',
      key: { idempotency_key: 1 },
      unique: true,
      partialFilterExpression: { idempotency_key: { $type: 'string' } },
    };
    const fixture = preparationDatabase({ indexes: { points: [drifted] } });

    const report = await migrateQuestTaskV2Preparation(fixture.db as never, {
      apply: false,
    });
    expect(report.index_spec_conflicts).toEqual([
      'points.uniq_point_idempotency_key',
    ]);
    expect(report.ready_to_apply).toBe(false);

    await expect(
      migrateQuestTaskV2Preparation(fixture.db as never, { apply: true }),
    ).rejects.toThrow('points.uniq_point_idempotency_key');
    fixture.expectNoWrites();
  });

  it('does not block on the conversions indexes the conversion migration repairs itself', async () => {
    const fixture = preparationDatabase({
      indexes: {
        conversions: [
          { name: '_id_', key: { _id: 1 } },
          // Production today: raw-id uniqueness the migration swaps out.
          { name: 'conversion_id_1', key: { conversion_id: 1 }, unique: true },
          // A same-name provider index missing the contract partial filter.
          {
            name: 'uniq_conversion_provider_identity',
            key: { source: 1, provider_account: 1, provider_conversion_id: 1 },
            unique: true,
          },
        ],
      },
    });

    const dryRun = await migrateQuestTaskV2Preparation(fixture.db as never, {
      apply: false,
    });
    expect(dryRun).toMatchObject({
      blockers: [],
      index_spec_conflicts: [],
      index_key_conflicts: [],
      ready_to_apply: true,
      migration_complete: false,
    });
    fixture.expectNoWrites();

    const applied = await migrateQuestTaskV2Preparation(fixture.db as never, {
      apply: true,
    });
    expect(applied).toMatchObject({
      blockers: [],
      ready_to_apply: true,
      migration_complete: true,
      task_v2_indexes_ready: true,
      canonical_fence_ready: true,
      legacy_unique_index_present: false,
      missing_task_v2_indexes: [],
    });
    expect(fixture.writes.slice(0, 6)).toEqual([
      'conversions.updateMany',
      'conversions.dropIndex:uniq_conversion_provider_identity',
      'conversions.createIndex:uniq_conversion_provider_identity',
      'conversions.dropIndex:conversion_id_1',
      'conversions.createIndex:conversion_id_1',
      'quest_account_transitions.createIndex:uniq_quest_account_transition',
    ]);
    expect(fixture.writes[fixture.writes.length - 1]).toBe(
      'quest_source_config_fence.updateOne',
    );
  });

  it('still blocks a non-unique conversion_id_1 whose spec the conversion migration keeps', async () => {
    const fixture = preparationDatabase({
      indexes: {
        conversions: [
          { name: 'conversion_id_1', key: { conversion_id: 1 }, sparse: true },
        ],
      },
    });

    await expect(
      migrateQuestTaskV2Preparation(fixture.db as never, { apply: true }),
    ).rejects.toThrow('conversions.conversion_id_1');
    fixture.expectNoWrites();
  });

  it('blocks apply on a malformed canonical fence before the backfill', async () => {
    const fixture = preparationDatabase({
      fence: {
        _id: 'task-v2-source-config-v1',
        fence_key: 'task-v2-source-config-v1',
        revision: -1,
      },
    });

    await expect(
      migrateQuestTaskV2Preparation(fixture.db as never, { apply: true }),
    ).rejects.toThrow('canonical fence is malformed');
    fixture.expectNoWrites();
  });

  it('reports conversion provider identity duplicates in dry-run and blocks apply', async () => {
    const duplicate = {
      _id: {
        source: 'involve',
        provider_account: 'default',
        provider_conversion_id: '1',
      },
      count: 2,
    };
    const fixture = preparationDatabase({
      duplicates: { conversions: [duplicate] },
    });

    const report = await migrateQuestTaskV2Preparation(fixture.db as never, {
      apply: false,
    });
    expect(report.duplicate_identities).toEqual([duplicate]);
    expect(report.blockers).toEqual([
      expect.stringContaining('conversions.uniq_conversion_provider_identity'),
    ]);

    await expect(
      migrateQuestTaskV2Preparation(fixture.db as never, { apply: true }),
    ).rejects.toThrow('conversions.uniq_conversion_provider_identity');
    fixture.expectNoWrites();
  });

  it('blocks apply when a second unique { conversion_id: 1 } index would survive the conversion step', async () => {
    const fixture = preparationDatabase({
      indexes: {
        conversions: [
          { name: 'conversion_id_1', key: { conversion_id: 1 }, unique: true },
          // Same key under another collation: MongoDB allows both, and the
          // conversion step only drops one of them.
          {
            name: 'conversion_id_ci',
            key: { conversion_id: 1 },
            unique: true,
            collation: { locale: 'en', strength: 2 },
          } as IndexRecord,
        ],
      },
    });

    const report = await migrateQuestTaskV2Preparation(fixture.db as never, {
      apply: false,
    });
    expect(report.ready_to_apply).toBe(false);
    expect(report.blockers).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          '2 unique indexes on { conversion_id: 1 } (conversion_id_1, conversion_id_ci)',
        ),
      ]),
    );

    await expect(
      migrateQuestTaskV2Preparation(fixture.db as never, { apply: true }),
    ).rejects.toThrow('unique indexes on { conversion_id: 1 }');
    fixture.expectNoWrites();
  });

  it('marks a duplicate sample as truncated only when more than 25 groups exist', async () => {
    const groups = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        _id: { idempotency_key: `k${i}` },
        count: 2,
      }));

    const exact = preparationDatabase({ duplicates: { points: groups(25) } });
    const exactReport = await migrateQuestTaskV2Preparation(exact.db as never, {
      apply: false,
    });
    expect(exactReport.blockers).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          'points.uniq_point_idempotency_key: 25 duplicate key groups',
        ),
      ]),
    );

    const over = preparationDatabase({ duplicates: { points: groups(26) } });
    const overReport = await migrateQuestTaskV2Preparation(over.db as never, {
      apply: false,
    });
    expect(
      overReport.unique_index_duplicates.find(
        (entry) => entry.index === 'points.uniq_point_idempotency_key',
      )?.duplicates,
    ).toHaveLength(25);
    expect(overReport.blockers).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          'points.uniq_point_idempotency_key: 25+ duplicate key groups',
        ),
      ]),
    );
  });

  it('refuses mongos without claiming the runtime refuses it', async () => {
    const fixture = preparationDatabase({
      hello: { msg: 'isdbgrid', logicalSessionTimeoutMinutes: 30 },
    });

    const report = await migrateQuestTaskV2Preparation(fixture.db as never, {
      apply: false,
    });
    expect(report.topology.ready).toBe(false);
    const topologyBlocker = report.blockers.find((line) =>
      line.includes('replica set'),
    );
    expect(topologyBlocker).toContain('only accepts a replica set');
    expect(topologyBlocker).not.toContain('task-v2 refuses this topology');
  });

  it('keeps every report key operators read and adds the readiness keys', async () => {
    const fixture = preparationDatabase();

    const report = await migrateQuestTaskV2Preparation(fixture.db as never, {
      apply: false,
    });

    for (const key of [
      'total',
      'needs_backfill',
      'duplicate_identities',
      'modified',
      'provider_index_ready',
      'legacy_unique_index_present',
      'applied',
      'task_v2_indexes_ready',
      'missing_task_v2_indexes',
      'created_task_v2_indexes',
      'canonical_fence_ready',
      'topology',
      'unique_index_duplicates',
      'index_key_conflicts',
      'index_spec_conflicts',
      'blockers',
      'ready_to_apply',
      'migration_complete',
    ]) {
      expect(report).toHaveProperty(key);
    }
    expect(report).toMatchObject({
      blockers: [],
      ready_to_apply: true,
      migration_complete: false,
    });
  });
});
