import {
  CONVERSION_PROVIDER_IDENTITY_INDEX,
  migrateConversionProviderIdentity,
} from './conversion-provider-index.migration';

describe('conversion provider identity index migration', () => {
  it('backfills before creating provider uniqueness and only then removes raw-id uniqueness', async () => {
    const calls: string[] = [];
    let indexes: Array<{
      name: string;
      key: Record<string, number>;
      unique?: boolean;
    }> = [
      { name: '_id_', key: { _id: 1 } },
      { name: 'conversion_id_1', key: { conversion_id: 1 }, unique: true },
    ];
    const collection = {
      countDocuments: jest
        .fn()
        .mockResolvedValueOnce(5)
        .mockResolvedValueOnce(3),
      aggregate: jest.fn().mockReturnValue({
        toArray: jest.fn().mockResolvedValue([]),
      }),
      indexes: jest.fn(async () => indexes),
      updateMany: jest.fn(async () => {
        calls.push('backfill');
        return { modifiedCount: 3 };
      }),
      createIndex: jest.fn(async (key, options) => {
        calls.push(`create:${String(options.name)}`);
        indexes.push({
          name: String(options.name),
          key,
          ...(options.unique ? { unique: true } : {}),
        });
        return String(options.name);
      }),
      dropIndex: jest.fn(async (name) => {
        calls.push(`drop:${name}`);
        indexes = indexes.filter((index) => index.name !== name);
      }),
    };

    await expect(
      migrateConversionProviderIdentity(collection as never, { apply: true }),
    ).resolves.toMatchObject({
      modified: 3,
      provider_index_ready: true,
      legacy_unique_index_present: false,
      applied: true,
    });
    expect(calls).toEqual([
      'backfill',
      `create:${CONVERSION_PROVIDER_IDENTITY_INDEX}`,
      'drop:conversion_id_1',
      'create:conversion_id_1',
    ]);
  });

  it('aborts before writes when canonical identities collide', async () => {
    const collection = {
      countDocuments: jest.fn().mockResolvedValue(2),
      aggregate: jest.fn().mockReturnValue({
        toArray: jest.fn().mockResolvedValue([
          {
            _id: {
              source: 'involve',
              provider_account: 'default',
              provider_conversion_id: '1',
            },
            count: 2,
          },
        ]),
      }),
      indexes: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn(),
    };

    await expect(
      migrateConversionProviderIdentity(collection as never, { apply: true }),
    ).rejects.toThrow('duplicate canonical identities');
    expect(collection.updateMany).not.toHaveBeenCalled();
  });

  it('dry-run reports colliding identities instead of throwing', async () => {
    const duplicate = {
      _id: {
        source: 'involve',
        provider_account: 'default',
        provider_conversion_id: '1',
      },
      count: 2,
    };
    const collection = {
      countDocuments: jest.fn().mockResolvedValue(2),
      aggregate: jest.fn().mockReturnValue({
        toArray: jest.fn().mockResolvedValue([duplicate]),
      }),
      indexes: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn(),
      createIndex: jest.fn(),
      dropIndex: jest.fn(),
    };

    await expect(
      migrateConversionProviderIdentity(collection as never, { apply: false }),
    ).resolves.toMatchObject({
      duplicate_identities: [duplicate],
      applied: false,
    });
    expect(collection.updateMany).not.toHaveBeenCalled();
    expect(collection.createIndex).not.toHaveBeenCalled();
    expect(collection.dropIndex).not.toHaveBeenCalled();
  });

  it('replaces a same-name provider index whose partial filter drifted from the contract', async () => {
    const calls: string[] = [];
    let indexes: Array<Record<string, unknown>> = [
      { name: '_id_', key: { _id: 1 } },
      {
        name: CONVERSION_PROVIDER_IDENTITY_INDEX,
        key: { source: 1, provider_account: 1, provider_conversion_id: 1 },
        unique: true,
      },
      { name: 'conversion_id_1', key: { conversion_id: 1 } },
    ];
    const collection = {
      countDocuments: jest.fn().mockResolvedValue(0),
      aggregate: jest.fn().mockReturnValue({
        toArray: jest.fn().mockResolvedValue([]),
      }),
      indexes: jest.fn(async () => indexes),
      updateMany: jest.fn(async () => ({ modifiedCount: 0 })),
      createIndex: jest.fn(async (key, options) => {
        calls.push(`create:${String(options.name)}`);
        indexes.push({ key, ...options });
        return String(options.name);
      }),
      dropIndex: jest.fn(async (name) => {
        calls.push(`drop:${name}`);
        indexes = indexes.filter((index) => index.name !== name);
      }),
    };

    await migrateConversionProviderIdentity(collection as never, {
      apply: true,
    });

    expect(calls).toEqual([
      `drop:${CONVERSION_PROVIDER_IDENTITY_INDEX}`,
      `create:${CONVERSION_PROVIDER_IDENTITY_INDEX}`,
    ]);
    expect(
      indexes.find(
        (index) => index.name === CONVERSION_PROVIDER_IDENTITY_INDEX,
      ),
    ).toMatchObject({
      unique: true,
      partialFilterExpression: {
        provider_account: { $type: 'string' },
        provider_conversion_id: { $type: 'string' },
      },
    });
  });

  describe('dry-run duplicate identity check (#2819)', () => {
    function dryRunCollection(
      rows: unknown[],
      indexes: Array<Record<string, unknown>> = [],
    ) {
      const pipelines: unknown[][] = [];
      return {
        pipelines,
        collection: {
          countDocuments: jest.fn(async () => 0),
          aggregate: jest.fn((pipeline: unknown[]) => {
            pipelines.push(pipeline);
            return { toArray: async () => rows };
          }),
          indexes: jest.fn(async () => indexes),
          updateMany: jest.fn(),
          createIndex: jest.fn(),
          dropIndex: jest.fn(),
        },
      };
    }

    it('groups the identity each row will hold after apply, inside the partial filter only', async () => {
      const { collection, pipelines } = dryRunCollection([]);

      await migrateConversionProviderIdentity(collection as never, {
        apply: false,
      });

      const pipeline = pipelines[0] as Array<Record<string, unknown>>;
      // Only rows missing a field are backfilled, and they get all three
      // effective values; stored values stay as they are for the rest.
      expect(pipeline[0]).toEqual({
        $addFields: {
          __needs_backfill: {
            $or: [
              { $eq: [{ $type: '$source' }, 'missing'] },
              { $eq: [{ $type: '$provider_account' }, 'missing'] },
              { $eq: [{ $type: '$provider_conversion_id' }, 'missing'] },
            ],
          },
        },
      });
      expect(
        (pipeline[1].$project as Record<string, { $cond: unknown[] }>)
          .provider_account.$cond[2],
      ).toEqual({ $ifNull: ['$provider_account', null] });
      // Rows the partial index leaves out cannot collide in it.
      expect(pipeline[2]).toEqual({
        $match: {
          provider_account: { $type: 'string' },
          provider_conversion_id: { $type: 'string' },
        },
      });
      expect(pipeline[pipeline.length - 1]).toEqual({ $limit: 26 });
    });

    it('reports at most 25 identities and flags when more exist', async () => {
      const row = (i: number) => ({
        _id: {
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: String(i),
        },
        count: 2,
      });
      const { collection } = dryRunCollection(
        Array.from({ length: 26 }, (_, i) => row(i)),
      );

      const report = await migrateConversionProviderIdentity(
        collection as never,
        { apply: false },
      );

      expect(report.duplicate_identities).toHaveLength(25);
      expect(report.duplicate_identities_truncated).toBe(true);
    });

    it('sees a unique raw-id index even when a non-unique one on the same key is listed first', async () => {
      const { collection } = dryRunCollection(
        [],
        [
          { name: 'conversion_id_plain', key: { conversion_id: 1 } },
          {
            name: 'conversion_id_1',
            key: { conversion_id: 1 },
            unique: true,
          },
        ],
      );

      const report = await migrateConversionProviderIdentity(
        collection as never,
        { apply: false },
      );

      expect(report.legacy_unique_index_present).toBe(true);
    });
  });
});
