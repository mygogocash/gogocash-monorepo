import mongoose, {
  type Connection,
  type Model,
  type Schema,
  type Types,
} from 'mongoose';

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

import {
  buildConversionMaxCapExpression,
  buildConversionOfferLookupVariables,
  buildConversionPolicyResolvedExpression,
} from './conversion-offer-identity.util';
import { buildWithdrawableUserConversionsFilter } from './conversion-user-id.util';
import { Conversion, ConversionSchema } from './schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from './schemas/feeRate.schema';
import { Withdraw, WithdrawSchema } from './schemas/withdraw.schema';
import { describeWithdrawReadSwitch } from './testing/withdraw-read-switch.scenarios';
import { upsizeMaxCapEnforceFromEnv } from './upsize-max-cap';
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
 * as it goes on the wire (main's filter and pipeline in main's key order,
 * and every option it carries besides what the driver adds), are pinned here
 * too.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const { EJSON } = mongoose.mongo.BSON;

/**
 * The pipeline `WithdrawService.checkWithdraw` sends for the member's
 * withdrawable conversions (`withdraw.service.ts`, the `aggregate` in
 * `checkWithdraw`), key for key, built by the helpers main calls. The adapter
 * is compared with it in key order. (Written out in the fake spec too: a spec
 * file exports nothing, and a shared non-spec file would join the inventory.)
 */
const mainWithdrawableConversionsPipeline = (
  memberId: Types.ObjectId,
  paidOnlyFrom: Date | null,
  feeMaxCap: number,
  // Main's helper reads the same default; a test that pins the upsize branch
  // passes its date here so a copy that ignores it cannot match.
  upsizeEnforceFrom: Date | null = upsizeMaxCapEnforceFromEnv(),
): Array<Record<string, unknown>> => [
  { $match: buildWithdrawableUserConversionsFilter(memberId, paidOnlyFrom) },
  {
    $lookup: {
      from: 'offers',
      let: buildConversionOfferLookupVariables(),
      pipeline: [
        {
          $match: {
            $expr: {
              $and: [
                { $eq: [{ $ifNull: ['$source', 'involve'] }, '$$src'] },
                { $eq: ['$offer_id', '$$oid'] },
              ],
            },
          },
        },
        { $limit: 1 },
      ],
      as: 'offer',
    },
  },
  { $unwind: { path: '$offer', preserveNullAndEmptyArrays: true } },
  {
    $addFields: {
      max_cap: buildConversionMaxCapExpression(feeMaxCap, upsizeEnforceFrom),
      catalog_policy_resolved: buildConversionPolicyResolvedExpression(),
    },
  },
];

/** What the driver adds to every command; not an option the adapter sent. */
const DRIVER_METADATA = new Set([
  'lsid',
  '$clusterTime',
  '$db',
  '$readPreference',
  'readConcern',
]);

/**
 * Every option a captured command carries besides its name, its body and the
 * driver's own metadata: a sort, a projection, a time limit, `allowDiskUse`
 * and the rest all show here.
 */
