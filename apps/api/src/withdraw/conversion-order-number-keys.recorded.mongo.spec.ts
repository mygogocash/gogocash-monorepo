import path from 'node:path';

import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';

import {
  runOrderNumberKeysBackfill,
  type OrderNumberKeysBackfillReport,
} from './conversion-order-number-keys';
import {
  MongoConversionOrderNumberKeysAdapter,
  type OrderNumberKeysBackfillConversionModel,
} from './conversion-order-number-keys.mongo.adapter';
import { Conversion, ConversionSchema } from './schemas/conversion.schema';

/**
 * #6405 Part 34c, PR A: the order number key backfill on real MongoDB before
 * its two Conversion calls (the unkeyed-row cursor and the guarded key write)
 * move behind a port in PR B.
 *
 * Each step replays `runOrderNumberKeysBackfill` with the real Conversion
 * schema and indexes, and keeps its report, every driver command on
 * `conversions` and every row change (read through a second connection that
 * monitors nothing, which also seeds the rows, writes the rival's key and sets
 * the refusing validator). The clock is frozen, so a key write that let the
 * schema stamp `updatedAt` would show in the wire update and in the row.
 */

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const RECORDED_NOW = new Date('2026-12-06T05:00:00.000Z');
const STORED_AT = new Date('2026-11-01T05:00:00.000Z');

const LAZADA = new Types.ObjectId('6405340c0000000000000001');
const SUB1 = new Types.ObjectId('6405340c0000000000000002');
const SUB3 = new Types.ObjectId('6405340c0000000000000003');
const SUB4 = new Types.ObjectId('6405340c0000000000000004');
const SUB5 = new Types.ObjectId('6405340c0000000000000005');
const SHOPEE = new Types.ObjectId('6405340c0000000000000006');
const SYNTHETIC = new Types.ObjectId('6405340c0000000000000007');
const NO_ORDER = new Types.ObjectId('6405340c0000000000000008');
const KEYED_EMPTY = new Types.ObjectId('6405340c0000000000000009');
const KEYED = new Types.ObjectId('6405340c000000000000000a');

const APPLY = { apply: true } as const;
const DRY_RUN = { apply: false } as const;

type Filter = Record<string, unknown>;

/** True when a key write's filter names this row. */
function writesRow(filter: Filter, id: Types.ObjectId): boolean {
  return id.equals(filter._id as Types.ObjectId);
}

/**
 * The model the CLI hands the runner, with two seams the steps can open. Every
 * call reaches the real model with the arguments the runner gave it.
 * `beforeWrite` runs just before a key write is sent, so a rival can land
 * between the cursor's read and the write. `cursorFailsAfter` makes the
 * cursor throw after that many rows, before the next one is handed over.
 */
function seamModel(
  model: OrderNumberKeysBackfillConversionModel,
  seams: {
    beforeWrite?: (filter: Filter) => Promise<void>;
    cursorFailsAfter?: { rows: number; error: Error };
  },
): OrderNumberKeysBackfillConversionModel {
  return {
    find: (filter, projection) => ({
      lean: () => ({
        cursor: () => {
          const rows = model.find(filter, projection).lean().cursor();
          const fault = seams.cursorFailsAfter;
          if (!fault) return rows;
          return (async function* () {
            let handed = 0;
            for await (const row of rows) {
              if (handed === fault.rows) throw fault.error;
              handed += 1;
              yield row;
            }
          })();
        },
      }),
    }),
    updateOne: async (...args) => {
      await seams.beforeWrite?.(args[0]);
      return model.updateOne(...args);
    },
  };
}

