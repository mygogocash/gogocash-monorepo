import { ConflictException } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoAdminActivityAdapter } from './activity/admin-activity.mongo.adapter';
import { AdminActivityService } from './activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from './activity/schemas/admin-activity-event.schema';
import { AdminService } from './admin.service';
import { HQ_ACCESS } from './scope/admin-geo-scope';
import { MongoAdminAccountsAdapter } from './user-admin/admin-accounts.mongo.adapter';
import {
  UserAdmin,
  UserAdminSchema,
} from './user-admin/schemas/user-admin.schema';

/**
 * #6402 Part 19: the roster lock on a REAL MongoDB replica set, through the
 * accounts port and the transaction port. Two changes that would each leave
 * no superadmin start together: each is held where it takes the lock until
 * the other arrives there too, so both transactions are open. Each is then
 * held at its write for up to a second, waiting for the other.
 *
 * With the lock, the second change cannot pass its checks until the first
 * commits; it then counts one superadmin and is refused. So exactly one
 * change reaches the write in every round, one superadmin stays, and only
 * the committed change has an activity row. Without the lock, both read two
 * superadmins, both reach the write, and both commit (they write different
 * rows, so nothing else stops them). The refused change's run aborts, so
 * its take of the lock is undone too: the lock counts one take per round.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type AnyModel = Model<any>;

const ROUNDS = 3;
const WRITE_WAIT_MS = 1_000;
const START_WAIT_MS = 5_000;
const LOCKS = 'admin_security_locks';
const LOCK_ID = 'superadmin-roster';
const LAST_SUPERADMIN = 'At least one superadmin account must remain active.';
const ACTOR = {
  id: 'hq-actor',
  label: 'hq-actor@example.invalid',
  role: 'superadmin',
};

/**
 * Holds each caller until `parties` have arrived, or `waitMs` has passed.
 * `met` says whether every party arrived; `arrivals` counts the callers.
 */
function meetingPoint(parties: number, waitMs: number) {
  const state = { arrivals: 0, met: false };
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  const arrive = async () => {
    state.arrivals += 1;
    if (state.arrivals >= parties) {
      state.met = true;
      open();
    }
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      opened,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, waitMs);
      }),
    ]);
    clearTimeout(timer);
  };
  return { arrive, state };
}

