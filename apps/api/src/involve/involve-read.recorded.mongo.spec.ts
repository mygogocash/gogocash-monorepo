import path from 'node:path';

import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  captureEveryLog,
  type EveryLogCapture,
} from 'src/test-support/capture-every-log';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';

import { Offer, OfferSchema } from '../offer/schemas/offer.schema';
import { MongoInvolveClickWriteAdapter } from './involve-click-write.mongo.adapter';
import { MongoInvolveReadAdapter } from './involve-read.mongo.adapter';
import { MongoInvolveStorageIndexAdapter } from './involve-storage-index.mongo.adapter';
import { InvolveService } from './involve.service';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { MongoInvolveCatalogueSyncAdapter } from './involve-catalogue-sync.mongo.adapter';
import { MongoInvolveMintReservationAdapter } from './involve-mint-reservation.mongo.adapter';

/**
 * #6465 Part 4. `InvolveService.getCategoryList` answers no route (nothing
 * calls it), so the call is recorded here: its answer, every log line on
 * every channel, the rows it changed (none), and the driver commands it sent.
 * The other three reads this Part moves (`checkOfferDuplicate`,
 * `getConversion` and `getConversationAllPage`) are recorded as routes in
 * `involve-admin.recorded.mongo.spec.ts`.
 *
 * The files were recorded on the code before the move. The call now reaches
 * the store through `InvolveReadPort`, and it must replay byte for byte.
 *
 * Step 3 stores a number where the schema says text. The service reads the
 * offers as documents, so the schema casts the number to text. A read that
 * skipped the cast would answer a number, and that step would fail.
 *
 * The store failure runs on a second database whose `offers` is a view that
 * fails when read, which is a real store refusal and not a stub. The
 * database names are fixed, so a text that names a namespace stays the same
 * on replay.
 */
const DATABASE = 'involve_read_6465';
const FAILING_DATABASE = `${DATABASE}_failing`;
const OFFERS = 'offers';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

/** A fixed id, so a recording never holds a generated one. */
const oid = (n: number): Types.ObjectId =>
  new Types.ObjectId(`0f${n.toString(16).padStart(22, '0')}`);

/** One offer with the fields the catalogue always has; `fields` adds or replaces. */
const offer = (n: number, fields: Row = {}): Row => ({
  _id: oid(n),
  source: 'involve',
  offer_id: n,
  offer_name: `Shop ${n}`,
  ...fields,
});

/** Every Nest level and `console` call of a step, on every channel. */
function everyLog(): EffectSource {
  let capture: EveryLogCapture | undefined;
  return {
    begin() {
      capture?.restore();
      capture = captureEveryLog();
    },
    end() {
      const calls = (capture?.calls ?? []).map((call) => ({
        via: call.via,
        args: call.args.map(String),
      }));
      const writes = [...(capture?.writes ?? [])];
      capture?.restore();
      capture = undefined;
      return { calls, writes };
    },
  };
}

/** The error a rejected call raised, as the part of it a person reads. */
function rejection(error: unknown): Row {
  const driver = error as {
    name?: string;
    code?: number;
    codeName?: string;
    message?: string;
  };
  return {
    rejected: true,
    name: driver.name,
    code: driver.code,
    codeName: driver.codeName,
    message: driver.message,
  };
}

