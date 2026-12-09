import mongoose, { type Connection, type Model } from 'mongoose';

import {
  UserAdmin,
  UserAdminSchema,
} from 'src/admin/user-admin/schemas/user-admin.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoAdminEmailRosterAdapter } from './admin-email-roster.mongo.adapter';
import { describeAdminEmailRosterPortContract } from './admin-email-roster.port.contract';

/**
 * #6400 Part 24b: the admin email screen's roster read on a REAL MongoDB
 * replica set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI
 * (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type CommandEvent = {
  commandName: string;
  command: Record<string, unknown>;
};

describeLocalMongo(
  'MongoAdminEmailRosterAdapter on a real MongoDB (#6400 Part 24b)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_admin_email_roster_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let admins: Model<UserAdmin>;
    let broken: Model<UserAdmin>;
    let downSample: unknown;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      admins = connection.model(
        UserAdmin.name,
        UserAdminSchema,
      ) as unknown as Model<UserAdmin>;
      await admins.createCollection();
      await createFailingView(
        connection,
        admins.collection.name,
        'useradmins_failing',
      );
      broken = connection.model(
        `${UserAdmin.name}Failing`,
        UserAdminSchema,
        'useradmins_failing',
      ) as unknown as Model<UserAdmin>;
      try {
        await broken.findOne({}).lean();
      } catch (error) {
        downSample = error;
      }
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const sameFailure = (error: unknown): boolean =>
      error instanceof Error &&
      downSample instanceof Error &&
      error.constructor === downSample.constructor &&
      (error as { code?: unknown }).code ===
        (downSample as { code?: unknown }).code;

    describeAdminEmailRosterPortContract('MongoDB', () => ({
      port: () => new MongoAdminEmailRosterAdapter(admins as never),
      reset: async () => {
        await connection.collection(admins.collection.name).deleteMany({});
      },
      storeAdmins: async (...rows) => {
        if (rows.length === 0) return;
        await connection
          .collection(admins.collection.name)
          .insertMany(rows.map((row) => ({ ...row })));
      },
      brokenPort: () => new MongoAdminEmailRosterAdapter(broken as never),
      isStoreDownError: sameFailure,
    }));

    it('reads the useradmins collection, and the failing view refuses reads with a server error (the broken port is real)', () => {
      expect(admins.collection.collectionName).toBe('useradmins');
      expect(downSample).toBeInstanceOf(Error);
      expect((downSample as { code?: unknown }).code).toEqual(
        expect.any(Number),
      );
    });

    it('on MongoDB only: listOpsRoutingAdmins sends one find on useradmins by role, projecting email and role without the id', async () => {
      const seen: CommandEvent[] = [];
      const client = connection.getClient();
      const listen = (event: CommandEvent) => {
        if (event.commandName === 'find') seen.push(event);
      };
      client.on('commandStarted', listen);
      try {
        await new MongoAdminEmailRosterAdapter(
          admins as never,
        ).listOpsRoutingAdmins(['superadmin', 'accountant']);
      } finally {
        client.off('commandStarted', listen);
      }
      expect(seen).toHaveLength(1);
      expect(seen[0].command.find).toBe('useradmins');
      expect(seen[0].command.filter).toEqual({
        role: { $in: ['superadmin', 'accountant'] },
      });
      expect(seen[0].command.projection).toEqual({ _id: 0, email: 1, role: 1 });
      expect(seen[0].command.limit).toBeUndefined();
    });
  },
);
