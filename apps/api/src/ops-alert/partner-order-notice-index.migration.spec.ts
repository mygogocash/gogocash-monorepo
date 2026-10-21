import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  PARTNER_ORDER_NOTICE_COLLECTION,
  PARTNER_ORDER_NOTICE_PARTNER_TIME_INDEX,
  PARTNER_ORDER_NOTICE_RETENTION_SECONDS,
  PARTNER_ORDER_NOTICE_TTL_INDEX,
  PartnerOrderNoticeSchema,
} from './schemas/partner-order-notice.schema';
import {
  PARTNER_ORDER_NOTICE_REQUIRED_INDEXES,
  migratePartnerOrderNoticeIndexes,
  partnerOrderNoticeIndexMatches,
  type PartnerOrderNoticeIndexInfo,
} from './partner-order-notice-index.migration';

/** An in-memory collection that behaves like the driver for these calls. */
function fakeDatabase(
  initial: PartnerOrderNoticeIndexInfo[] | 'missing' = 'missing',
) {
  let indexes: PartnerOrderNoticeIndexInfo[] | null =
    initial === 'missing' ? null : [...initial];
  const createIndex = jest.fn(
    (key: Record<string, 1 | -1>, options: Record<string, unknown>) => {
      indexes = [...(indexes ?? [{ name: '_id_', key: { _id: 1 } }])];
      indexes.push({ key, ...options } as PartnerOrderNoticeIndexInfo);
      return Promise.resolve(options.name);
    },
  );
  const collection = jest.fn(() => ({
    createIndex,
    indexes: () =>
      indexes === null
        ? Promise.reject(
            Object.assign(new Error('ns does not exist'), {
              code: 26,
              codeName: 'NamespaceNotFound',
            }),
          )
        : Promise.resolve(indexes),
  }));
  return { database: { collection }, collection, createIndex };
}

const asInfo = (
  required: (typeof PARTNER_ORDER_NOTICE_REQUIRED_INDEXES)[number],
): PartnerOrderNoticeIndexInfo => ({
  name: required.name,
  key: { ...required.key },
  ...(required.expireAfterSeconds !== undefined
    ? { expireAfterSeconds: required.expireAfterSeconds }
    : {}),
});

describe('partner_order_notices index contract (#3133)', () => {
  it('matches every index the schema declares, name for name', () => {
    const declared = PartnerOrderNoticeSchema.indexes().map(
      ([key, options]) => ({
        name: options?.name,
        key,
        ...(options?.expireAfterSeconds !== undefined
          ? { expireAfterSeconds: options.expireAfterSeconds }
          : {}),
      }),
    );
    expect(declared).toEqual(PARTNER_ORDER_NOTICE_REQUIRED_INDEXES);
  });

  it('keeps the 365-day retention on the TTL index', () => {
    const ttl = PARTNER_ORDER_NOTICE_REQUIRED_INDEXES.find(
      ({ name }) => name === PARTNER_ORDER_NOTICE_TTL_INDEX,
    );
    expect(ttl?.expireAfterSeconds).toBe(
      PARTNER_ORDER_NOTICE_RETENTION_SECONDS,
    );
    expect(PARTNER_ORDER_NOTICE_RETENTION_SECONDS).toBe(365 * 24 * 60 * 60);
  });

  it('does not accept a TTL index with another expiry or no expiry', () => {
    const ttl = PARTNER_ORDER_NOTICE_REQUIRED_INDEXES[0];
    expect(partnerOrderNoticeIndexMatches(asInfo(ttl), ttl)).toBe(true);
    expect(
      partnerOrderNoticeIndexMatches(
        { ...asInfo(ttl), expireAfterSeconds: 30 * 24 * 60 * 60 },
        ttl,
      ),
    ).toBe(false);
    const { expireAfterSeconds: _dropped, ...noTtl } = asInfo(ttl);
    expect(partnerOrderNoticeIndexMatches(noTtl, ttl)).toBe(false);
  });

  it('does not accept a read index that is unique or partial', () => {
    const read = PARTNER_ORDER_NOTICE_REQUIRED_INDEXES[1];
    expect(partnerOrderNoticeIndexMatches(asInfo(read), read)).toBe(true);
    expect(
      partnerOrderNoticeIndexMatches({ ...asInfo(read), unique: true }, read),
    ).toBe(false);
    expect(
      partnerOrderNoticeIndexMatches(
        { ...asInfo(read), partialFilterExpression: { partner: 'involve' } },
        read,
      ),
    ).toBe(false);
  });
});

