import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { NotificationDeliverySchema } from './schemas/notification-delivery.schema';
import { OpsAlertDeliverySchema } from '../ops-alert/schemas/ops-alert-delivery.schema';
import {
  EMAIL_COUNT_REQUIRED_INDEXES,
  emailCountIndexesReady,
  migrateEmailCountIndexes,
  type EmailCountIndexInfo,
} from './email-count-index.migration';

/**
 * #5723 (email slice 2.3): the count index on the member ledger is built by a
 * migration, never by a deploy, and the ops ledger's event index (declared on
 * its schema) is checked and built when missing. Additive only.
 */

/** In-memory collections that behave like the driver for these calls. */
function fakeDatabase(
  initial: Record<string, EmailCountIndexInfo[] | 'missing'> = {},
) {
  const store = new Map<string, EmailCountIndexInfo[] | null>(
    Object.entries(initial).map(([name, indexes]) => [
      name,
      indexes === 'missing' ? null : [...indexes],
    ]),
  );
  const createIndex = jest.fn(
    (
      collection: string,
      key: Record<string, 1 | -1>,
      options: { name: string },
    ) => {
      const indexes = store.get(collection) ?? [
        { name: '_id_', key: { _id: 1 } },
      ];
      store.set(collection, [...indexes, { key, ...options }]);
      return Promise.resolve(options.name);
    },
  );
  const database = {
    collection: jest.fn((name: string) => ({
      createIndex: (key: Record<string, 1 | -1>, options: { name: string }) =>
        createIndex(name, key, options),
      indexes: () => {
        const indexes = store.get(name);
        return indexes === null || indexes === undefined
          ? Promise.reject(
              Object.assign(new Error('ns does not exist'), {
                code: 26,
                codeName: 'NamespaceNotFound',
              }),
            )
          : Promise.resolve(indexes);
      },
    })),
  };
  return { database, createIndex, store };
}

const MEMBER = 'notificationdeliveries';
const OPS = 'opsalertdeliveries';

