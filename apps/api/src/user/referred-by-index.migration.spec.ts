import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  REFERRED_BY_INDEX,
  migrateReferredByIndex,
  type ReferredByIndexDatabase,
} from './referred-by-index.migration';

/**
 * Fake of just the index catalog the migration touches. There is no document
 * fixture here on purpose: this index is non-unique, so unlike the identity
 * migrations on this collection there is no data state that can block it.
 */
function createDatabase(
  args: {
    indexes?: Record<string, unknown>[];
    createIndexError?: Error;
    createIndexSucceedsAnyway?: boolean;
    indexesError?: Error;
  } = {},
) {
  const indexes = [...(args.indexes ?? [])];
  const createIndex = jest.fn(
    async (key: Record<string, number>, options: Record<string, unknown>) => {
      if (args.createIndexError) {
        if (args.createIndexSucceedsAnyway) indexes.push({ key, ...options });
        throw args.createIndexError;
      }
      indexes.push({ key, ...options });
      return String(options.name);
    },
  );

  const collection = {
    indexes: jest.fn(async () => {
      if (args.indexesError) throw args.indexesError;
      return indexes;
    }),
    createIndex,
  };

  return {
    createIndex,
    database: {
      collection: jest.fn(() => collection),
    } as unknown as ReferredByIndexDatabase,
  };
}

const readyIndex = {
  name: REFERRED_BY_INDEX.name,
  key: REFERRED_BY_INDEX.key,
  partialFilterExpression: REFERRED_BY_INDEX.partialFilterExpression,
};

describe('REFERRED_BY_INDEX', () => {
  it('targets the users collection on the field the referral reads filter', () => {
    expect(REFERRED_BY_INDEX.collection).toBe('users');
    expect(REFERRED_BY_INDEX.key).toEqual({ referred_by: 1 });
  });

  /**
   * `findAll` and `getInsights` filter `{ $exists: true, $nin: [null, ''] }`.
   * MongoDB will only use a partial index when the query predicate contains
   * the filter expression or a subset of it, so the filter has to be exactly
   * `$exists: true` — a `$type`/`$gt` filter matching this repo's unique-index
   * convention would be silently unusable by those two reads.
   */
  it('filters on bare $exists so the referral reads can actually use it', () => {
    expect(REFERRED_BY_INDEX.partialFilterExpression).toEqual({
      referred_by: { $exists: true },
    });
  });

  it('is not unique: many members share one inviter', () => {
    expect(REFERRED_BY_INDEX).not.toHaveProperty('unique');
  });
});