describe('migratePartnerOrderNoticeIndexes (#3133)', () => {
  it('dry-run on a missing collection reports every index missing and writes nothing', async () => {
    const { database, collection, createIndex } = fakeDatabase();

    const report = await migratePartnerOrderNoticeIndexes(database, {
      apply: false,
    });

    expect(collection).toHaveBeenCalledWith(PARTNER_ORDER_NOTICE_COLLECTION);
    expect(report.ready).toBe(false);
    expect(report.indexes.map(({ name, action }) => [name, action])).toEqual(
      PARTNER_ORDER_NOTICE_REQUIRED_INDEXES.map(({ name }) => [
        name,
        'missing',
      ]),
    );
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('apply creates each index with its exact options and reads it back', async () => {
    const { database, createIndex } = fakeDatabase();

    const report = await migratePartnerOrderNoticeIndexes(database, {
      apply: true,
    });

    expect(report.ready).toBe(true);
    expect(report.indexes.every(({ action }) => action === 'created')).toBe(
      true,
    );
    expect(createIndex.mock.calls).toEqual([
      [
        { received_at: 1 },
        {
          name: PARTNER_ORDER_NOTICE_TTL_INDEX,
          expireAfterSeconds: PARTNER_ORDER_NOTICE_RETENTION_SECONDS,
        },
      ],
      [
        { partner: 1, received_at: -1 },
        { name: PARTNER_ORDER_NOTICE_PARTNER_TIME_INDEX },
      ],
    ]);
  });

  it('is idempotent: a second run finds every index ready and writes nothing', async () => {
    const { database, createIndex } = fakeDatabase([
      { name: '_id_', key: { _id: 1 } },
      ...PARTNER_ORDER_NOTICE_REQUIRED_INDEXES.map(asInfo),
    ]);

    const report = await migratePartnerOrderNoticeIndexes(database, {
      apply: true,
    });

    expect(report.ready).toBe(true);
    expect(report.indexes.every(({ action }) => action === 'ready')).toBe(true);
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('reports a same-name index with other options as a conflict and never replaces it', async () => {
    const { database, createIndex } = fakeDatabase([
      {
        name: PARTNER_ORDER_NOTICE_TTL_INDEX,
        key: { received_at: 1 },
        expireAfterSeconds: 30,
      },
    ]);

    const report = await migratePartnerOrderNoticeIndexes(database, {
      apply: true,
    });

    expect(report.ready).toBe(false);
    expect(report.indexes[0]).toMatchObject({
      name: PARTNER_ORDER_NOTICE_TTL_INDEX,
      action: 'conflict',
      ready: false,
    });
    expect(createIndex).not.toHaveBeenCalledWith(
      { received_at: 1 },
      expect.anything(),
    );
  });

  it('propagates an unexpected read error instead of reporting ready', async () => {
    const database = {
      collection: () => ({
        createIndex: jest.fn(),
        indexes: () => Promise.reject(new Error('not authorized')),
      }),
    };

    await expect(
      migratePartnerOrderNoticeIndexes(database, { apply: true }),
    ).rejects.toThrow('not authorized');
  });
});

describe('partner_order_notices index rollout wiring (#3133)', () => {
  it('keeps the schema inert and exposes a dry-run-default CLI', () => {
    // An API deploy must never build these indexes; the migration owns them.
    expect(PartnerOrderNoticeSchema.get('autoIndex')).toBe(false);

    const packageJson = JSON.parse(
      readFileSync(resolve(__dirname, '../../package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    const command = packageJson.scripts['migrate:partner-order-notice-indexes'];
    expect(command).toContain(
      'scripts/migrate-partner-order-notice-indexes.ts',
    );
    expect(command).not.toContain('--apply');

    const script = resolve(
      __dirname,
      '../../scripts/migrate-partner-order-notice-indexes.ts',
    );
    expect(existsSync(script)).toBe(true);
    const source = readFileSync(script, 'utf8');
    expect(source).toContain("process.argv.includes('--apply')");
    expect(source).toContain("argument('confirm-target')");
  });
});