const optionsOf = (
  command: Record<string, unknown>,
  name: string,
  body: string,
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(command).filter(
      ([key]) => key !== name && key !== body && !DRIVER_METADATA.has(key),
    ),
  );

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

    const mongoHarness = () => ({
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
      runsUpsizeCap: true,
    });

    describeWithdrawReadPortContract('MongoDB', mongoHarness);

    // #6405 Part 25a: the balance gate run on this leg's port.
    describeWithdrawReadSwitch('MongoDB', mongoHarness);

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

      it('awaits the member query itself and calls exec on the fee row and the MyCashback owner, as main does', async () => {
        const port = adapterOn(models);
        const query = mongoose.Query.prototype as unknown as {
          then: (...args: unknown[]) => unknown;
        };
        const original = query.then;
        const awaited: string[] = [];
        query.then = function (
          this: { model: { modelName: string } },
          ...args
        ) {
          awaited.push(this.model.modelName);
          return original.apply(this, args);
        };
        try {
          await port.findMember('64052401000000000000abc1');
          await port.findFeeRate();
          await port.findMyCashbackOwner('640524030000000000000001');
        } finally {
          query.then = original;
        }

        // Only the member read is awaited as a query; `exec` does not call
        // `then` on it.
        expect(awaited).toEqual(['User']);
      });

      it('sends the cap upsize branch on the wire as main sends it while the cap date is set', async () => {
        const port = adapterOn(models);
        const member = new mongoose.Types.ObjectId('64052401000000000000abc1');
        const enforceFrom = '2026-09-01T00:00:00.000Z';
        const saved = process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
        process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = enforceFrom;
        try {
          commands.length = 0;
          await port.withdrawableConversions(member, null, 1000);
          const expected = EJSON.stringify(
            mainWithdrawableConversionsPipeline(
              member,
              null,
              1000,
              new Date(enforceFrom),
            ),
          );
          expect(expected).toContain('"$switch"');

          // The options too, as the base wire case reads them: an aggregate
          // on main asks for a cursor and nothing else, so an option the
          // adapter adds only while the cap date is set (`allowDiskUse`, a
          // time limit, a collation) shows here.
          expect(
            commands.map((command) => ({
              command: `aggregate ${String(command.aggregate)}`,
              options: optionsOf(command, 'aggregate', 'pipeline'),
              query: EJSON.stringify(command.pipeline),
            })),
          ).toEqual([
            {
              command: 'aggregate conversions',
              options: { cursor: {} },
              query: expected,
            },
          ]);
        } finally {
          if (saved === undefined)
            delete process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
          else process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = saved;
        }
      });

      it('sends each read on the wire as main sends it: same keys in the same order, with its options and no time limit', async () => {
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
          const body = name === 'find' ? 'filter' : 'pipeline';
          return {
            command: `${name} ${String(command[name])}`,
            options: optionsOf(command, name, body),
            query: EJSON.stringify(command[body]),
          };
        });
        // The options each command carries on main: `findOne` and `findById`
        // ask for one row; the withdrawal schema hides two fields, which
        // Mongoose sends as a projection; an aggregate asks for a cursor.
        const one = { limit: 1, singleBatch: true };
        const none = {};
        const hidesReturnFields = {
          projection: { return_evidence_file: 0, return_reason: 0 },
        };
        const cursor = { cursor: {} };
        const oid = (id: mongoose.Types.ObjectId) =>
          `{"$oid":"${id.toHexString()}"}`;
        const reserved =
          '{"$in":["pending","awaiting_payout_details","approved","paid","completed"]}';
        expect(wire).toEqual([
          {
            command: 'find users',
            options: one,
            query: `{"_id":${oid(member)}}`,
          },
          {
            command: 'find feerates',
            options: one,
            query: '{}',
          },
          {
            command: 'aggregate conversions',
            options: cursor,
            query: EJSON.stringify(
              mainWithdrawableConversionsPipeline(member, null, 1000),
            ),
          },
          {
            command: 'find withdraws',
            options: hidesReturnFields,
            query: `{"user_id":${oid(member)},"mycashback_id":[],"status":${reserved}}`,
          },
          {
            command: 'find walletadjustments',
            options: none,
            query: `{"user_id":${oid(member)}}`,
          },
          {
            command: 'find usermycashbacks',
            options: one,
            query: `{"_id":${oid(account)}}`,
          },
          {
            command: 'find users',
            options: one,
            query: `{"mycashback_linked_ids":${oid(account)}}`,
          },
          {
            command: 'find usermycashbacks',
            options: none,
            query: `{"_id":{"$in":[${oid(account)}]}}`,
          },
          {
            command: 'find withdraws',
            options: hidesReturnFields,
            query: `{"mycashback_id":{"$in":[${oid(account)}]},"status":${reserved},"mycashback_voided_at":null}`,
          },
        ]);
      });
    });
  },
);