describeLocalMongo(
  'order number key backfill before its port move (#6405 Part 34c)',
  () => {
    let connection: Connection;
    let side: Connection;
    let model: OrderNumberKeysBackfillConversionModel;
    const conversions = () => side.collection('conversions');
    const commands = mongoCommandLog(() => connection, ['conversions']);
    const replay = recordedServiceCalls(
      path.join(
        __dirname,
        '../test-support/recorded/conversion-order-number-keys',
      ),
      {
        effects: {
          commands,
          conversions: changedRowsIn(() => side, 'conversions'),
        },
      },
    );

    /** The server refuses any key write on this row (code 121). */
    const refuseKeyWrites = (id: Types.ObjectId) =>
      side.db!.command({
        collMod: 'conversions',
        validator: {
          $or: [
            { _id: { $ne: id } },
            { order_number_keys: { $exists: false } },
          ],
        },
        validationLevel: 'strict',
        validationAction: 'error',
      });
    const acceptWrites = () =>
      side.db!.command({
        collMod: 'conversions',
        validator: {},
        validationLevel: 'off',
      });

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_NOW,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      const database = `recorded_order_number_keys_${process.pid}_${Date.now()}`;
      const uri = localMongoDatabaseUri(baseMongoUri!, database);
      connection = await mongoose
        .createConnection(uri, {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      side = await mongoose
        .createConnection(uri, { autoIndex: false, autoCreate: false })
        .asPromise();
      const conversionModel = connection.model(
        Conversion.name,
        ConversionSchema,
      ) as Model<Conversion>;
      await conversionModel.createCollection();
      await conversionModel.createIndexes();
      // The same model, with the same cast, as the CLI passes it.
      model =
        conversionModel as unknown as OrderNumberKeysBackfillConversionModel;
    });

    beforeEach(async () => {
      await acceptWrites();
      await conversions().deleteMany({});
      const stored = { createdAt: STORED_AT, updatedAt: STORED_AT };
      // Insertion order is the cursor's order: the find has no sort.
      await conversions().insertMany([
        {
          _id: LAZADA,
          conversion_id: 340301,
          offer_name: 'Lazada TH',
          merchant_id: 77,
          adv_sub2: 'LZD-34C-0001',
          conversion_status: 'approved',
          payout: 12.5,
          ...stored,
        },
        {
          _id: SUB1,
          conversion_id: 340302,
          offer_name: 'Optimise shop',
          merchant_id: 501,
          adv_sub1: 'OPT-34C-0001',
          conversion_status: 'pending',
          ...stored,
        },
        {
          _id: SUB3,
          conversion_id: 340303,
          offer_name: 'Optimise shop',
          merchant_id: 501,
          adv_sub3: 'OPT-34C-0003',
          ...stored,
        },
        {
          _id: SUB4,
          conversion_id: 340304,
          offer_name: 'Optimise shop',
          merchant_id: 501,
          adv_sub4: ' opt-34c-0004 ',
          ...stored,
        },
        {
          _id: SUB5,
          conversion_id: 340305,
          offer_name: 'Optimise shop',
          merchant_id: 501,
          adv_sub5: 'OPT-34C-0005',
          ...stored,
        },
        {
          _id: SHOPEE,
          conversion_id: 340306,
          offer_name: 'Shopee TH',
          adv_sub1: 'CHK34C01|2412ABCD34',
          ...stored,
        },
        {
          _id: SYNTHETIC,
          conversion_id: 340307,
          offer_name: 'Lazada TH',
          merchant_id: 77,
          adv_sub2: 'QUEST-34C-0007',
          quest_synthetic_reward: true,
          ...stored,
        },
        {
          _id: NO_ORDER,
          conversion_id: 340308,
          offer_name: 'Optimise shop',
          merchant_id: 501,
          ...stored,
        },
        // Already keyed: never selected, whatever their order fields say.
        {
          _id: KEYED_EMPTY,
          conversion_id: 340309,
          offer_name: 'Lazada TH',
          merchant_id: 77,
          adv_sub2: 'LZD-34C-0009',
          order_number_keys: [],
          ...stored,
        },
        {
          _id: KEYED,
          conversion_id: 340310,
          offer_name: 'Lazada TH',
          merchant_id: 77,
          adv_sub2: 'LZD-34C-0010',
          order_number_keys: ['OLD-34C-0010'],
          ...stored,
        },
      ]);
    });

    afterEach(async () => {
      await commands.end();
      await acceptWrites();
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        await connection?.dropDatabase();
      } finally {
        await connection?.close();
        await side?.close();
      }
      expect(replay.unreplayed()).toEqual([]);
    });

    it('01-dry-run-reads-the-unkeyed-rows-and-writes-nothing', async () => {
      await replay(
        '01-dry-run-reads-the-unkeyed-rows-and-writes-nothing',
        DRY_RUN,
        () =>
          runOrderNumberKeysBackfill(
            { port: new MongoConversionOrderNumberKeysAdapter(model) },
            DRY_RUN,
          ),
      );
    });

    it('02-apply-keys-each-unkeyed-row-once-and-keeps-updated-at', async () => {
      await replay(
        '02-apply-keys-each-unkeyed-row-once-and-keeps-updated-at',
        APPLY,
        () =>
          runOrderNumberKeysBackfill(
            { port: new MongoConversionOrderNumberKeysAdapter(model) },
            APPLY,
          ),
      );
    });

    it('03-a-finished-backfill-selects-nothing', async () => {
      await replay(
        '03-a-finished-backfill-selects-nothing',
        APPLY,
        () =>
          runOrderNumberKeysBackfill(
            { port: new MongoConversionOrderNumberKeysAdapter(model) },
            APPLY,
          ),
        async () => {
          await runOrderNumberKeysBackfill(
            { port: new MongoConversionOrderNumberKeysAdapter(model) },
            APPLY,
          );
        },
      );
    });

    it('04-a-row-keyed-between-the-read-and-the-write-is-skipped', async () => {
      // The ingest writes a new order number on the first row, and keys it,
      // after the cursor read the row and before the backfill's write.
      let rivalWrote = false;
      const raced = seamModel(model, {
        beforeWrite: async (filter) => {
          if (rivalWrote || !writesRow(filter, LAZADA)) return;
          rivalWrote = true;
          await conversions().updateOne(
            { _id: LAZADA },
            {
              $set: {
                adv_sub2: 'LZD-34C-0001B',
                order_number_keys: ['LZD-34C-0001B'],
                updatedAt: RECORDED_NOW,
              },
            },
          );
        },
      });
      await replay(
        '04-a-row-keyed-between-the-read-and-the-write-is-skipped',
        APPLY,
        async () => {
          const report = await runOrderNumberKeysBackfill(
            { port: new MongoConversionOrderNumberKeysAdapter(raced) },
            APPLY,
          );
          expect(rivalWrote).toBe(true);
          return report;
        },
      );
    });

    it('05-a-refused-write-is-counted-and-the-cursor-goes-on', async () => {
      await replay(
        '05-a-refused-write-is-counted-and-the-cursor-goes-on',
        APPLY,
        () =>
          runOrderNumberKeysBackfill(
            { port: new MongoConversionOrderNumberKeysAdapter(model) },
            APPLY,
          ),
        () => refuseKeyWrites(SUB3).then(() => undefined),
      );
    });

    it('06-a-retry-keys-the-refused-row-and-a-second-retry-selects-nothing', async () => {
      await replay(
        '06-a-retry-keys-the-refused-row-and-a-second-retry-selects-nothing',
        APPLY,
        async () => {
          const retry = await runOrderNumberKeysBackfill(
            { port: new MongoConversionOrderNumberKeysAdapter(model) },
            APPLY,
          );
          const again = await runOrderNumberKeysBackfill(
            { port: new MongoConversionOrderNumberKeysAdapter(model) },
            APPLY,
          );
          return { retry, again };
        },
        async () => {
          // The first run, with the third row refused, before the step.
          await refuseKeyWrites(SUB3);
          const first = await runOrderNumberKeysBackfill(
            { port: new MongoConversionOrderNumberKeysAdapter(model) },
            APPLY,
          );
          expect(first.errors).toBe(1);
          await acceptWrites();
        },
      );
    });

    it('07-a-cursor-error-after-the-first-row-ends-the-run-uncounted', async () => {
      const fault = new Error('recorded cursor failure after the first row');
      const broken = seamModel(model, {
        cursorFailsAfter: { rows: 1, error: fault },
      });
      await replay(
        '07-a-cursor-error-after-the-first-row-ends-the-run-uncounted',
        APPLY,
        async () => {
          await expect(
            runOrderNumberKeysBackfill(
              { port: new MongoConversionOrderNumberKeysAdapter(broken) },
              APPLY,
            ),
          ).rejects.toBe(fault);
          return { error: fault.message };
        },
      );
    });

    it('sends the find projection and the write filter in their key order', async () => {
      // A replay compares parsed JSON, which ignores key order, so the order
      // the driver sends is checked here, at the command boundary.
      const sent: Array<{ name: string; command: Record<string, unknown> }> =
        [];
      const listen = (event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => {
        if (
          event.command.find === 'conversions' ||
          event.command.update === 'conversions'
        ) {
          sent.push({ name: event.commandName, command: event.command });
        }
      };
      connection.getClient().on('commandStarted', listen);
      try {
        await runOrderNumberKeysBackfill(
          { port: new MongoConversionOrderNumberKeysAdapter(model) },
          APPLY,
        );
      } finally {
        connection.getClient().off('commandStarted', listen);
      }
      const finds = sent.filter((entry) => entry.name === 'find');
      const updates = sent.filter((entry) => entry.name === 'update');
      expect(finds).toHaveLength(1);
      expect(updates).toHaveLength(8);
      expect(JSON.stringify(finds[0].command.projection)).toBe(
        JSON.stringify({
          _id: 1,
          conversion_id: 1,
          provider_conversion_id: 1,
          merchant_id: 1,
          offer_name: 1,
          adv_sub1: 1,
          adv_sub2: 1,
          adv_sub3: 1,
          adv_sub4: 1,
          adv_sub5: 1,
          quest_synthetic_reward: 1,
          reward_idempotency_key: 1,
          quest_payout_key: 1,
        }),
      );
      expect(finds[0].command).not.toHaveProperty('sort');
      for (const update of updates) {
        const [entry] = update.command.updates as Array<{
          q: Record<string, unknown>;
          u: Record<string, unknown>;
        }>;
        expect(Object.keys(entry.q)).toEqual(['_id', 'order_number_keys']);
        expect(Object.keys(entry.u)).toEqual(['$set']);
        expect(Object.keys(entry.u.$set as object)).toEqual([
          'order_number_keys',
        ]);
      }
    });

    it('08-two-runs-at-once-key-each-row-once', async () => {
      // Both runs read every unkeyed row before either writes. The first run
      // then writes all of its keys, and only then does the second write.
      let firstReachedWrite!: () => void;
      const firstAtWrite = new Promise<void>((resolve) => {
        firstReachedWrite = resolve;
      });
      let secondReachedWrite!: () => void;
      const secondAtWrite = new Promise<void>((resolve) => {
        secondReachedWrite = resolve;
      });
      let firstDone!: () => void;
      const firstFinished = new Promise<void>((resolve) => {
        firstDone = resolve;
      });
      let firstWaited = false;
      let secondWaited = false;
      const firstWorker = seamModel(model, {
        beforeWrite: async () => {
          if (firstWaited) return;
          firstWaited = true;
          firstReachedWrite();
          await secondAtWrite;
        },
      });
      const secondWorker = seamModel(model, {
        beforeWrite: async () => {
          if (secondWaited) return;
          secondWaited = true;
          secondReachedWrite();
          await firstFinished;
        },
      });
      await replay('08-two-runs-at-once-key-each-row-once', APPLY, async () => {
        const first = runOrderNumberKeysBackfill(
          { port: new MongoConversionOrderNumberKeysAdapter(firstWorker) },
          APPLY,
        ).finally(() => firstDone());
        await firstAtWrite;
        const second = runOrderNumberKeysBackfill(
          { port: new MongoConversionOrderNumberKeysAdapter(secondWorker) },
          APPLY,
        );
        const reports: {
          first: OrderNumberKeysBackfillReport;
          second: OrderNumberKeysBackfillReport;
        } = { first: await first, second: await second };
        return reports;
      });
    });
  },
);
