import mongoose, { type Connection, type Model, type Schema } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from 'src/withdraw/schemas/withdrawMethod.schema';
import {
  MembershipTier,
  MembershipTierSchema,
} from '../membership/schemas/membership-tier.schema';
import {
  Membership,
  MembershipSchema,
} from '../membership/schemas/membership.schema';
import {
  UserAdmin,
  UserAdminSchema,
} from '../user-admin/schemas/user-admin.schema';

import { MongoMemberMergeAdapter } from './member-merge.mongo.adapter';
import {
  describeMemberMergePortContract,
  type MemberMergeStoreKind,
} from './member-merge.port.contract';

/**
 * #6405 Part 5: the member-merge port on a REAL MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The connection sets `autoIndex: false` and `autoCreate: false`, as the API
 * does, and the collections are created here. Nothing here writes through
 * the port, so no index is built: the reads need none to answer.
 *
 * The broken port runs on a second database in which each collection is a
 * view under its real name that fails every read, so the adapter meets a
 * real store failure and not a stub. The collection names, and the 5-second
 * limit each read carries on the wire, are pinned here too.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const SCHEMAS: Record<MemberMergeStoreKind, [string, Schema]> = {
  users: [User.name, UserSchema],
  withdraws: [Withdraw.name, WithdrawSchema],
  withdrawMethods: [WithdrawMethod.name, WithdrawMethodSchema],
  conversions: [Conversion.name, ConversionSchema],
  points: [Point.name, PointSchema],
  memberships: [Membership.name, MembershipSchema],
  tiers: [MembershipTier.name, MembershipTierSchema],
  admins: [UserAdmin.name, UserAdminSchema],
};
const KINDS = Object.keys(SCHEMAS) as MemberMergeStoreKind[];

type Models = Record<MemberMergeStoreKind, Model<unknown>>;

function modelsOn(connection: Connection): Models {
  return Object.fromEntries(
    KINDS.map((kind) => [kind, connection.model(...SCHEMAS[kind])]),
  ) as unknown as Models;
}

const adapterOn = (models: Models) =>
  new MongoMemberMergeAdapter(
    models.users as never,
    models.withdraws as never,
    models.withdrawMethods as never,
    models.conversions as never,
    models.points as never,
    models.memberships as never,
    models.tiers as never,
    models.admins as never,
  );

describeLocalMongo(
  'MongoMemberMergeAdapter on a real MongoDB (#6405 Part 5)',
  () => {
    jest.setTimeout(60_000);
    // A database name holds at most 63 characters; `_broken` is added below.
    const database = `member_merge_6405_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;
    const commands: Array<{ name: string; maxTimeMS: unknown }> = [];

    const collectionOf = (kind: MemberMergeStoreKind): string =>
      models[kind].collection.collectionName;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      connection.getClient().on('commandStarted', (event) => {
        const command = event.command as Record<string, unknown>;
        const collection = command[event.commandName];
        if (event.databaseName !== database) return;
        if (event.commandName !== 'find' && event.commandName !== 'aggregate')
          return;
        commands.push({
          name: `${event.commandName} ${String(collection)}`,
          maxTimeMS: command.maxTimeMS,
        });
      });
      models = modelsOn(connection);
      for (const kind of KINDS) {
        await connection.db!.createCollection(collectionOf(kind));
      }

      brokenConnection = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_broken`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      brokenModels = modelsOn(brokenConnection);
      await brokenConnection.db!.createCollection('failing_source');
      for (const kind of KINDS) {
        await createFailingView(
          brokenConnection,
          'failing_source',
          collectionOf(kind),
        );
      }
    });

    afterAll(async () => {
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await brokenConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeMemberMergePortContract('MongoDB', () => ({
      port: () => adapterOn(models),
      reset: async () => {
        for (const kind of KINDS) {
          await connection.collection(collectionOf(kind)).deleteMany({});
        }
      },
      store: async (kind, ...rows) => {
        if (rows.length === 0) return;
        await connection
          .collection(collectionOf(kind))
          .insertMany(rows.map((row) => ({ ...row })) as never);
      },
      brokenPort: () => adapterOn(brokenModels),
    }));

    describe('what only a real store shows', () => {
      it('reads the collections the preview always read', () => {
        expect(
          Object.fromEntries(KINDS.map((k) => [k, collectionOf(k)])),
        ).toEqual({
          users: 'users',
          withdraws: 'withdraws',
          withdrawMethods: 'withdrawmethods',
          conversions: 'conversions',
          points: 'points',
          memberships: 'memberships',
          tiers: 'membershiptiers',
          admins: 'useradmins',
        });
      });

      it('sends every read to the server with a 5-second limit', async () => {
        const port = adapterOn(models);
        const hex = '64050501000000000000abc1';
        commands.length = 0;

        await port.findMember(hex, 'facts');
        await port.countConversions(hex);
        await port.countInvitedFriends(hex);
        await port.withdrawalStatuses(hex);
        await port.countPayoutMethods(hex);
        await port.pointMovements(hex, new Date(0), new Date());
        await port.memberships(hex);
        await port.membershipTierName(hex);
        await port.adminUsername(hex);

        expect(commands).toEqual([
          { name: 'find users', maxTimeMS: 5_000 },
          { name: 'aggregate conversions', maxTimeMS: 5_000 },
          { name: 'aggregate users', maxTimeMS: 5_000 },
          { name: 'find withdraws', maxTimeMS: 5_000 },
          { name: 'aggregate withdrawmethods', maxTimeMS: 5_000 },
          { name: 'find points', maxTimeMS: 5_000 },
          { name: 'find memberships', maxTimeMS: 5_000 },
          { name: 'find membershiptiers', maxTimeMS: 5_000 },
          { name: 'find useradmins', maxTimeMS: 5_000 },
        ]);
      });
    });
  },
);
