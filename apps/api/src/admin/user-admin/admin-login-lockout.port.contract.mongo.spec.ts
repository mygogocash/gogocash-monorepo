import mongoose, { type Connection } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { ADMIN_LOGIN_FAILURES_COLLECTION } from './admin-login-lockout';
import { MongoAdminLoginLockoutAdapter } from './admin-login-lockout.mongo.adapter';
import {
  describeAdminLoginLockoutPortContract,
  type AdminLoginLockoutContractHarness,
} from './admin-login-lockout.port.contract';

/**
 * #6402 Part 16: the sign-in lockout port's contract on a real replica set
 * (`npm run test:mongo -w gogocash-api`; skipped without one), on a
 * connection that neither builds indexes nor creates collections by itself.
 * Rows go in through the driver, as given. The broken store is a second
 * database on the same server whose `admin_login_failures` is a view that
 * fails every read and refuses every write and index.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'AdminLoginLockoutPort on a real MongoDB (#6402 Part 16)',
  () => {
    jest.setTimeout(120_000);
    const database = `admin_login_lockout_port_6402_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let broken: Connection;
    const downCodes = new Set<number>();

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      await connection.db!.createCollection(ADMIN_LOGIN_FAILURES_COLLECTION);
      broken = connection.useDb(`${database}_broken`, { useCache: false });
      await createFailingView(
        broken,
        `${ADMIN_LOGIN_FAILURES_COLLECTION}_source`,
        ADMIN_LOGIN_FAILURES_COLLECTION,
      );
      const view = () => broken.db!.collection(ADMIN_LOGIN_FAILURES_COLLECTION);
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
      await sample(() => view().findOne({ _id: 'sample' as never }));
      await sample(() =>
        view().insertOne({ _id: 'sample', failures: 1 } as never),
      );
      await sample(() =>
        view().updateOne(
          { _id: 'sample' as never, failures: 1 },
          { $set: { failures: 2 } },
        ),
      );
      await sample(() => view().deleteOne({ _id: 'sample' as never }));
      await sample(() => view().deleteMany({ account: 'sample' }));
      await sample(() =>
        view().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      );
    });

    afterAll(async () => {
      await broken?.dropDatabase().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const col = () =>
      connection.db!.collection(ADMIN_LOGIN_FAILURES_COLLECTION);

    const harness = (): AdminLoginLockoutContractHarness => ({
      port: () => new MongoAdminLoginLockoutAdapter(connection),
      reset: async () => {
        await col().deleteMany({});
        await col().dropIndexes();
      },
      store: async (rows) => {
        if (rows.length === 0) return;
        await col().insertMany(rows.map((row) => ({ ...row })) as never[]);
      },
      stored: async () =>
        (await col().find().toArray()) as unknown as Array<
          Record<string, unknown>
        >,
      indexes: async () =>
        (await col().indexes())
          .filter((index) => index.name !== '_id_')
          .map((index) => ({
            key: { ...index.key },
            ...(index.expireAfterSeconds === undefined
              ? {}
              : { forgetAfterSeconds: index.expireAfterSeconds }),
            ...(index.partialFilterExpression === undefined
              ? {}
              : { partialFilter: index.partialFilterExpression }),
            ...(index.unique ? { unique: true } : {}),
          })),
      brokenPort: () => new MongoAdminLoginLockoutAdapter(broken),
      isStoreDownError: (error) => {
        const code = (error as { code?: unknown } | null)?.code;
        return typeof code === 'number' && downCodes.has(code);
      },
    });

    describeAdminLoginLockoutPortContract('MongoDB', harness);

    describe('on MongoDB only', () => {
      it('keeps the streaks in admin_login_failures', async () => {
        await harness().reset();
        expect(ADMIN_LOGIN_FAILURES_COLLECTION).toBe('admin_login_failures');
        await new MongoAdminLoginLockoutAdapter(connection).insertStreak(
          'a'.repeat(64),
          {
            failures: 1,
            lockedUntil: null,
            expiresAt: new Date('2099-11-24T05:00:00.000Z'),
          },
        );
        expect(
          await connection
            .db!.collection('admin_login_failures')
            .countDocuments({}),
        ).toBe(1);
      });
    });
  },
);