describeLocalMongo(
  'InvolveService.getCategoryList, recorded service output (#6465 Part 4)',
  () => {
    jest.setTimeout(120_000);
    let monitored: Connection;
    let plain: Connection;
    let real: Model<Offer>;
    let failing: Model<Offer>;

    const conn = () => plain;
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/involve-read'),
      {
        effects: {
          logs: everyLog(),
          commands: mongoCommandLog(() => monitored, [OFFERS]),
          offerRows: changedRowsIn(conn, OFFERS),
        },
      },
    );

    beforeAll(async () => {
      const uri = localMongoDatabaseUri(baseMongoUri!, DATABASE);
      monitored = await mongoose
        .createConnection(uri, {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      plain = await mongoose
        .createConnection(uri, { autoIndex: false, autoCreate: false })
        .asPromise();
      await plain.dropDatabase();
      const failingDb = monitored.useDb(FAILING_DATABASE, { useCache: true });
      await failingDb.dropDatabase();
      await createFailingView(failingDb, `${OFFERS}_base`, OFFERS);
      real = monitored.model(Offer.name, OfferSchema);
      failing = failingDb.model(Offer.name, OfferSchema);
      expect(real.collection.name).toBe(OFFERS);
      expect(real.db.name).toBe(DATABASE);
      expect(failing.db.name).toBe(FAILING_DATABASE);
    });

    afterAll(async () => {
      await plain?.dropDatabase().catch(() => undefined);
      await monitored
        ?.useDb(FAILING_DATABASE, { useCache: true })
        .dropDatabase()
        .catch(() => undefined);
      await monitored?.close();
      await plain?.close();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    /** Clears the collection, then stores the offers a step starts from. */
    async function prepare(offers: Row[] = []): Promise<void> {
      await plain
        .db!.collection(OFFERS)
        .drop()
        .catch(() => undefined);
      if (offers.length > 0) {
        await plain.db!.collection(OFFERS).insertMany(offers);
      }
    }

    /**
     * The service on the offer model of one database. The constructor is the
     * one line the move changes: the read ports follow the storage-index port.
     */
    function service(offers: Model<Offer>): InvolveService {
      return new InvolveService(
        { get: jest.fn(), set: jest.fn() } as never,
        offers as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        new MongoInvolveStorageIndexAdapter(offers, {} as never),
        new MongoInvolveReadAdapter(
          offers,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
        ),
        new MongoUserReadAdapter({} as never),
        new MongoInvolveClickWriteAdapter(
          offers as never,
          {} as never,
          {} as never,
        ),
        new MongoAffiliateCatalogueAdapter(offers as never, {} as never),
        new MongoInvolveMintReservationAdapter({} as never),
        new MongoInvolveCatalogueSyncAdapter(offers as never, {} as never),
      );
    }

    const categories = (offers: Model<Offer>) => () =>
      service(offers).getCategoryList();

    it('01-category-list-each-category-once-in-first-seen-order', async () => {
      // Not in alphabetical order, so a sorted answer would differ.
      await replay(
        '01-category-list-each-category-once-in-first-seen-order',
        'getCategoryList',
        categories(real),
        () =>
          prepare([
            offer(1, { categories: 'Fashion' }),
            offer(2, { categories: 'Travel' }),
            offer(3, { categories: 'Fashion' }),
            offer(4, { categories: 'Beauty' }),
            offer(5, { categories: 'Travel' }),
          ]),
      );
    });

    it('02-category-list-skips-an-offer-with-no-category-or-an-empty-one', async () => {
      await replay(
        '02-category-list-skips-an-offer-with-no-category-or-an-empty-one',
        'getCategoryList',
        categories(real),
        () =>
          prepare([
            offer(1, { categories: 'Fashion' }),
            offer(2),
            offer(3, { categories: '' }),
            offer(4, { categories: 'Beauty' }),
          ]),
      );
    });

    it('03-category-list-reads-a-stored-number-as-text', async () => {
      await replay(
        '03-category-list-reads-a-stored-number-as-text',
        'getCategoryList',
        categories(real),
        () =>
          prepare([
            offer(1, { categories: 42 }),
            offer(2, { categories: 'Fashion' }),
          ]),
      );
    });

    it('04-category-list-no-offers', async () => {
      await replay(
        '04-category-list-no-offers',
        'getCategoryList',
        categories(real),
        () => prepare([]),
      );
    });

    it('05-category-list-store-down', async () => {
      await replay(
        '05-category-list-store-down',
        'getCategoryList',
        () =>
          service(failing)
            .getCategoryList()
            .then(
              () => ({ rejected: false }),
              (error: unknown) => rejection(error),
            ),
        () => prepare([]),
      );
    });
  },
);
