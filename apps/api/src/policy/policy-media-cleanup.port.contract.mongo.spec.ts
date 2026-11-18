import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoPolicyMediaCleanupAdapter } from './policy-media-cleanup.mongo.adapter';
import type { PolicyMediaCleanupJournalEntry } from './policy-media-cleanup.port';
import { describePolicyMediaCleanupPortContract } from './policy-media-cleanup.port.contract';
import {
  PolicyLifecycleCommand,
  PolicyLifecycleCommandSchema,
} from './schemas/policy-lifecycle-command.schema';
import {
  PolicyMediaCleanup,
  PolicyMediaCleanupSchema,
} from './schemas/policy-media-cleanup.schema';
import {
  PolicyMediaWriteCommand,
  PolicyMediaWriteCommandSchema,
} from './schemas/policy-media-write-command.schema';

/**
 * #6462 Part 4. The cleanup journal port on a real replica set. A failing
 * view is the store failure: this server has no fail points.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const CLEANUP_VIEW = 'policy_media_cleanup_failing';
const LIFECYCLE_VIEW = 'policy_lifecycle_commands_failing';
const WRITE_VIEW = 'policy_media_write_commands_failing';

function withoutBookkeeping(
  row: Record<string, unknown>,
): Record<string, unknown> {
  const copy = { ...row };
  delete copy.createdAt;
  delete copy.updatedAt;
  delete copy.__v;
  return copy;
}

describeLocalMongo(
  'MongoPolicyMediaCleanupAdapter on a real MongoDB (#6462 Part 4)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_policy_cleanup_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let cleanups: Model<PolicyMediaCleanup>;
    let lifecycles: Model<PolicyLifecycleCommand>;
    let writeCommands: Model<PolicyMediaWriteCommand>;
    let brokenCleanups: Model<PolicyMediaCleanup>;
    let brokenLifecycles: Model<PolicyLifecycleCommand>;
    let brokenWriteCommands: Model<PolicyMediaWriteCommand>;

    const adapter = () =>
      new MongoPolicyMediaCleanupAdapter(cleanups, lifecycles, writeCommands);

    async function reset(): Promise<void> {
      await Promise.all([
        cleanups.collection.deleteMany({}),
        lifecycles.collection.deleteMany({}),
        writeCommands.collection.deleteMany({}),
      ]);
    }

    async function rowsOf(
      model: Model<unknown>,
    ): Promise<Array<Record<string, unknown>>> {
      const rows = await model.collection
        .find({}, { sort: { _id: 1 } })
        .toArray();
      return rows.map((row) => withoutBookkeeping(row));
    }

    const cleanupRows = () => rowsOf(cleanups as Model<unknown>);

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          serverSelectionTimeoutMS: 10_000,
        })
        .asPromise();
      cleanups = connection.model(
        PolicyMediaCleanup.name,
        PolicyMediaCleanupSchema,
      );
      lifecycles = connection.model(
        PolicyLifecycleCommand.name,
        PolicyLifecycleCommandSchema,
      );
      writeCommands = connection.model(
        PolicyMediaWriteCommand.name,
        PolicyMediaWriteCommandSchema,
      );
      await Promise.all(
        [cleanups, lifecycles, writeCommands].map(async (model) => {
          await model.createCollection();
          await model.createIndexes();
        }),
      );
      await createFailingView(
        connection,
        cleanups.collection.name,
        CLEANUP_VIEW,
      );
      await createFailingView(
        connection,
        lifecycles.collection.name,
        LIFECYCLE_VIEW,
      );
      await createFailingView(
        connection,
        writeCommands.collection.name,
        WRITE_VIEW,
      );
      brokenCleanups = connection.model(
        'PolicyMediaCleanupFailing',
        PolicyMediaCleanupSchema,
        CLEANUP_VIEW,
      );
      brokenLifecycles = connection.model(
        'PolicyLifecycleCommandFailing',
        PolicyLifecycleCommandSchema,
        LIFECYCLE_VIEW,
      );
      brokenWriteCommands = connection.model(
        'PolicyMediaWriteCommandFailing',
        PolicyMediaWriteCommandSchema,
        WRITE_VIEW,
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describePolicyMediaCleanupPortContract('MongoDB', () => ({
      port: adapter,
      transactions: () => new MongoTransactionAdapter(connection),
      brokenPort: () =>
        new MongoPolicyMediaCleanupAdapter(
          brokenCleanups,
          brokenLifecycles,
          brokenWriteCommands,
        ),
      reset,
      newId: () => new Types.ObjectId(),
      sameId: (left, right) =>
        left instanceof Types.ObjectId &&
        right instanceof Types.ObjectId &&
        left.equals(right),
      storeCleanups: async (rows) => {
        if (rows.length > 0) await cleanups.collection.insertMany(rows);
      },
      storeLifecycleCommands: async (rows) => {
        if (rows.length > 0) await lifecycles.collection.insertMany(rows);
      },
      storeMediaWriteCommands: async (rows) => {
        if (rows.length > 0) await writeCommands.collection.insertMany(rows);
      },
      cleanupRows,
      lifecycleCommandRows: () => rowsOf(lifecycles as Model<unknown>),
      mediaWriteCommandRows: () => rowsOf(writeCommands as Model<unknown>),
    }));

    describe('the cleanup collection', () => {
      it('pins the collection name and the unique journal key', async () => {
        expect(cleanups.collection.name).toBe('policy_media_cleanup');
        const indexes = await cleanups.collection.indexes();
        expect(indexes).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              name: 'request_key_1_payload_hash_1_attempt_token_1_reason_1_asset.object_key_1',
              unique: true,
              key: {
                request_key: 1,
                payload_hash: 1,
                attempt_token: 1,
                reason: 1,
                'asset.object_key': 1,
              },
              partialFilterExpression: {
                'asset.object_key': { $type: 'string' },
              },
            }),
          ]),
        );
      });
    });

    describe('the caller session bridge', () => {
      beforeEach(() => reset());

      const journal = (): PolicyMediaCleanupJournalEntry => ({
        owner_type: 'offer',
        owner_id: new Types.ObjectId(),
        request_key: 'offer-delete:bridge:v1',
        payload_hash: 'a'.repeat(64),
        attempt_token: 'offer-delete:bridge:v1',
        reason: 'content-delete',
        asset: {
          provider: 'legacy-unverified',
          ownership: 'legacy-unverified',
          url: 'https://legacy.example/bridge.png',
          object_key: 'legacy-reference/bridge',
          sha256: 'b'.repeat(64),
          original_name: 'legacy-reference-bridge',
        },
        reconciliation_required: false,
      });

      it("commits with the caller's transaction", async () => {
        const session = await connection.startSession();
        try {
          await session.withTransaction(async () => {
            const row = await adapter().journalOnceInSession(
              journal(),
              session,
            );
            expect(row).toMatchObject({ status: 'pending' });
            // The caller's own session sees the row; nothing outside it does.
            await expect(cleanupRows()).resolves.toEqual([]);
          });
        } finally {
          await session.endSession();
        }
        await expect(cleanupRows()).resolves.toHaveLength(1);
      });

      it("rolls back when the caller's transaction throws after it", async () => {
        const session = await connection.startSession();
        const failure = new Error('the caller failed after the journal');
        try {
          await expect(
            session.withTransaction(async () => {
              await adapter().journalOnceInSession(journal(), session);
              throw failure;
            }),
          ).rejects.toBe(failure);
        } finally {
          await session.endSession();
        }
        await expect(cleanupRows()).resolves.toEqual([]);
      });

      it("hands the caller the store's own error, not DuplicateKeyError", async () => {
        const session = await connection.startSession();
        let caught: unknown;
        try {
          await session.withTransaction(async () => {
            await new MongoPolicyMediaCleanupAdapter(
              brokenCleanups,
              lifecycles,
              writeCommands,
            ).journalOnceInSession(journal(), session);
          });
        } catch (error) {
          caught = error;
        } finally {
          await session.endSession();
        }
        expect(caught).not.toBeInstanceOf(DuplicateKeyError);
        expect(typeof (caught as { code?: unknown }).code).toBe('number');
        await expect(cleanupRows()).resolves.toEqual([]);
      });

      it('with no session, writes outside any transaction', async () => {
        const row = await adapter().journalOnceInSession(journal(), undefined);
        expect(row).toMatchObject({ status: 'pending' });
        await expect(cleanupRows()).resolves.toHaveLength(1);
      });
    });
  },
);
