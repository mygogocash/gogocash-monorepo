import mongoose, { type Connection, type Model, type Schema } from 'mongoose';

import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from 'src/user/schemas/user-my-cashback.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { Conversion, ConversionSchema } from './schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from './schemas/feeRate.schema';
import { Withdraw, WithdrawSchema } from './schemas/withdraw.schema';
import { MongoWithdrawReadAdapter } from './withdraw-read.mongo.adapter';
import {
  describeWithdrawReadPortContract,
  type WithdrawReadStoreKind,
} from './withdraw-read.port.contract';

/**
 * #6405 Part 24: the withdraw read port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The connection sets `autoIndex: false` and `autoCreate: false`, as the API
 * does, and the collections are created here. Nothing here writes through
 * the port, so no index is built: the reads need none to answer.
 *
 * The broken port runs on a second database in which each collection is a
 * view under its real name that fails every read, so the adapter meets a
 * real store failure and not a stub. The collection names, and each command
 * as it goes on the wire (main's key order, no time limit), are pinned here
 * too.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const { EJSON } = mongoose.mongo.BSON;

const SCHEMAS: Record<WithdrawReadStoreKind, [string, Schema]> = {
  users: [User.name, UserSchema],
  feeRates: [FeeRate.name, FeeRateSchema],
  conversions: [Conversion.name, ConversionSchema],
  offers: [Offer.name, OfferSchema],
  withdraws: [Withdraw.name, WithdrawSchema],
  walletAdjustments: [WalletAdjustment.name, WalletAdjustmentSchema],
  myCashbackAccounts: [UserMyCashback.name, UserMyCashbackSchema],
};
const KINDS = Object.keys(SCHEMAS) as WithdrawReadStoreKind[];

type Models = Record<WithdrawReadStoreKind, Model<unknown>>;

function modelsOn(connection: Connection): Models {
  return Object.fromEntries(
    KINDS.map((kind) => [kind, connection.model(...SCHEMAS[kind])]),
  ) as unknown as Models;
}

const adapterOn = (models: Models) =>
  new MongoWithdrawReadAdapter(
    models.users as never,
    models.feeRates as never,
    models.conversions as never,
    models.withdraws as never,
    models.walletAdjustments as never,
    models.myCashbackAccounts as never,
  );

describeLocalMongo(
  'MongoWithdrawReadAdapter on a real MongoDB (#6405 Part 24)',
  () => {
    jest.setTimeout(60_000);
    // A database name holds at most 63 characters; `_broken` is added below.
    const database = `withdraw_read_6405_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;
    const commands: Array<Record<string, unknown>> = [];

    const collectionOf = (kind: WithdrawReadStoreKind): string =>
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
        if (event.databaseName !== database) return;
        if (event.commandName !== 'find' && event.commandName !== 'aggregate')
          return;
        commands.push(event.command as Record<string, unknown>);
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

    describeWithdrawReadPortContract('MongoDB', () => ({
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
      it('reads the collections the balance gate always read', () => {
        expect(
          Object.fromEntries(KINDS.map((k) => [k, collectionOf(k)])),
        ).toEqual({
          users: 'users',
          feeRates: 'feerates',
          conversions: 'conversions',
          offers: 'offers',
          withdraws: 'withdraws',
          walletAdjustments: 'walletadjustments',
          myCashbackAccounts: 'usermycashbacks',
        });
      });

      it('sends each read on the wire as main sends it: same keys in the same order, no time limit', async () => {
        const port = adapterOn(models);
        const member = new mongoose.Types.ObjectId('64052401000000000000abc1');
        const account = new mongoose.Types.ObjectId('640524030000000000000001');
        commands.length = 0;

        await port.findMember(member.toHexString());
        await port.findFeeRate();
        await port.withdrawableConversions(member, null, 1000);
        await port.reservedWithdrawals(member);
        await port.walletAdjustments(member);
        await port.findMyCashbackAccount(account.toHexString());
        await port.findMyCashbackOwner(account);
        await port.myCashbackAccounts([account]);
        await port.myCashbackReservedWithdrawals([account]);

        const wire = commands.map((command) => {
          const name = command.find ? 'find' : 'aggregate';
          return {
            command: `${name} ${String(command[name])}`,
            maxTimeMS: command.maxTimeMS,
            limit: command.limit,
            query: EJSON.stringify(
              name === 'find'
                ? command.filter
                : (command.pipeline as unknown[]).map(
                    (stage) => Object.keys(stage as object)[0],
                  ),
            ),
          };
        });
        const oid = (id: mongoose.Types.ObjectId) =>
          `{"$oid":"${id.toHexString()}"}`;
        const reserved =
          '{"$in":["pending","awaiting_payout_details","approved","paid","completed"]}';
        expect(wire).toEqual([
          {
            command: 'find users',
            maxTimeMS: undefined,
            limit: 1,
            query: `{"_id":${oid(member)}}`,
          },
          {
            command: 'find feerates',
            maxTimeMS: undefined,
            limit: 1,
            query: '{}',
          },
          {
            command: 'aggregate conversions',
            maxTimeMS: undefined,
            limit: undefined,
            query: '["$match","$lookup","$unwind","$addFields"]',
          },
          {
            command: 'find withdraws',
            maxTimeMS: undefined,
            limit: undefined,
            query: `{"user_id":${oid(member)},"mycashback_id":[],"status":${reserved}}`,
          },
          {
            command: 'find walletadjustments',
            maxTimeMS: undefined,
            limit: undefined,
            query: `{"user_id":${oid(member)}}`,
          },
          {
            command: 'find usermycashbacks',
            maxTimeMS: undefined,
            limit: 1,
            query: `{"_id":${oid(account)}}`,
          },
          {
            command: 'find users',
            maxTimeMS: undefined,
            limit: 1,
            query: `{"mycashback_linked_ids":${oid(account)}}`,
          },
          {
            command: 'find usermycashbacks',
            maxTimeMS: undefined,
            limit: undefined,
            query: `{"_id":{"$in":[${oid(account)}]}}`,
          },
          {
            command: 'find withdraws',
            maxTimeMS: undefined,
            limit: undefined,
            query: `{"mycashback_id":{"$in":[${oid(account)}]},"status":${reserved},"mycashback_voided_at":null}`,
          },
        ]);
      });
    });
  },
);