describe('email count indexes (#5723 slice 2.3)', () => {
  it('requires the member ledger count index and the ops ledger event index', () => {
    expect(EMAIL_COUNT_REQUIRED_INDEXES).toEqual([
      {
        collection: MEMBER,
        name: 'event_key_1_channel_1_createdAt_-1',
        key: { event_key: 1, channel: 1, createdAt: -1 },
      },
      {
        collection: OPS,
        name: 'event_key_1_createdAt_-1',
        key: { event_key: 1, createdAt: -1 },
      },
    ]);
  });

  it('keeps the member count index off the schema, so a deploy never builds it (autoIndex is on there)', () => {
    const declared = NotificationDeliverySchema.indexes().map(([key]) => key);
    expect(declared).not.toContainEqual({
      event_key: 1,
      channel: 1,
      createdAt: -1,
    });
  });

  it('checks the ops event index the ops schema already declares, under its default name', () => {
    expect(OpsAlertDeliverySchema.indexes()).toContainEqual([
      { event_key: 1, createdAt: -1 },
      expect.anything(),
    ]);
  });

  it('dry run reports both missing and writes nothing, even when a collection does not exist yet', async () => {
    const { database, createIndex } = fakeDatabase({
      [MEMBER]: [],
      [OPS]: 'missing',
    });
    const report = await migrateEmailCountIndexes(database, { apply: false });
    expect(report).toEqual({
      ready: false,
      indexes: [
        {
          action: 'missing',
          collection: MEMBER,
          name: 'event_key_1_channel_1_createdAt_-1',
          ready: false,
        },
        {
          action: 'missing',
          collection: OPS,
          name: 'event_key_1_createdAt_-1',
          ready: false,
        },
      ],
    });
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('apply builds what is missing, reads it back, and a second run finds both ready', async () => {
    const { database, createIndex } = fakeDatabase({
      [MEMBER]: [{ name: '_id_', key: { _id: 1 } }],
      [OPS]: [
        { name: '_id_', key: { _id: 1 } },
        {
          name: 'event_key_1_createdAt_-1',
          key: { event_key: 1, createdAt: -1 },
        },
      ],
    });
    const first = await migrateEmailCountIndexes(database, { apply: true });
    expect(first.ready).toBe(true);
    expect(first.indexes.map((row) => row.action)).toEqual([
      'created',
      'ready',
    ]);
    expect(createIndex).toHaveBeenCalledTimes(1);
    expect(createIndex).toHaveBeenCalledWith(
      MEMBER,
      { event_key: 1, channel: 1, createdAt: -1 },
      { name: 'event_key_1_channel_1_createdAt_-1' },
    );

    const second = await migrateEmailCountIndexes(database, { apply: true });
    expect(second.indexes.map((row) => row.action)).toEqual(['ready', 'ready']);
    expect(createIndex).toHaveBeenCalledTimes(1);
  });

  it('reports a same-name index on other fields, or the same fields with other options, as a conflict and builds nothing', async () => {
    const { database, createIndex } = fakeDatabase({
      [MEMBER]: [
        { name: 'event_key_1_channel_1_createdAt_-1', key: { event_key: 1 } },
      ],
      [OPS]: [
        {
          name: 'ops_events',
          key: { event_key: 1, createdAt: -1 },
          partialFilterExpression: { channel: 'email' },
        },
      ],
    });
    const report = await migrateEmailCountIndexes(database, { apply: true });
    expect(report.ready).toBe(false);
    expect(report.indexes.map((row) => row.action)).toEqual([
      'conflict',
      'conflict',
    ]);
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('throws when an index it built cannot be read back', async () => {
    const { database } = fakeDatabase({ [MEMBER]: [], [OPS]: [] });
    const collection = database.collection;
    database.collection = jest.fn((name: string) => ({
      ...collection(name),
      indexes: () => Promise.resolve([]),
    }));
    await expect(
      migrateEmailCountIndexes(database, { apply: true }),
    ).rejects.toThrow(
      'Index event_key_1_channel_1_createdAt_-1 on notificationdeliveries could not be verified after creation.',
    );
  });

  describe('emailCountIndexesReady', () => {
    const member = (indexes: EmailCountIndexInfo[]) => ({
      indexes: () => Promise.resolve(indexes),
    });
    const ops = member([
      {
        name: 'event_key_1_createdAt_-1',
        key: { event_key: 1, createdAt: -1 },
      },
    ]);

    it('is true with both indexes under any name, and false when either is missing or not plain', async () => {
      const plain = member([
        { name: 'counts', key: { event_key: 1, channel: 1, createdAt: -1 } },
      ]);
      await expect(
        emailCountIndexesReady({ member: plain, ops }),
      ).resolves.toBe(true);
      await expect(
        emailCountIndexesReady({ member: member([]), ops }),
      ).resolves.toBe(false);
      await expect(
        emailCountIndexesReady({ member: plain, ops: member([]) }),
      ).resolves.toBe(false);
      for (const options of [
        { sparse: true },
        { hidden: true },
        { unique: true },
        { partialFilterExpression: { status: 'sent' } },
        { collation: { locale: 'en' } },
      ]) {
        await expect(
          emailCountIndexesReady({
            member: member([
              {
                name: 'counts',
                key: { event_key: 1, channel: 1, createdAt: -1 },
                ...options,
              },
            ]),
            ops,
          }),
        ).resolves.toBe(false);
      }
    });

    it('is false, not an error, when the collection does not exist yet', async () => {
      const missing = {
        indexes: () =>
          Promise.reject(
            Object.assign(new Error('ns does not exist'), { code: 26 }),
          ),
      };
      await expect(
        emailCountIndexesReady({ member: missing, ops }),
      ).resolves.toBe(false);
    });
  });

  it('ships a dry-run-first script behind npm run migrate:email-count-index', () => {
    const apiRoot = resolve(__dirname, '../..');
    const scripts = (
      JSON.parse(readFileSync(resolve(apiRoot, 'package.json'), 'utf8')) as {
        scripts: Record<string, string>;
      }
    ).scripts;
    expect(scripts['migrate:email-count-index']).toBe(
      'node -r ./scripts/register-swc-runtime.cjs scripts/migrate-email-count-index.ts',
    );
    const script = resolve(apiRoot, 'scripts/migrate-email-count-index.ts');
    expect(existsSync(script)).toBe(true);
    const text = readFileSync(script, 'utf8');
    expect(text).toContain("process.argv.includes('--apply')");
    expect(text).toContain('--confirm-target=');
    expect(text).toContain('migrateEmailCountIndexes');
  });
});
