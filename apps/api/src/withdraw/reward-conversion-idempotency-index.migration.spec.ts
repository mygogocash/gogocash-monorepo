import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  auditRewardConversionIdempotencyIndex,
  migrateRewardConversionIdempotencyIndex,
} from './reward-conversion-idempotency-index.migration';
import { REWARD_CONVERSION_IDEMPOTENCY_INDEX } from './schemas/conversion.schema';

type IndexRow = {
  name: string;
  key: Record<string, number>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
};

describe('reward conversion idempotency index migration', () => {
  function fixture(options?: {
    indexes?: IndexRow[];
    duplicateRows?: Array<{
      _id: string;
      conversionIds: unknown[];
    }>;
  }) {
    const indexes = options?.indexes ?? [{ name: '_id_', key: { _id: 1 } }];
    const createIndex = jest.fn(
      async (
        key: Record<string, number>,
        indexOptions: Omit<IndexRow, 'key'>,
      ) => {
        indexes.push({ key, ...indexOptions });
        return indexOptions.name;
      },
    );
    const aggregate = jest.fn((_pipeline: Record<string, unknown>[]) => ({
      toArray: jest.fn().mockResolvedValue(options?.duplicateRows ?? []),
    }));
    const collection = {
      indexes: jest.fn().mockImplementation(async () => indexes),
      createIndex,
      aggregate,
    };
    const database = { collection: jest.fn(() => collection) };
    return { database, collection, createIndex, aggregate, indexes };
  }

  it('dry-runs without changing the index catalog', async () => {
    const { database, createIndex } = fixture();

    const report = await migrateRewardConversionIdempotencyIndex(
      database as never,
      { apply: false },
    );

    expect(createIndex).not.toHaveBeenCalled();
    expect(report).toMatchObject({
      applied: false,
      ready: false,
      duplicates: [],
      index: {
        name: REWARD_CONVERSION_IDEMPOTENCY_INDEX.name,
        action: 'missing',
      },
    });
  });

  it('audits duplicate command keys without printing the raw key', async () => {
    const { database, aggregate } = fixture({
      duplicateRows: [
        {
          _id: 'reward-command-customer-sensitive-label',
          conversionIds: ['conversion-b', 'conversion-a'],
        },
      ],
    });

    const duplicates = await auditRewardConversionIdempotencyIndex(
      database as never,
    );

    expect(aggregate.mock.calls[0][0]).toEqual([
      {
        $match: REWARD_CONVERSION_IDEMPOTENCY_INDEX.partialFilterExpression,
      },
      {
        $group: {
          _id: '$reward_idempotency_key',
          conversionIds: { $addToSet: '$_id' },
        },
      },
      { $match: { 'conversionIds.1': { $exists: true } } },
      { $sort: { _id: 1 } },
    ]);
    expect(duplicates).toEqual([
      {
        keyHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        conversionIds: ['conversion-a', 'conversion-b'],
      },
    ]);
    expect(JSON.stringify(duplicates)).not.toContain(
      'reward-command-customer-sensitive-label',
    );
  });

  it('blocks apply when duplicate rewards require manual adjudication', async () => {
    const { database, createIndex } = fixture({
      duplicateRows: [
        {
          _id: 'duplicate-key',
          conversionIds: ['conversion-a', 'conversion-b'],
        },
      ],
    });

    await expect(
      migrateRewardConversionIdempotencyIndex(database as never, {
        apply: true,
      }),
    ).rejects.toThrow(/manual review/i);
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('creates and verifies the exact partial unique index', async () => {
    const { database, createIndex } = fixture();

    const report = await migrateRewardConversionIdempotencyIndex(
      database as never,
      { apply: true },
    );

    expect(createIndex).toHaveBeenCalledWith(
      REWARD_CONVERSION_IDEMPOTENCY_INDEX.key,
      {
        name: REWARD_CONVERSION_IDEMPOTENCY_INDEX.name,
        unique: true,
        partialFilterExpression:
          REWARD_CONVERSION_IDEMPOTENCY_INDEX.partialFilterExpression,
      },
    );
    expect(report.index.action).toBe('created');
    expect(report.ready).toBe(true);
  });

  it('fails closed when the expected name has weaker options', async () => {
    const { database, createIndex } = fixture({
      indexes: [
        {
          name: REWARD_CONVERSION_IDEMPOTENCY_INDEX.name,
          key: REWARD_CONVERSION_IDEMPOTENCY_INDEX.key,
        },
      ],
    });

    await expect(
      migrateRewardConversionIdempotencyIndex(database as never, {
        apply: true,
      }),
    ).rejects.toThrow(/different options/i);
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('ships a dry-run-first CLI with explicit target confirmation', () => {
    const scriptPath = resolve(
      __dirname,
      '../../scripts/migrate-reward-conversion-idempotency-index.ts',
    );
    expect(existsSync(scriptPath)).toBe(true);
    const source = readFileSync(scriptPath, 'utf8');
    expect(source).toContain("process.argv.includes('--apply')");
    expect(source).toContain(
      "process.argv.includes('--confirm-audit-reviewed')",
    );
    expect(source).toContain("argument('confirm-target')");
    expect(source).toContain('explicit database name');
    expect(source).toContain('REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY_FLAG');
    expect(source).toContain('do not set');
  });
});
