import mongoose, { Types, type Connection } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoAdminGuardAccountsAdapter } from './admin-guard-accounts.mongo.adapter';
import {
  describeAdminGuardAccountsPortContract,
  type AdminGuardAccountsContractHarness,
} from './admin-guard-accounts.port.contract';
import { USER_ADMIN_COLLECTION } from './schemas/user-admin.schema';

/**
 * #6402 Part 15: the admin auth guard's port contract on a real replica set
 * (`npm run test:mongo -w gogocash-api`; skipped without one), on a
 * connection that neither builds indexes nor creates collections by itself.
 * Rows go in through the driver, as given. The broken store is a second
 * database on the same server whose `useradmins` is a view that fails every
 * read.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Driver metadata excluded from the command-shape comparison. */
const DRIVER_KEYS = new Set([
  'lsid',
  '$db',
  '$clusterTime',
  'apiVersion',
  'apiStrict',
  'apiDeprecationErrors',
]);

describeLocalMongo(
  'AdminGuardAccountsPort on a real MongoDB (#6402 Part 15)',
  () => {
    jest.setTimeout(120_000);
    const database = `admin_guard_accounts_port_6402_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let broken: Connection;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      await connection.db!.createCollection(USER_ADMIN_COLLECTION);
      broken = connection.useDb(`${database}_broken`, { useCache: false });
      await createFailingView(
        broken,
        `${USER_ADMIN_COLLECTION}_source`,
        USER_ADMIN_COLLECTION,
      );
    });

    afterAll(async () => {
      await broken?.dropDatabase().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const col = () => connection.db!.collection(USER_ADMIN_COLLECTION);

    const harness = (): AdminGuardAccountsContractHarness => ({
      port: () => new MongoAdminGuardAccountsAdapter(connection),
      reset: async () => {
        await col().deleteMany({});
      },
      store: async (rows) => {
        if (rows.length === 0) return;
        await col().insertMany(
          rows.map((row) => ({
            ...row,
            _id: new Types.ObjectId(row._id),
          })) as never[],
        );
      },
      idOf: (hex) => new Types.ObjectId(hex),
      countReads: async (run) => {
        let reads = 0;
        const listen = (event: {
          commandName: string;
          databaseName: string;
        }) => {
          if (event.commandName === 'find' && event.databaseName === database) {
            reads += 1;
          }
        };
        const client = connection.getClient();
        client.on('commandStarted', listen);
        try {
          await run();
          return reads;
        } finally {
          client.off('commandStarted', listen);
        }
      },
      observeStoreFailure: async (run) => {
        const failures: unknown[] = [];
        const listen = (event: { commandName: string; failure: unknown }) => {
          if (event.commandName === 'find') failures.push(event.failure);
        };
        const client = broken.getClient();
        client.on('commandFailed', listen);
        try {
          const result = await run(new MongoAdminGuardAccountsAdapter(broken));
          expect(failures).toHaveLength(1);
          const [storeError] = failures;
          expect(storeError).toBeInstanceOf(mongoose.mongo.MongoServerError);
          expect(storeError).toHaveProperty(
            'message',
            expect.stringContaining("can't $divide by zero"),
          );
          return { result, storeError: storeError as Error };
        } finally {
          client.off('commandFailed', listen);
        }
      },
    });

    describeAdminGuardAccountsPortContract('MongoDB', harness);

    describe('on MongoDB only', () => {
      it("sends main's one find on useradmins: the id as an ObjectId, the five fields in order, one row", async () => {
        await col().deleteMany({});
        const hex = '15ac00000000000000000002';
        const sent: Array<Record<string, unknown>> = [];
        const listen = (event: {
          commandName: string;
          command: Record<string, unknown>;
        }) => {
          if (event.commandName === 'find') sent.push(event.command);
        };
        const client = connection.getClient();
        client.on('commandStarted', listen);
        try {
          await new MongoAdminGuardAccountsAdapter(
            connection,
          ).findAdminForRequest(hex);
        } finally {
          client.off('commandStarted', listen);
        }
        expect(USER_ADMIN_COLLECTION).toBe('useradmins');
        expect(sent).toHaveLength(1);
        const [command] = sent;
        expect(
          Object.keys(command).filter((key) => !DRIVER_KEYS.has(key)),
        ).toEqual(['find', 'filter', 'projection', 'limit', 'singleBatch']);
        expect(command.find).toBe('useradmins');
        expect(command.filter).toStrictEqual({ _id: new Types.ObjectId(hex) });
        expect(Object.entries(command.projection as object)).toEqual([
          ['email', 1],
          ['username', 1],
          ['role', 1],
          ['session_version', 1],
          ['scope', 1],
        ]);
        expect(command.limit).toBe(1);
        expect(command.singleBatch).toBe(true);
      });
    });
  },
);
