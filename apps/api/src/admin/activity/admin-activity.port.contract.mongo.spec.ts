import mongoose, { mongo, type Connection, type Model } from 'mongoose';

import {
  MongoTransactionAdapter,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';

import { MongoAdminActivityAdapter } from './admin-activity.mongo.adapter';
import { describeAdminActivityPortContract } from './admin-activity.port.contract';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from './schemas/admin-activity-event.schema';

/**
 * #6402 Part 3: the admin audit log port's contract on a real replica set
 * (`npm run test:mongo -w gogocash-api`; skipped without one). The model is
 * the schema's own, on a connection that neither builds indexes nor creates
 * collections by itself. Rows go in through the driver, as given. The broken
 * store is a view over the collection that fails every read and refuses
 * every write, in a transaction and outside one.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('AdminActivityPort on a real MongoDB (#6402 Part 3)', () => {
  jest.setTimeout(120_000);
  const database = `admin_activity_port_6402_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let events: Model<AdminActivityEvent>;
  let broken: Model<AdminActivityEvent>;
  const downCodes = new Set<number>();

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    events = connection.model(
      AdminActivityEvent.name,
      AdminActivityEventSchema,
    );
    await events.createCollection();
    const name = `${events.collection.name}_failing`;
    await createFailingView(connection, events.collection.name, name);
    broken = connection.model(
      `${AdminActivityEvent.name}Failing`,
      AdminActivityEventSchema,
      name,
    );

    // The codes the broken store fails with, one sample of each call shape.
    const sample = async (run: () => Promise<unknown>) => {
      const error = await run().then(
        () => {
          throw new Error('the failing view answered');
        },
        (thrown: unknown) => thrown as { code?: unknown },
      );
      if (typeof error.code !== 'number') throw error;
      downCodes.add(error.code);
    };
    const row = {
      occurred_at: new Date(),
      actor_type: 'system',
      action: 'sample',
      entity_type: 'sample',
      summary: 'sample',
    } as const;
    await sample(() => broken.find({}).lean().exec());
    await sample(() => broken.countDocuments({}).exec());
    await sample(() => broken.create(row));
    const session = await connection.startSession();
    try {
      await sample(() =>
        session.withTransaction(() => broken.create([row], { session })),
      );
    } finally {
      await session.endSession();
    }
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describeAdminActivityPortContract('MongoDB', () => ({
    port: () => new MongoAdminActivityAdapter(events),
    transactions: () => new MongoTransactionAdapter(connection),
    reset: async () => {
      await events.collection.deleteMany({});
    },
    store: async (rows) => {
      if (rows.length) {
        await events.collection.insertMany(
          rows.map((row) => ({ ...row })) as never[],
        );
      }
    },
    stored: () => storedRows(connection, events.collection.name),
    idOf: (hex) => new mongoose.Types.ObjectId(hex),
    brokenPort: () => new MongoAdminActivityAdapter(broken),
    isStoreDownError: (error) => {
      const code = (error as { code?: unknown } | null)?.code;
      return typeof code === 'number' && downCodes.has(code);
    },
    callerTransaction: async (fn) => {
      const session = await connection.startSession();
      try {
        session.startTransaction();
        try {
          await fn(mongoTokenFor(session));
        } catch (error) {
          await session.abortTransaction();
          throw error;
        }
        await session.commitTransaction();
      } finally {
        await session.endSession();
      }
    },
    idleSession: async (fn) => {
      const session = await connection.startSession();
      try {
        await fn(session);
      } finally {
        await session.endSession();
      }
    },
  }));

  describe('on MongoDB only', () => {
    const row = (summary: string) => ({
      occurred_at: new Date('2026-11-15T07:08:00.000Z'),
      actor_type: 'system' as const,
      action: 'job.ran',
      entity_type: 'job',
      summary,
      metadata: { market: 'TH' },
    });
    const summaries = async () =>
      (await storedRows(connection, events.collection.name)).map(
        (stored) => stored.summary,
      );

    beforeEach(async () => {
      await events.collection.deleteMany({});
    });

    it('reads and writes the collection the schema names', () => {
      expect(events.collection.name).toBe('admin_activity_events');
    });

    it('overlapping caller transactions commit and abort only their own rows', async () => {
      const port = new MongoAdminActivityAdapter(events);
      const first = await connection.startSession();
      const second = await connection.startSession();
      try {
        first.startTransaction();
        await port.insertRequiredChange(row('first'), mongoTokenFor(first));
        second.startTransaction();
        await port.insertRequiredChange(row('second'), mongoTokenFor(second));
        expect(await summaries()).toStrictEqual([]);
        await second.commitTransaction();
        expect(await summaries()).toStrictEqual(['second']);
        await first.abortTransaction();
        expect(await summaries()).toStrictEqual(['second']);
      } finally {
        await second.endSession();
        await first.endSession();
      }
    });

    it('a caller transaction the driver retries after the insert keeps one row', async () => {
      const port = new MongoAdminActivityAdapter(events);
      const session = await connection.startSession();
      let attempts = 0;
      try {
        await session.withTransaction(async () => {
          attempts += 1;
          await port.insertRequiredChange(
            row('retried'),
            mongoTokenFor(session),
          );
          if (attempts === 1) {
            const error = new mongo.MongoServerError({
              message: 'Synthetic failure after the audit insert',
              code: 112,
            });
            error.addErrorLabel('TransientTransactionError');
            throw error;
          }
        });
      } finally {
        await session.endSession();
      }
      expect(attempts).toBe(2);
      expect(await summaries()).toStrictEqual(['retried']);
    });

    it('an idle caller session carries the insert', async () => {
      const port = new MongoAdminActivityAdapter(events);
      const session = await connection.startSession();
      const lsids: string[] = [];
      const client = connection.getClient();
      const observe = ({ commandName, command }: mongo.CommandStartedEvent) => {
        if (
          commandName === 'insert' &&
          command.insert === events.collection.name
        ) {
          lsids.push(mongo.BSON.EJSON.stringify(command.lsid));
        }
      };
      client.on('commandStarted', observe);
      try {
        await port.insertRequiredChange(row('idle'), null, session);
      } finally {
        client.off('commandStarted', observe);
        await session.endSession();
      }
      expect(lsids).toStrictEqual([mongo.BSON.EJSON.stringify(session.id)]);
      expect(await summaries()).toStrictEqual(['idle']);
    });
  });
});