describe('migrateReferredByIndex', () => {
  it('given the index is absent > then a dry run reports missing and creates nothing', async () => {
    const { database, createIndex } = createDatabase();

    await expect(
      migrateReferredByIndex(database, { apply: false }),
    ).resolves.toMatchObject({
      applied: false,
      ready: false,
      index: {
        collection: 'users',
        name: REFERRED_BY_INDEX.name,
        action: 'missing',
      },
    });
    // `users` is auto-indexed, so a dry run that built anything would be the
    // unsupervised deploy-time build this migration exists to avoid.
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('given --apply on a collection without it > then it creates the exact partial contract', async () => {
    const { database, createIndex } = createDatabase();

    await expect(
      migrateReferredByIndex(database, { apply: true }),
    ).resolves.toMatchObject({
      applied: true,
      ready: true,
      index: { action: 'created' },
    });
    expect(createIndex).toHaveBeenCalledWith(
      { referred_by: 1 },
      {
        name: REFERRED_BY_INDEX.name,
        partialFilterExpression: { referred_by: { $exists: true } },
      },
    );
  });

  it('given the index already exists > then it reports ready and creates nothing', async () => {
    const { database, createIndex } = createDatabase({ indexes: [readyIndex] });

    await expect(
      migrateReferredByIndex(database, { apply: true }),
    ).resolves.toMatchObject({ ready: true, index: { action: 'ready' } });
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('given an equivalent index under another name > then it reports ready rather than duplicating it', async () => {
    const { database, createIndex } = createDatabase({
      indexes: [{ ...readyIndex, name: 'referred_by_1' }],
    });

    await expect(
      migrateReferredByIndex(database, { apply: true }),
    ).resolves.toMatchObject({ ready: true, index: { action: 'ready' } });
    expect(createIndex).not.toHaveBeenCalled();
  });

  /**
   * The whole point of the index is that the three `$exists`-filtered reads can
   * use it. An index over a narrower population cannot serve them, so it must
   * not be mistaken for the real thing.
   */
  it('given an index on the right key but a narrower partial filter > then it is not accepted as ready', async () => {
    const { database } = createDatabase({
      indexes: [
        {
          name: 'referred_by_narrow',
          key: { referred_by: 1 },
          partialFilterExpression: {
            referred_by: { $type: 'string', $gt: '' },
          },
        },
      ],
    });

    await expect(
      migrateReferredByIndex(database, { apply: false }),
    ).resolves.toMatchObject({ ready: false, index: { action: 'missing' } });
  });

  it('given a hidden index on the right key > then it is not accepted as ready', async () => {
    const { database } = createDatabase({
      indexes: [{ ...readyIndex, name: 'referred_by_hidden', hidden: true }],
    });

    await expect(
      migrateReferredByIndex(database, { apply: false }),
    ).resolves.toMatchObject({ ready: false, index: { action: 'missing' } });
  });

  it('given the name is taken by a different index > then a dry run reports conflict and apply refuses', async () => {
    const taken = {
      name: REFERRED_BY_INDEX.name,
      key: { referred_by: 1, market: 1 },
    };

    await expect(
      migrateReferredByIndex(createDatabase({ indexes: [taken] }).database, {
        apply: false,
      }),
    ).resolves.toMatchObject({ ready: false, index: { action: 'conflict' } });

    await expect(
      migrateReferredByIndex(createDatabase({ indexes: [taken] }).database, {
        apply: true,
      }),
    ).rejects.toThrow(/change window/i);
  });

  it('given the collection does not exist yet > then it reports missing instead of throwing', async () => {
    const namespaceNotFound = Object.assign(new Error('ns not found'), {
      code: 26,
      codeName: 'NamespaceNotFound',
    });
    const { database } = createDatabase({ indexesError: namespaceNotFound });

    await expect(
      migrateReferredByIndex(database, { apply: false }),
    ).resolves.toMatchObject({ ready: false, index: { action: 'missing' } });
  });

  it('given a concurrent runner won the create race > then it verifies by re-reading and reports ready', async () => {
    const { database } = createDatabase({
      createIndexError: new Error('Index already exists with a different name'),
      createIndexSucceedsAnyway: true,
    });

    await expect(
      migrateReferredByIndex(database, { apply: true }),
    ).resolves.toMatchObject({ ready: true, index: { action: 'ready' } });
  });

  it('given the create failed and nothing appeared > then it rethrows the original driver error', async () => {
    const { database } = createDatabase({
      createIndexError: new Error('not authorized on gogocash to createIndex'),
    });

    await expect(
      migrateReferredByIndex(database, { apply: true }),
    ).rejects.toThrow(/not authorized/);
  });
});

describe('migrate:referred-by-index CLI', () => {
  const scriptPath = resolve(
    __dirname,
    '../../scripts/migrate-referred-by-index.ts',
  );

  it('has a dry-run-default CLI with an explicit apply flag', () => {
    const packageJson = JSON.parse(
      readFileSync(resolve(__dirname, '../../package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    const command = packageJson.scripts['migrate:referred-by-index'];

    expect(command).toContain('scripts/migrate-referred-by-index.ts');
    // Dry run is what `npm run` alone does; mutating needs the flag typed out.
    expect(command).not.toContain('--apply');
    expect(existsSync(scriptPath)).toBe(true);
  });

  it('refuses to apply without an explicit database and a matching confirm-target', () => {
    const source = readFileSync(scriptPath, 'utf8');

    expect(source).toContain("process.argv.includes('--apply')");
    expect(source).toContain("argument('confirm-target')");
    expect(source).toContain('explicit database name');
  });
});
