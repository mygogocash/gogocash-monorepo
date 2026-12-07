import mongoose, { type Connection, type Model } from 'mongoose';

import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoPartnerReversalAdapter } from './partner-reversal.mongo.adapter';
import {
  describePartnerReversalPortContract,
  type PartnerReversalOptionalStore,
  type PartnerReversalStoreKind,
} from './partner-reversal.port.contract';
import { Conversion, ConversionSchema } from './schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from './schemas/feeRate.schema';

/**
 * #6405 Part 34b, PR B: the partner reversal port on a REAL MongoDB replica
 * set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI
 * (`npm run test:mongo`).
 *
 * The connection sets `autoIndex: false` and `autoCreate: false`, as the API
 * does. The collections are created here, and the line store gets its
 * schema's indexes, so the unique key on `user_id` and `idempotency_key` the
 * write-once relies on is the server's own. Runs are the real
 * `MongoTransactionAdapter`'s.
 *
 * The broken port runs on a second database of the same client, in which
 * each collection is a view under its real name that fails every read and
 * refuses every write. The raced port's line store stores a rival with the
 * call's own options just before its `create`, so the create meets the
 * server's own duplicate key (in the same run when the call has a token).
 *
 * After the contract, what only a real store shows: the collection names
 * and the line store's unique key, and two runs that write the same line,
 * open the same marker, or close a marker a rival then closes and opens
 * again, at once (the driver re-runs the run that meets the other's write;
 * nothing is lost or doubled, and the later episode stays open).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = {
  conversions: Model<Conversion>;
  offers: Model<Offer>;
  walletAdjustments: Model<WalletAdjustment>;
  feeRates: Model<FeeRate>;
  users: Model<User>;
};

function modelsOn(connection: Connection): Models {
  return {
    conversions: connection.model<Conversion>(
      Conversion.name,
      ConversionSchema,
    ),
    offers: connection.model<Offer>(Offer.name, OfferSchema),
    walletAdjustments: connection.model<WalletAdjustment>(
      WalletAdjustment.name,
      WalletAdjustmentSchema,
    ),
    feeRates: connection.model<FeeRate>(FeeRate.name, FeeRateSchema),
    users: connection.model<User>(User.name, UserSchema),
  };
}

const adapterOver = (
  models: Models,
  missing?: PartnerReversalOptionalStore,
  lineModel: Model<WalletAdjustment> = models.walletAdjustments,
) =>
  new MongoPartnerReversalAdapter(
    models.conversions,
    models.offers,
    missing === 'walletAdjustments' ? undefined : lineModel,
    missing === 'feeRates' ? undefined : models.feeRates,
    missing === 'users' ? undefined : models.users,
  );

describeLocalMongo(
  'MongoPartnerReversalAdapter on a real MongoDB (#6405 Part 34b)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_partner_reversal_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let models: Models;
    let brokenModels: Models;

    const raw = (kind: PartnerReversalStoreKind) =>
      connection.collection(models[kind].collection.collectionName);

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      models = modelsOn(connection);
      for (const model of Object.values(models)) {
        await model.createCollection();
      }
      await models.walletAdjustments.createIndexes();

      // The broken database shares the client, so a run token of the working
      // connection is usable on it.
      const brokenConnection = connection.useDb(`${database}_broken`, {
        useCache: false,
      });
      brokenModels = modelsOn(brokenConnection);
      await brokenConnection.db!.createCollection('failing_source');
      for (const model of Object.values(brokenModels)) {
        await createFailingView(
          brokenConnection,
          'failing_source',
          model.collection.collectionName,
        );
      }
    });

    afterAll(async () => {
      try {
        await connection
          ?.useDb(`${database}_broken`, { useCache: false })
          .dropDatabase();
        await connection?.dropDatabase();
      } finally {
        await connection?.close();
      }
    });

    /** The line model whose next `create` meets `rival` first. */
    function racedLineModel(
      rival: Record<string, unknown>,
    ): Model<WalletAdjustment> {
      let raced = false;
      const target = models.walletAdjustments;
      return new Proxy(target, {
        get(on, property) {
          if (property === 'create') {
            return async (...args: unknown[]) => {
              if (!raced) {
                raced = true;
                const options = args[1] as
                  { session?: mongoose.ClientSession } | undefined;
                await raw('walletAdjustments').insertOne(
                  { ...rival },
                  options?.session ? { session: options.session } : {},
                );
              }
              return (on.create as (...a: unknown[]) => unknown)(...args);
            };
          }
          const value = Reflect.get(on, property, on) as unknown;
          return typeof value === 'function' ? value.bind(on) : value;
        },
      });
    }

    /** The line model whose `create` rejects with `failure` itself; its reads work. */
    function failingCreateLineModel(failure: Error): Model<WalletAdjustment> {
      const target = models.walletAdjustments;
      return new Proxy(target, {
        get(on, property) {
          if (property === 'create') return () => Promise.reject(failure);
          const value = Reflect.get(on, property, on) as unknown;
          return typeof value === 'function' ? value.bind(on) : value;
        },
      });
    }

    describePartnerReversalPortContract('MongoDB', () => ({
      port: () => adapterOver(models),
      portWithout: (missing) => adapterOver(models, missing),
      brokenPort: (missing) => adapterOver(brokenModels, missing),
      racedPort: (rival) =>
        adapterOver(models, undefined, racedLineModel(rival)),
      failingCreatePort: (failure) =>
        adapterOver(models, undefined, failingCreateLineModel(failure)),
      transactions: () => new MongoTransactionAdapter(connection),
      reset: async () => {
        for (const kind of Object.keys(models) as PartnerReversalStoreKind[]) {
          await raw(kind).deleteMany({});
        }
      },
      store: async (kind, ...rows) => {
        await raw(kind).insertMany(rows.map((row) => ({ ...row })));
      },
      storeInRun: async (tx, kind, ...rows) => {
        await raw(kind).insertMany(
          rows.map((row) => ({ ...row })),
          { session: mongoSessionOf(tx) },
        );
      },
      stored: async (kind) => raw(kind).find({}).toArray(),
    }));

    describe('what only a real store shows', () => {
      const MEMBER = new mongoose.Types.ObjectId('6405b3400000000000000a01');
      const ORDER = new mongoose.Types.ObjectId('6405b3400000000000000c01');
      const KEY = `partner-reversal:${ORDER.toHexString()}:1:take_back`;
      const line = {
        user_id: MEMBER,
        type: 'debit',
        amount: 12.34,
        currency: 'THB',
        reason: 'Brand notice: Repeat order',
        admin_id: 'system:partner-reversal',
        admin_name: 'Partner notice (automatic)',
        idempotency_key: KEY,
        idempotency_effect_hash: 'c'.repeat(64),
      };

      beforeEach(async () => {
        for (const kind of Object.keys(models) as PartnerReversalStoreKind[]) {
          await raw(kind).deleteMany({});
        }
      });

      it('keeps the five collection names and the line store unique key on user_id and idempotency_key', async () => {
        expect(
          Object.fromEntries(
            Object.entries(models).map(([kind, model]) => [
              kind,
              model.collection.collectionName,
            ]),
          ),
        ).toEqual({
          conversions: 'conversions',
          offers: 'offers',
          walletAdjustments: 'walletadjustments',
          feeRates: 'feerates',
          users: 'users',
        });
        await expect(
          models.walletAdjustments.collection.indexes(),
        ).resolves.toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              name: 'uniq_wallet_adjustment_user_command',
              key: { user_id: 1, idempotency_key: 1 },
              unique: true,
              partialFilterExpression: {
                idempotency_key: { $exists: true, $type: 'string', $gt: '' },
              },
            }),
          ]),
        );
      });

      it('lets a member hold several lines that have no idempotency key, and refuses a second one with the same key', async () => {
        // Rows written before the key existed (and a blank key) are outside the
        // partial unique index; only a keyed line is held to it.
        const legacy = (id: string, extra: Record<string, unknown> = {}) => ({
          _id: new mongoose.Types.ObjectId(id),
          user_id: MEMBER,
          type: 'credit',
          amount: 3,
          currency: 'THB',
          reason: 'Legacy adjustment',
          ...extra,
        });
        await raw('walletAdjustments').insertMany([
          legacy('6405b3400000000000000e21'),
          legacy('6405b3400000000000000e22'),
          legacy('6405b3400000000000000e23', { idempotency_key: '' }),
          legacy('6405b3400000000000000e24', { idempotency_key: '' }),
        ]);
        await expect(
          raw('walletAdjustments').countDocuments({ user_id: MEMBER }),
        ).resolves.toBe(4);
        await raw('walletAdjustments').insertOne(
          legacy('6405b3400000000000000e25', { idempotency_key: KEY }),
        );
        await expect(
          raw('walletAdjustments').insertOne(
            legacy('6405b3400000000000000e26', { idempotency_key: KEY }),
          ),
        ).rejects.toMatchObject({ code: 11000 });
      });

      /** A barrier: `opened` settles once `open` is called. */
      function barrier() {
        let open!: () => void;
        const opened = new Promise<void>((resolve) => {
          open = resolve;
        });
        return { opened, open };
      }

      /**
       * Whatever the winner or an assertion does, the losing run is released
       * and joined before the test ends, so a failure leaves no run paused
       * inside its transaction when teardown drops the database. The test's
       * own failure is the one reported; the loser's is not allowed to hide it.
       */
      async function joinLoser(
        rivalCommitted: { open: () => void },
        loser: Promise<unknown>,
        steps: () => Promise<void>,
      ) {
        try {
          await steps();
        } finally {
          rivalCommitted.open();
          await loser.then(
            () => undefined,
            () => undefined,
          );
        }
      }

      it('re-runs a run whose snapshot a rival line then outdates: the rival commits, the run writes again and answers existed, and one line is stored', async () => {
        const port = adapterOver(models);
        const transactions = new MongoTransactionAdapter(connection);
        const snapshotTaken = barrier();
        const rivalCommitted = barrier();
        const rival = {
          ...line,
          amount: 7,
          idempotency_effect_hash: 'e'.repeat(64),
        };
        let attempts = 0;
        let firstRead: unknown = 'not read';
        const loser = transactions.run(async (tx) => {
          attempts += 1;
          if (attempts === 1) {
            // The run's first read takes its snapshot: no line is stored yet.
            firstRead = await port.findLine(tx, [MEMBER], KEY);
            snapshotTaken.open();
            await rivalCommitted.opened;
          }
          return port.createLineOnce(tx, MEMBER, KEY, line);
        });
        await joinLoser(rivalCommitted, loser, async () => {
          await Promise.race([snapshotTaken.opened, loser]);
          await expect(
            transactions.run((tx) =>
              port.createLineOnce(tx, MEMBER, KEY, rival),
            ),
          ).resolves.toBe('created');
          rivalCommitted.open();
          await expect(loser).resolves.toBe('existed');
          expect(firstRead).toBeNull();
          expect(attempts).toBe(2);
        });
        const stored = await raw('walletAdjustments')
          .find({ idempotency_key: KEY })
          .toArray();
        expect(stored).toHaveLength(1);
        expect(stored[0].amount).toBe(7);
        expect(stored[0].idempotency_effect_hash).toBe('e'.repeat(64));
      });

      it('re-runs a run whose snapshot a rival marker write then outdates: the rival opens the episode, the run opens it again and answers unchanged, and the order changed once', async () => {
        await raw('conversions').insertOne({ _id: ORDER, conversion_id: 9001 });
        const port = adapterOver(models);
        const transactions = new MongoTransactionAdapter(connection);
        const first = new Date('2026-12-06T03:04:05.000Z');
        const second = new Date('2026-12-06T03:04:06.000Z');
        const snapshotTaken = barrier();
        const rivalCommitted = barrier();
        let attempts = 0;
        let firstRead: unknown = 'not read';
        const loser = transactions.run(async (tx) => {
          attempts += 1;
          if (attempts === 1) {
            // The run's first read takes its snapshot: the order has no marker.
            firstRead = await port.findOrderRow(tx, { conversion_id: 9001 });
            snapshotTaken.open();
            await rivalCommitted.opened;
          }
          return port.openMarker(tx, ORDER, 1, second);
        });
        await joinLoser(rivalCommitted, loser, async () => {
          await Promise.race([snapshotTaken.opened, loser]);
          await expect(
            transactions.run((tx) => port.openMarker(tx, ORDER, 1, first)),
          ).resolves.toBe('changed');
          rivalCommitted.open();
          await expect(loser).resolves.toBe('unchanged');
          expect(firstRead).toEqual({ _id: ORDER, conversion_id: 9001 });
          expect(attempts).toBe(2);
        });
        const stored = await raw('conversions').findOne({ _id: ORDER });
        expect(stored?.partner_reversal_count).toBe(1);
        expect(stored?.partner_reversal_open_at).toEqual(first);
      });

      it('re-runs a close whose snapshot a rival close and next open then outdate: the rival closes episode 1 and opens episode 2, the run closes again and answers unchanged, and episode 2 stays open', async () => {
        const openedFirst = new Date('2026-12-06T03:04:05.000Z');
        const openedSecond = new Date('2026-12-06T03:04:06.000Z');
        await raw('conversions').insertOne({
          _id: ORDER,
          conversion_id: 9001,
          partner_reversal_open_at: openedFirst,
          partner_reversal_count: 1,
        });
        const port = adapterOver(models);
        const transactions = new MongoTransactionAdapter(connection);
        const snapshotTaken = barrier();
        const rivalCommitted = barrier();
        let attempts = 0;
        let firstRead: unknown = 'not read';
        const loser = transactions.run(async (tx) => {
          attempts += 1;
          if (attempts === 1) {
            // The run's first read takes its snapshot: episode 1 is open.
            firstRead = await port.findOrderRow(tx, { conversion_id: 9001 });
            snapshotTaken.open();
            await rivalCommitted.opened;
          }
          return port.closeMarker(tx, ORDER, 1);
        });
        await joinLoser(rivalCommitted, loser, async () => {
          await Promise.race([snapshotTaken.opened, loser]);
          await expect(
            transactions.run(async (tx) => [
              await port.closeMarker(tx, ORDER, 1),
              await port.openMarker(tx, ORDER, 2, openedSecond),
            ]),
          ).resolves.toEqual(['changed', 'changed']);
          rivalCommitted.open();
          await expect(loser).resolves.toBe('unchanged');
          expect(firstRead).toEqual({
            _id: ORDER,
            conversion_id: 9001,
            partner_reversal_open_at: openedFirst,
            partner_reversal_count: 1,
          });
          expect(attempts).toBe(2);
        });
        const stored = await raw('conversions').findOne({ _id: ORDER });
        expect(stored?.partner_reversal_count).toBe(2);
        expect(stored?.partner_reversal_open_at).toEqual(openedSecond);
      });

      it("sends main's two line commands outside a run when a rival stores the key between the read and the create: find, then insert, then nothing, and answers existed", async () => {
        // The adapter runs on a second client that reports every command it
        // starts; the rival goes in through the test's own client, so only
        // the adapter's commands are seen.
        const watched = await mongoose
          .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
            autoIndex: false,
            autoCreate: false,
            monitorCommands: true,
          })
          .asPromise();
        try {
          const sent: { name: string; command: Record<string, unknown> }[] = [];
          watched.getClient().on('commandStarted', (event) => {
            if (event.databaseName === database) {
              sent.push({
                name: event.commandName,
                command: event.command as Record<string, unknown>,
              });
            }
          });
          const watchedModels = modelsOn(watched);
          const rival = {
            _id: new mongoose.Types.ObjectId('6405b3400000000000000e09'),
            ...line,
            amount: 7,
          };
          const lineModel = new Proxy(watchedModels.walletAdjustments, {
            get(on, property) {
              if (property === 'create') {
                return async (...args: unknown[]) => {
                  await raw('walletAdjustments').insertOne({ ...rival });
                  return (on.create as (...a: unknown[]) => unknown)(...args);
                };
              }
              const value = Reflect.get(on, property, on) as unknown;
              return typeof value === 'function' ? value.bind(on) : value;
            },
          });
          await expect(
            adapterOver(watchedModels, undefined, lineModel).createLineOnce(
              null,
              MEMBER,
              KEY,
              { ...line },
            ),
          ).resolves.toBe('existed');
          expect(
            sent.map(({ name, command }) => [name, command[name]]),
          ).toEqual([
            ['find', 'walletadjustments'],
            ['insert', 'walletadjustments'],
          ]);
          expect(sent[0].command.filter).toEqual({
            user_id: MEMBER,
            idempotency_key: KEY,
          });
          expect(sent[1].command.documents).toEqual([
            expect.objectContaining({ ...line, _id: expect.anything() }),
          ]);
          await expect(
            raw('walletAdjustments').find({}).toArray(),
          ).resolves.toEqual([rival]);
        } finally {
          await watched.close();
        }
      });
    });
  },
);