describeLocalMongo(
  'AdminService on a real MongoDB: the roster lock keeps one superadmin (#6402 Part 19)',
  () => {
    jest.setTimeout(120_000);
    const database = `admin_roster_race_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let userAdminModel: AnyModel;
    let activityModel: AnyModel;

    /**
     * A service over the real adapters, whose port holds each change at the
     * lock until both have arrived (the start line) and at its write until
     * the other reaches its own write or a second has passed.
     */
    const racingService = () => {
      const adapter = new MongoAdminAccountsAdapter(
        userAdminModel as never,
        connection,
      );
      const start = meetingPoint(2, START_WAIT_MS);
      const write = meetingPoint(2, WRITE_WAIT_MS);
      const port = Object.create(adapter) as MongoAdminAccountsAdapter;
      const hold = (
        name: keyof MongoAdminAccountsAdapter,
        point: ReturnType<typeof meetingPoint>,
      ) => {
        const real = (
          adapter[name] as (...args: unknown[]) => Promise<unknown>
        ).bind(adapter);
        Object.defineProperty(port, name, {
          value: async (...args: unknown[]) => {
            await point.arrive();
            return real(...args);
          },
        });
      };
      hold('takeRosterLock', start);
      hold('updateRosterAccount', write);
      hold('deleteRosterAccount', write);
      // The roster methods read only these three fields; the fields are
      // private, so the object is typed as the service after it is built.
      const service: AdminService = Object.assign(
        Object.create(AdminService.prototype) as object,
        {
          accounts: port,
          transactions: new MongoTransactionAdapter(connection),
          adminActivity: new AdminActivityService(
            new MongoAdminActivityAdapter(activityModel as never),
          ),
        },
      ) as unknown as AdminService;
      return { service, start: start.state, write: write.state };
    };

    const seedRoster = async () => {
      const first = new Types.ObjectId();
      const second = new Types.ObjectId();
      await userAdminModel.collection.insertMany([
        {
          _id: first,
          username: 'Root One',
          email: 'root-one@example.invalid',
          password: 'synthetic-hash-one',
          role: 'superadmin',
        },
        {
          _id: second,
          username: 'Root Two',
          email: 'root-two@example.invalid',
          password: 'synthetic-hash-two',
          role: 'super_admin',
        },
        {
          _id: new Types.ObjectId(),
          username: 'Viewer',
          email: 'viewer@example.invalid',
          password: 'synthetic-hash-viewer',
          role: 'viewer',
        },
      ]);
      return [first.toHexString(), second.toHexString()] as const;
    };

    const superadmins = () =>
      userAdminModel.countDocuments({
        role: { $in: ['superadmin', 'super_admin'] },
      });
    const activityActions = async () =>
      (
        await activityModel
          .find()
          .select({ _id: 0, action: 1 })
          .lean<Array<{ action: string }>>()
          .exec()
      ).map((row) => row.action);
    const lockSequence = async () =>
      (
        await connection
          .collection<{ _id: string; sequence: number }>(LOCKS)
          .findOne({ _id: LOCK_ID })
      )?.sequence;

    /** One change committed, the other refused by the last-superadmin rule. */
    const expectOneCommitted = (outcomes: PromiseSettledResult<unknown>[]) => {
      const rejected = outcomes.filter(
        (o): o is PromiseRejectedResult => o.status === 'rejected',
      );
      expect({
        fulfilled: outcomes.length - rejected.length,
        refusals: rejected.map((o) => [
          o.reason instanceof ConflictException,
          (o.reason as Error).message,
        ]),
      }).toEqual({
        fulfilled: 1,
        refusals: [[true, LAST_SUPERADMIN]],
      });
    };

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      if (connection.db!.databaseName !== database) {
        throw new Error('refusing to run outside the throwaway database');
      }
      userAdminModel = connection.model(UserAdmin.name, UserAdminSchema);
      activityModel = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      );
      // A transaction cannot create a collection on every server version.
      await userAdminModel.createCollection();
      await activityModel.createCollection();
      await connection.db!.createCollection(LOCKS);
    });

    afterAll(async () => {
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
    });

    beforeEach(async () => {
      await userAdminModel.deleteMany({});
      await activityModel.deleteMany({});
      // The lock record exists, as it does once any roster change has run.
      await connection.collection(LOCKS).deleteMany({});
      await connection
        .collection<{ _id: string; sequence: number }>(LOCKS)
        .insertOne({ _id: LOCK_ID, sequence: 0 });
    });

    const rounds = Array.from({ length: ROUNDS }, (_, index) => index + 1);

    it.each(rounds)(
      'two deletes of the only two superadmins > both open their transactions > then one commits, the other is refused, and one superadmin stays (round %i)',
      async () => {
        const [first, second] = await seedRoster();
        const { service, start, write } = racingService();

        const outcomes = await Promise.allSettled([
          service.remove(first, ACTOR, HQ_ACCESS),
          service.remove(second, ACTOR, HQ_ACCESS),
        ]);

        expectOneCommitted(outcomes);
        expect(await superadmins()).toBe(1);
        expect(await activityActions()).toEqual(['admin_user.deleted']);
        expect(await lockSequence()).toBe(1);
        // Both changes were in their runs together, and only one passed
        // its checks to reach the write.
        expect(start.met).toBe(true);
        expect(write).toEqual({ arrivals: 1, met: false });
      },
    );

    it.each(rounds)(
      'two demotes of the only two superadmins > both open their transactions > then one commits, the other is refused, and one superadmin stays (round %i)',
      async () => {
        const [first, second] = await seedRoster();
        const { service, start, write } = racingService();

        const outcomes = await Promise.allSettled([
          service.update(first, { role: 'viewer' } as never, ACTOR, HQ_ACCESS),
          service.update(second, { role: 'viewer' } as never, ACTOR, HQ_ACCESS),
        ]);

        expectOneCommitted(outcomes);
        expect(await superadmins()).toBe(1);
        expect(await activityActions()).toEqual(['admin_role.changed']);
        expect(await lockSequence()).toBe(1);
        // Both changes were in their runs together, and only one passed
        // its checks to reach the write.
        expect(start.met).toBe(true);
        expect(write).toEqual({ arrivals: 1, met: false });
      },
    );

    it.each(rounds)(
      'a delete and a demote of the only two superadmins > both open their transactions > then one commits, the other is refused, and one superadmin stays (round %i)',
      async () => {
        const [first, second] = await seedRoster();
        const { service, start, write } = racingService();

        const outcomes = await Promise.allSettled([
          service.remove(first, ACTOR, HQ_ACCESS),
          service.update(second, { role: 'viewer' } as never, ACTOR, HQ_ACCESS),
        ]);

        expectOneCommitted(outcomes);
        expect(await superadmins()).toBe(1);
        expect(await activityActions()).toHaveLength(1);
        expect(await lockSequence()).toBe(1);
        // Both changes were in their runs together, and only one passed
        // its checks to reach the write.
        expect(start.met).toBe(true);
        expect(write).toEqual({ arrivals: 1, met: false });
      },
    );
  },
);
