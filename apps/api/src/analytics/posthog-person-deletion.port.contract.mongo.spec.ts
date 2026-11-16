import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoPosthogPersonDeletionAdapter } from './posthog-person-deletion.mongo.adapter';
import { describePosthogPersonDeletionPortContract } from './posthog-person-deletion.port.contract';
import {
  PosthogPersonDeletion,
  PosthogPersonDeletionSchema,
  type PosthogPersonDeletionDocument,
} from './schemas/posthog-person-deletion.schema';

/**
 * #6400 Part 11: the person-deletion port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoPosthogPersonDeletionAdapter on a real MongoDB (#6400)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_posthog_person_deletion_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let deletions: Model<PosthogPersonDeletionDocument>;
    let broken: Model<PosthogPersonDeletionDocument>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      deletions = connection.model(
        PosthogPersonDeletion.name,
        PosthogPersonDeletionSchema,
      ) as never;
      // The indexes are the schema's own, as in production: the unique key on
      // distinct_id is the server's fence.
      await deletions.createCollection();
      await deletions.createIndexes();
      await createFailingView(
        connection,
        deletions.collection.name,
        'posthog_person_deletions_failing',
      );
      broken = connection.model(
        `${PosthogPersonDeletion.name}Failing`,
        PosthogPersonDeletionSchema,
        'posthog_person_deletions_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describePosthogPersonDeletionPortContract('MongoDB', () => ({
      port: () => new MongoPosthogPersonDeletionAdapter(deletions),
      reset: async () => {
        await deletions.deleteMany({});
      },
      seed: async (rows) => {
        const ids = [];
        for (const stored of rows) {
          const { available_at, ...rest } = stored;
          const doc = {
            ...rest,
            ...(available_at === null ? {} : { available_at }),
            createdAt: stored.requested_at,
            updatedAt: stored.requested_at,
          };
          const result = await deletions.collection.insertOne(doc);
          ids.push(result.insertedId);
        }
        return ids as never;
      },
      stored: async () =>
        (await deletions.collection.find({}).toArray()) as Array<
          Record<string, unknown>
        >,
      brokenPort: () => new MongoPosthogPersonDeletionAdapter(broken),
    }));

    it('keeps the posthog_person_deletions collection and its two indexes', async () => {
      expect(deletions.collection.name).toBe('posthog_person_deletions');
      expect(await deletions.collection.indexes()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'uniq_posthog_person_deletion_distinct_id',
            key: { distinct_id: 1 },
            unique: true,
          }),
          expect.objectContaining({
            name: 'posthog_person_deletion_dispatch',
            key: { status: 1, available_at: 1, lease_expires_at: 1 },
          }),
        ]),
      );
    });
  },
);
