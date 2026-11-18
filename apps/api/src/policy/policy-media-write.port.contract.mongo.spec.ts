import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoPolicyMediaWriteAdapter } from './policy-media-write.mongo.adapter';
import { describePolicyMediaWritePortContract } from './policy-media-write.port.contract';
import {
  PolicyMediaWriteCommand,
  PolicyMediaWriteCommandSchema,
} from './schemas/policy-media-write-command.schema';

/**
 * #6462 Part 6. The media write command port on a real replica set. A
 * failing view is the store failure: this server has no fail points.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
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
  'MongoPolicyMediaWriteAdapter on a real MongoDB (#6462 Part 6)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_policy_media_write_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let commands: Model<PolicyMediaWriteCommand>;
    let brokenCommands: Model<PolicyMediaWriteCommand>;

    const adapter = () => new MongoPolicyMediaWriteAdapter(commands);

    async function reset(): Promise<void> {
      await commands.collection.deleteMany({});
    }

    async function commandRows(): Promise<Array<Record<string, unknown>>> {
      const rows = await commands.collection
        .find({}, { sort: { _id: 1 } })
        .toArray();
      return rows.map((row) => withoutBookkeeping(row));
    }

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          serverSelectionTimeoutMS: 10_000,
        })
        .asPromise();
      commands = connection.model(
        PolicyMediaWriteCommand.name,
        PolicyMediaWriteCommandSchema,
      );
      await commands.createCollection();
      await commands.createIndexes();
      await createFailingView(connection, commands.collection.name, WRITE_VIEW);
      brokenCommands = connection.model(
        'PolicyMediaWriteCommandFailing',
        PolicyMediaWriteCommandSchema,
        WRITE_VIEW,
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describePolicyMediaWritePortContract('MongoDB', () => ({
      port: adapter,
      transactions: () => new MongoTransactionAdapter(connection),
      brokenPort: () => new MongoPolicyMediaWriteAdapter(brokenCommands),
      reset,
      newId: () => new Types.ObjectId(),
      sameId: (left, right) =>
        left instanceof Types.ObjectId &&
        right instanceof Types.ObjectId &&
        left.equals(right),
      storeCommands: async (rows) => {
        if (rows.length > 0) await commands.collection.insertMany(rows);
      },
      commandRows,
    }));

    describe('the command collection', () => {
      it('pins the collection name and the unique request key', async () => {
        expect(commands.collection.name).toBe('policy_media_write_commands');
        const indexes = await commands.collection.indexes();
        expect(indexes).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              name: 'request_key_1',
              unique: true,
              key: { request_key: 1 },
            }),
          ]),
        );
      });
    });

    describe('MongoDB only', () => {
      beforeEach(() => reset());

      const stored = () => ({
        _id: new Types.ObjectId(),
        request_key: 'offer-update:primary-read:media',
        payload_hash: 'e'.repeat(64),
        owner_type: 'offer',
        owner_id: new Types.ObjectId(),
        operation: 'offer-update',
        status: 'committed',
        attempt_token: 'attempt-primary',
        attempts: 1,
        planned_assets: [],
      });

      it('the replay and attempt reads ask for the primary, where a plain read of a model that reads from a secondary finds no server', async () => {
        const row = stored();
        await commands.collection.insertOne(row);
        const secondary = await mongoose
          .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 1_500,
          })
          .asPromise();
        try {
          // The model's own default read preference is a secondary; only a
          // query that asks for the primary overrides it.
          const schema = PolicyMediaWriteCommandSchema.clone();
          schema.set('read', 'secondary');
          const model = secondary.model(
            PolicyMediaWriteCommand.name,
            schema,
          ) as unknown as Model<PolicyMediaWriteCommand>;
          const onSecondary = new MongoPolicyMediaWriteAdapter(model);

          await expect(
            onSecondary.commandFor(row.request_key),
          ).resolves.toMatchObject({ attempt_token: row.attempt_token });
          await expect(
            onSecondary.attemptCommand(
              row.request_key,
              row.payload_hash,
              row.attempt_token,
            ),
          ).resolves.toMatchObject({ status: 'committed' });
          // The control: this one-member replica set has no secondary, so a
          // read that does not ask for the primary finds no server.
          await expect(
            model.findOne({ request_key: row.request_key }).lean(),
          ).rejects.toThrow(/selection|secondary|No server/i);
        } finally {
          await secondary.close();
        }
      });

      it("the journal's duplicate keeps the store's own E11000 as its cause", async () => {
        await commands.collection.insertOne(stored());
        const run = new MongoTransactionAdapter(connection);

        const caught = await run
          .run((tx) =>
            adapter().journalUploading(
              {
                request_key: 'offer-update:primary-read:media',
                payload_hash: 'e'.repeat(64),
                owner_type: 'offer',
                owner_id: new Types.ObjectId(),
                operation: 'offer-update',
                attempt_token: 'attempt-second',
                lease_expires_at: new Date(),
                planned_assets: [],
              },
              tx,
            ),
          )
          .catch((error: unknown) => error);

        expect(caught).toBeInstanceOf(DuplicateKeyError);
        expect((caught as DuplicateKeyError).cause).toMatchObject({
          code: 11000,
        });
      });

      it('the reads answer plain rows, not documents', async () => {
        const row = stored();
        await commands.collection.insertOne(row);

        const replay = await adapter().commandFor(row.request_key);
        const attempt = await adapter().attemptCommand(
          row.request_key,
          row.payload_hash,
          row.attempt_token,
        );

        for (const found of [replay, attempt]) {
          expect(Object.getPrototypeOf(found)).toBe(Object.prototype);
          expect(found).not.toHaveProperty('$__');
        }
      });
    });
  },
);
