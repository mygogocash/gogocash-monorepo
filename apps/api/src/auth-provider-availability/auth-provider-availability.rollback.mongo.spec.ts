import mongoose, { type Connection, type Model } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoAuthProviderAvailabilityAdapter } from './auth-provider-availability.mongo.adapter';
import { AuthProviderAvailabilityService } from './auth-provider-availability.service';
import {
  AuthProviderAvailabilityEntry,
  AuthProviderAvailabilityEntrySchema,
  type AuthProviderAvailabilityEntryDocument,
} from './schemas/auth-provider-availability.schema';

/**
 * #6396 Part 5. A market patch whose second cell hits the pre-migration
 * unique index on (platform, provider) must leave no row. The first cell
 * would otherwise stay, because bulkWrite is ordered. The write goes
 * through TransactionPort.run. Skipped unless QA_LOCAL_MONGO_URI is a
 * loopback replica set (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ACTOR = {
  id: 'admin-1',
  label: 'ops@gogocash.co',
  role: 'superadmin' as const,
};

describeLocalMongo(
  'a failed auth-provider cell leaves no row (#6396 Part 5)',
  () => {
    jest.setTimeout(120_000);
    const database = `auth_provider_rollback_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let entries: Model<AuthProviderAvailabilityEntryDocument>;
    let service: AuthProviderAvailabilityService;
    const append = jest.fn();

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      entries = connection.model(
        AuthProviderAvailabilityEntry.name,
        AuthProviderAvailabilityEntrySchema,
      ) as never;
      await entries.createCollection();
      await entries.createIndexes();
      // The index the migration drops. It rejects the first market row on a
      // pair that already has a base opinion.
      await entries.collection.createIndex(
        { platform: 1, provider: 1 },
        { unique: true, name: 'platform_1_provider_1' },
      );
      service = new AuthProviderAvailabilityService(
        new MongoAuthProviderAvailabilityAdapter(entries),
        { append } as never,
        new MongoTransactionAdapter(connection as never),
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    beforeEach(async () => {
      append.mockReset();
      await entries.deleteMany({});
    });

    it('a failed cell leaves no row', async () => {
      await entries.collection.insertOne({
        platform: 'web',
        provider: 'google',
        enabled: true,
        updated_at: new Date('2026-11-15T05:00:00.000Z'),
        updated_by: 'seed',
      });

      await expect(
        service.applyPatch(
          { web: { line: false, google: false } },
          ACTOR,
          'VN',
        ),
      ).rejects.toBeInstanceOf(DuplicateKeyError);

      const left = await entries.find().lean().exec();
      expect(
        left.map((row) => ({
          platform: row.platform,
          provider: row.provider,
          market: row.market ?? null,
          enabled: row.enabled,
          updated_by: row.updated_by,
        })),
      ).toEqual([
        {
          platform: 'web',
          provider: 'google',
          market: null,
          enabled: true,
          updated_by: 'seed',
        },
      ]);
      expect(append).not.toHaveBeenCalled();
    });
  },
);
