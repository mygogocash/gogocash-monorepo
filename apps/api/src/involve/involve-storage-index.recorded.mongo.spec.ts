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
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';

import { Offer, OfferSchema } from '../offer/schemas/offer.schema';
import { MongoInvolveStorageIndexAdapter } from './involve-storage-index.mongo.adapter';
import { MongoInvolveClickWriteAdapter } from './involve-click-write.mongo.adapter';
import { MongoInvolveReadAdapter } from './involve-read.mongo.adapter';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { InvolveService } from './involve.service';
import { Deeplink, DeeplinkSchema } from './schemas/deeplink.schema';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { MongoInvolveCatalogueSyncAdapter } from './involve-catalogue-sync.mongo.adapter';
import { MongoInvolveMintReservationAdapter } from './involve-mint-reservation.mongo.adapter';

/**
 * #6465 Part 3. The six storage-index routines of `InvolveService` answer no
 * route, so each call is recorded here: its answer, every log line on every
 * channel, the rows it changed, the indexes the collections hold afterwards,
 * and every driver command it sent. The files were recorded on the code
 * before the move. The calls now reach the store through
 * `InvolveStorageIndexPort`, and they must replay byte for byte.
 *
 * What a command is. A started command is read from the wire (a BSON round
 * trip), without the fields that change on every run (`lsid`, `$db`,
 * `$clusterTime`, `txnNumber`, `$readPreference`). It is kept twice: as JSON
 * (relaxed extended JSON, which keeps the key order) so a person can read it,
 * and as the hex of its BSON bytes, so the comparison is byte for byte and
 * tells an int32 from a double. The shared command summary drops
 * `dropIndexes` and the options of an index, so this file keeps its own.
 *
 * The database names are fixed, so a text that names a namespace stays the
 * same on replay. Reads and seeds go through a second connection that does
 * not monitor commands, so none of them is a command of a step.
 *
 * Store failures: each failing step runs on a second database whose
 * collections are views. The server refuses an index command on a view, which
 * is a real store refusal and not a stub. The one fault a view cannot give is
 * a `dropIndexes` that fails for a reason other than "not found" after the
 * index it follows was created, and the test replica set has no fail points,
 * so steps 18 and 19 reject that one call on the collection object. A
 * rejected call never reaches the server, so the recording holds only the
 * commands that were sent.
 */
const DATABASE = 'involve_storage_index_6465';
const FAILING_DATABASE = `${DATABASE}_failing`;

const OFFERS = 'offers';
const DEEPLINKS = 'deeplinks';
const EVENTS = 'gogosense_activation_events';
const RESERVATIONS = 'affiliate_mint_reservations';
const COLLECTIONS = [OFFERS, DEEPLINKS, EVENTS, RESERVATIONS] as const;
type CollectionName = (typeof COLLECTIONS)[number];

const MANUAL_IDENTITY = 'manual_offer_provider_identity_unique_v1';
const ACTIVATION_TTL = 'manual_offer_activation_expiry_v1';
const RETENTION_V3 = 'affiliate_mint_reservation_safe_expiry_v3';
const RETENTION_V2 = 'affiliate_mint_reservation_safe_expiry_v2';
const RETENTION_V1 = 'affiliate_mint_reservation_safe_expiry_v1';
const STUCK_SWEEP = 'affiliate_mint_reservation_stuck_sweep_v1';
const DESTINATION = 'affiliate_destination_identity_unique_v1';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;
type IndexSeed = {
  key: Record<string, 1 | -1>;
  name: string;
  options?: Record<string, unknown>;
};
type State = {
  offers?: Row[];
  deeplinks?: Row[];
  events?: Row[];
  indexes?: Partial<Record<CollectionName, IndexSeed[]>>;
};
type Models = { offers: Model<Offer>; deeplinks: Model<Deeplink> };

/** A fixed id, so a recording never holds a generated one. */
function oid(n: number): Types.ObjectId {
  return new Types.ObjectId(`0f${n.toString(16).padStart(22, '0')}`);
}

/** A seed row with no `undefined` value: the driver stores that as null. */
function row(fields: Row): Row {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  );
}

const STRIPPED = new Set([
  'lsid',
  '$db',
  '$clusterTime',
  'txnNumber',
  '$readPreference',
]);

/**
 * Every command a step sends to a collection, in the order it was sent. A
 * command with no collection (`hello`, `ping`) is left out.
 */
function commandLog(connection: () => Connection): EffectSource {
  const { BSON } = mongoose.mongo;
  const seen: unknown[] = [];
  type Started = { commandName: string; command: Record<string, unknown> };
  let listener: ((event: Started) => void) | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        const wire = BSON.deserialize(BSON.serialize(event.command)) as Row;
        const target = wire[event.commandName];
        if (typeof target !== 'string') return;
        const body: Row = {};
        for (const [key, value] of Object.entries(wire)) {
          if (!STRIPPED.has(key)) body[key] = value;
        }
        seen.push({
          command: event.commandName,
          collection: target,
          body: BSON.EJSON.serialize(body, { relaxed: true }),
          bson: Buffer.from(BSON.serialize(body)).toString('hex'),
        });
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) {
        client().off('commandStarted', listener);
        listener = undefined;
      }
      return seen.splice(0);
    },
  };
}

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

/** The user indexes each collection holds after the step, by name. */
function userIndexes(connection: () => Connection): EffectSource {
  return {
    begin: () => undefined,
    end: async () => {
      const out: Record<string, unknown> = {};
      for (const name of COLLECTIONS) {
        const listed = await connection()
          .db!.collection(name)
          .listIndexes()
          .toArray()
          .catch(() => []);
        out[name] = listed
          .filter((index) => index.name !== '_id_')
          .map((index) => ({
            name: index.name,
            key: Object.entries(index.key),
            ...(index.unique === true ? { unique: true } : {}),
            ...(index.sparse === true ? { sparse: true } : {}),
            ...(index.expireAfterSeconds === undefined
              ? {}
              : { expireAfterSeconds: index.expireAfterSeconds }),
            ...(index.partialFilterExpression === undefined
              ? {}
              : { partialFilterExpression: index.partialFilterExpression }),
          }))
          .sort((a, b) => (a.name < b.name ? -1 : 1));
      }
      return out;
    },
  };
}

describeLocalMongo(
  'Involve storage-index routines, recorded service output (#6465 Part 3)',
  () => {
    jest.setTimeout(120_000);
    let monitored: Connection;
    let plain: Connection;
    let real: Models;
    let failing: Models;

    const conn = () => plain;
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/involve-storage-index'),
      {
        effects: {
          logs: everyLog(),
          commands: commandLog(() => monitored),
          indexes: userIndexes(conn),
          offerRows: changedRowsIn(conn, OFFERS),
          deeplinkRows: changedRowsIn(conn, DEEPLINKS),
          eventRows: changedRowsIn(conn, EVENTS),
          reservationRows: changedRowsIn(conn, RESERVATIONS),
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
      // Every collection the routines touch is a view in this database: the
      // server refuses an index command on a view.
      for (const name of COLLECTIONS) {
        await createFailingView(failingDb, `${name}_base`, name);
      }
      real = {
        offers: monitored.model(Offer.name, OfferSchema),
        deeplinks: monitored.model(Deeplink.name, DeeplinkSchema),
      };
      failing = {
        offers: failingDb.model(Offer.name, OfferSchema),
        deeplinks: failingDb.model(Deeplink.name, DeeplinkSchema),
      };
      expect(real.offers.collection.name).toBe(OFFERS);
      expect(real.deeplinks.collection.name).toBe(DEEPLINKS);
      expect(real.deeplinks.db.name).toBe(DATABASE);
      expect(failing.deeplinks.db.name).toBe(FAILING_DATABASE);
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

    /** Clears the four collections, then applies one case. */
    async function prepare(state: State = {}): Promise<void> {
      for (const name of COLLECTIONS) {
        await plain
          .db!.collection(name)
          .drop()
          .catch(() => undefined);
      }
      const rows: Array<[CollectionName, Row[] | undefined]> = [
        [OFFERS, state.offers],
        [DEEPLINKS, state.deeplinks],
        [EVENTS, state.events],
      ];
      for (const [name, seeds] of rows) {
        if (seeds && seeds.length > 0) {
          await plain.db!.collection(name).insertMany(seeds.map(row));
        }
      }
      for (const [name, seeds] of Object.entries(state.indexes ?? {})) {
        for (const seed of seeds ?? []) {
          await plain.db!.collection(name).createIndex(seed.key, {
            name: seed.name,
            ...(seed.options ?? {}),
          });
        }
      }
    }

    /**
     * The service on the models of one database. The constructor is the one
     * line the move changes: the storage-index port follows the integrity
     * service.
     */
    function service(models: Models = real): InvolveService {
      return new InvolveService(
        { get: jest.fn(), set: jest.fn() } as never,
        models.offers as never,
        models.deeplinks as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        new MongoInvolveStorageIndexAdapter(models.offers, models.deeplinks),
        new MongoInvolveReadAdapter(
          models.offers as never,
          {} as never,
          {} as never,
          {} as never,
          models.deeplinks as never,
        ),
        new MongoUserReadAdapter({} as never),
        new MongoInvolveClickWriteAdapter(
          models.offers as never,
          models.deeplinks as never,
          {} as never,
        ),
        new MongoAffiliateCatalogueAdapter(models.offers as never, {} as never),
        new MongoInvolveMintReservationAdapter(models.deeplinks as never),
        new MongoInvolveCatalogueSyncAdapter(
          models.offers as never,
          {} as never,
        ),
      );
    }

    type DestinationCheck = { hasDestinationIdentityIndex(): Promise<boolean> };
    const hasDestination = (svc: InvolveService) =>
      (svc as unknown as DestinationCheck).hasDestinationIdentityIndex();

    const manualOffer = (n: number, fields: Row = {}): Row => ({
      _id: oid(n),
      source: 'manual',
      offer_id: n,
      provider_offer_id: 7001,
      provider_merchant_id: 70010,
      ...fields,
    });

    const MANUAL_IDENTITY_INDEX: IndexSeed = {
      key: { source: 1, provider_offer_id: 1, provider_merchant_id: 1 },
      name: MANUAL_IDENTITY,
      options: {
        unique: true,
        partialFilterExpression: {
          source: 'manual',
          provider_offer_id: { $type: 'number' },
          provider_merchant_id: { $type: 'number' },
        },
      },
    };

    const ACTIVATION_INDEX: IndexSeed = {
      key: { expires_at: 1 },
      name: ACTIVATION_TTL,
      options: {
        expireAfterSeconds: 0,
        partialFilterExpression: { source: 'shop_detail_manual' },
      },
    };

    const FAR_FUTURE = new Date('2099-01-01T00:00:00.000Z');

    const retention = (
      name: string,
      statuses: string[],
      expireAfterSeconds = 0,
    ): IndexSeed => ({
      key: { expires_at: 1 },
      name,
      options: {
        expireAfterSeconds,
        partialFilterExpression: { status: { $in: statuses } },
      },
    });

    const SWEEP_INDEX: IndexSeed = {
      key: { status: 1, lease_expires_at: 1, ops_alerted_at: 1 },
      name: STUCK_SWEEP,
    };

    const DESTINATION_KEY = {
      source: 1,
      user_id: 1,
      offer_id: 1,
      merchant_id: 1,
      destination_hash: 1,
    } as const;
    const SAFE_PARTIAL = {
      destination_hash: { $type: 'string' },
      source: { $type: 'string' },
    };
    const DESTINATION_INDEX: IndexSeed = {
      key: { ...DESTINATION_KEY },
      name: DESTINATION,
      options: { unique: true, partialFilterExpression: SAFE_PARTIAL },
    };

    const HASH_A = 'a'.repeat(64);
    const HASH_B = 'b'.repeat(64);
    const USER_1 = oid(9001);
    const USER_2 = oid(9002);
    let deeplinkId = 0;
    const deeplink = (fields: Row = {}): Row => ({
      _id: oid(8000 + ++deeplinkId),
      source: 'involve',
      user_id: USER_1,
      offer_id: 339,
      merchant_id: 7339,
      destination_hash: HASH_A,
      deeplink: 'https://invol.co/seed',
      ...fields,
    });
    const resetDeeplinkIds = () => {
      deeplinkId = 0;
    };

    /** One recorded step: a name, what it records, and what it runs. */
    type Step = {
      name: string;
      title: string;
      method: string;
      case: string;
      state?: State | (() => State);
      run: () => Promise<unknown>;
    };

    const METHOD = (m: string) => `InvolveService.${m}`;

    describe('ensureManualProviderIdentityIndex', () => {
      const steps: Step[] = [
        {
          name: '01-manual-identity-creates-the-unique-partial-index',
          title:
            'creates the unique partial index on the manual provider identity',
          method: METHOD('ensureManualProviderIdentityIndex'),
          case: 'two manual rows with different identities and one involve row',
          state: () => ({
            offers: [
              manualOffer(1),
              manualOffer(2, { provider_offer_id: 7002 }),
              manualOffer(3, { source: 'involve' }),
            ],
          }),
          run: () => service().ensureManualProviderIdentityIndex(),
        },
        {
          name: '02-manual-identity-is-safe-to-run-again',
          title:
            'sends the same create again and answers true when the index already exists',
          method: METHOD('ensureManualProviderIdentityIndex'),
          case: 'the exact index is already there',
          state: { indexes: { offers: [MANUAL_IDENTITY_INDEX] } },
          run: () => service().ensureManualProviderIdentityIndex(),
        },
        {
          name: '03-manual-identity-is-refused-while-two-manual-rows-share-an-identity',
          title:
            'warns and answers false when two manual rows share one provider identity',
          method: METHOD('ensureManualProviderIdentityIndex'),
          case: 'two manual rows hold provider ids 7001 and 70010',
          state: () => ({ offers: [manualOffer(1), manualOffer(2)] }),
          run: () => service().ensureManualProviderIdentityIndex(),
        },
        {
          name: '04-manual-identity-ignores-rows-the-partial-filter-leaves-out',
          title:
            'creates the index although rows outside the partial filter repeat an identity',
          method: METHOD('ensureManualProviderIdentityIndex'),
          case: 'a repeated identity on another source, on string ids and with no merchant id',
          state: () => ({
            offers: [
              manualOffer(1, { source: 'involve' }),
              manualOffer(2, { source: 'involve' }),
              manualOffer(3, {
                provider_offer_id: '7001',
                provider_merchant_id: '70010',
              }),
              manualOffer(4, {
                provider_offer_id: '7001',
                provider_merchant_id: '70010',
              }),
              manualOffer(5, { provider_merchant_id: undefined }),
              manualOffer(6, { provider_merchant_id: undefined }),
            ],
          }),
          run: () => service().ensureManualProviderIdentityIndex(),
        },
        {
          name: '05-manual-identity-meets-another-index-of-the-same-name',
          title:
            'warns and answers false when an index of that name has other options',
          method: METHOD('ensureManualProviderIdentityIndex'),
          case: 'same name and key, not unique and not partial',
          state: {
            indexes: {
              offers: [
                {
                  key: MANUAL_IDENTITY_INDEX.key,
                  name: MANUAL_IDENTITY,
                },
              ],
            },
          },
          run: () => service().ensureManualProviderIdentityIndex(),
        },
        {
          name: '06-manual-identity-store-failure',
          title: 'warns and answers false when the store refuses the index',
          method: METHOD('ensureManualProviderIdentityIndex'),
          case: 'offers is a view',
          run: () => service(failing).ensureManualProviderIdentityIndex(),
        },
        {
          name: '07-manual-identity-concurrent-calls-send-one-create',
          title: 'sends one create for two calls made together',
          method: METHOD('ensureManualProviderIdentityIndex'),
          case: 'two concurrent calls on one service',
          run: () => {
            const svc = service();
            return Promise.all([
              svc.ensureManualProviderIdentityIndex(),
              svc.ensureManualProviderIdentityIndex(),
            ]);
          },
        },
      ];
      for (const step of steps) stepIt(step);
    });

    describe('ensureManualActivationRetentionIndex', () => {
      const receipts = (): Row[] => [
        {
          _id: oid(101),
          user_id: 'u1',
          source: 'shop_detail_manual',
          expires_at: FAR_FUTURE,
        },
        {
          _id: oid(102),
          user_id: 'u2',
          source: 'shop_detail',
          expires_at: FAR_FUTURE,
        },
      ];
      const steps: Step[] = [
        {
          name: '08-activation-retention-creates-the-partial-ttl-index',
          title:
            'creates the partial TTL index and leaves every event as it was',
          method: METHOD('ensureManualActivationRetentionIndex'),
          case: 'one manual receipt and one other event',
          state: () => ({ events: receipts() }),
          run: () => service().ensureManualActivationRetentionIndex(),
        },
        {
          name: '09-activation-retention-is-safe-to-run-again',
          title: 'answers true when the TTL index already exists',
          method: METHOD('ensureManualActivationRetentionIndex'),
          case: 'the exact index is already there',
          state: () => ({
            events: receipts(),
            indexes: { [EVENTS]: [ACTIVATION_INDEX] },
          }),
          run: () => service().ensureManualActivationRetentionIndex(),
        },
        {
          name: '10-activation-retention-meets-another-ttl-of-the-same-name',
          title:
            'warns and answers false when the index of that name expires at another time',
          method: METHOD('ensureManualActivationRetentionIndex'),
          case: 'same name and key, expireAfterSeconds 3600',
          state: {
            indexes: {
              [EVENTS]: [
                {
                  ...ACTIVATION_INDEX,
                  options: {
                    expireAfterSeconds: 3600,
                    partialFilterExpression: { source: 'shop_detail_manual' },
                  },
                },
              ],
            },
          },
          run: () => service().ensureManualActivationRetentionIndex(),
        },
        {
          name: '11-activation-retention-store-failure',
          title: 'warns and answers false when the store refuses the index',
          method: METHOD('ensureManualActivationRetentionIndex'),
          case: 'gogosense_activation_events is a view',
          run: () => service(failing).ensureManualActivationRetentionIndex(),
        },
        {
          name: '48-activation-retention-concurrent-calls-send-one-create',
          title: 'sends one create for two calls made together',
          method: METHOD('ensureManualActivationRetentionIndex'),
          case: 'two concurrent calls on one service',
          run: () => {
            const svc = service();
            return Promise.all([
              svc.ensureManualActivationRetentionIndex(),
              svc.ensureManualActivationRetentionIndex(),
            ]);
          },
        },
      ];
      for (const step of steps) stepIt(step);
    });

    describe('ensureMintReservationRetentionIndex', () => {
      const V3_STATUSES = [
        'reserved',
        'committed',
        'pre_mint_failed',
        'provider_rejected',
      ];
      const V2 = retention(RETENTION_V2, ['committed', 'pre_mint_failed']);
      const V1 = retention(RETENTION_V1, ['committed']);
      /** Rejects the next `dropIndex` of each name given, as the server would for a reason other than "not found". */
      const refusingDrops = (names: string[]) => {
        const collection = monitored.collection(RESERVATIONS) as unknown as {
          dropIndex(name: string, ...rest: unknown[]): Promise<unknown>;
        };
        const real = collection.dropIndex.bind(collection);
        let refused = 0;
        const spy = jest
          .spyOn(collection, 'dropIndex')
          .mockImplementation((name: string, ...rest: unknown[]) => {
            if (names.includes(name)) {
              refused += 1;
              return Promise.reject(
                Object.assign(new Error('not authorized to drop an index'), {
                  code: 13,
                  codeName: 'Unauthorized',
                }),
              );
            }
            return real(name, ...rest);
          });
        return {
          done: () => {
            spy.mockRestore();
            expect(refused).toBe(names.length);
          },
        };
      };
      const steps: Step[] = [
        {
          name: '12-reservation-retention-creates-v3-and-finds-no-older-index',
          title:
            'creates v3, then tries both older names and keeps quiet when neither exists',
          method: METHOD('ensureMintReservationRetentionIndex'),
          case: 'no retention index yet',
          run: () => service().ensureMintReservationRetentionIndex(),
        },
        {
          name: '13-reservation-retention-replaces-v2-and-v1',
          title: 'creates v3 and then removes v2 and v1, in that order',
          method: METHOD('ensureMintReservationRetentionIndex'),
          case: 'v2 and v1 exist with narrower partial filters',
          state: { indexes: { [RESERVATIONS]: [V2, V1] } },
          run: () => service().ensureMintReservationRetentionIndex(),
        },
        {
          name: '14-reservation-retention-removes-v1-when-v2-is-already-gone',
          title: 'removes v1 and keeps quiet about the v2 that is not there',
          method: METHOD('ensureMintReservationRetentionIndex'),
          case: 'only v1 exists',
          state: { indexes: { [RESERVATIONS]: [V1] } },
          run: () => service().ensureMintReservationRetentionIndex(),
        },
        {
          name: '15-reservation-retention-removes-v2-when-v1-is-already-gone',
          title: 'removes v2 and keeps quiet about the v1 that is not there',
          method: METHOD('ensureMintReservationRetentionIndex'),
          case: 'only v2 exists',
          state: { indexes: { [RESERVATIONS]: [V2] } },
          run: () => service().ensureMintReservationRetentionIndex(),
        },
        {
          name: '16-reservation-retention-keeps-v2-and-v1-when-v3-cannot-be-created',
          title:
            'warns, answers false and removes nothing when v3 cannot be created',
          method: METHOD('ensureMintReservationRetentionIndex'),
          case: 'v3 exists with expireAfterSeconds 3600, beside v2 and v1',
          state: {
            indexes: {
              [RESERVATIONS]: [
                retention(RETENTION_V3, V3_STATUSES, 3600),
                V2,
                V1,
              ],
            },
          },
          run: () => service().ensureMintReservationRetentionIndex(),
        },
        {
          name: '17-reservation-retention-store-failure',
          title: 'warns and answers false when the store refuses the index',
          method: METHOD('ensureMintReservationRetentionIndex'),
          case: 'affiliate_mint_reservations is a view',
          run: () => service(failing).ensureMintReservationRetentionIndex(),
        },
        {
          name: '18-reservation-retention-warns-once-for-an-index-it-cannot-remove',
          title:
            'warns once and still answers true when v2 cannot be removed and v1 can',
          method: METHOD('ensureMintReservationRetentionIndex'),
          case: 'the drop of v2 is refused as Unauthorized (rejected on the collection object)',
          state: { indexes: { [RESERVATIONS]: [V2, V1] } },
          run: async () => {
            const refusing = refusingDrops([RETENTION_V2]);
            try {
              return await service().ensureMintReservationRetentionIndex();
            } finally {
              refusing.done();
            }
          },
        },
        {
          name: '19-reservation-retention-warns-for-each-index-it-cannot-remove',
          title:
            'warns twice and still answers true when neither older index can be removed',
          method: METHOD('ensureMintReservationRetentionIndex'),
          case: 'the drops of v2 and v1 are refused as Unauthorized',
          state: { indexes: { [RESERVATIONS]: [V2, V1] } },
          run: async () => {
            const refusing = refusingDrops([RETENTION_V2, RETENTION_V1]);
            try {
              return await service().ensureMintReservationRetentionIndex();
            } finally {
              refusing.done();
            }
          },
        },
        {
          name: '49-reservation-retention-concurrent-calls-run-once',
          title:
            'creates v3 once and tries each older name once for two calls made together',
          method: METHOD('ensureMintReservationRetentionIndex'),
          case: 'two concurrent calls on one service, v2 and v1 exist',
          state: { indexes: { [RESERVATIONS]: [V2, V1] } },
          run: () => {
            const svc = service();
            return Promise.all([
              svc.ensureMintReservationRetentionIndex(),
              svc.ensureMintReservationRetentionIndex(),
            ]);
          },
        },
      ];
      for (const step of steps) stepIt(step);
    });

    describe('ensureStuckReservationSweepIndex', () => {
      const steps: Step[] = [
        {
          name: '20-stuck-sweep-creates-the-compound-index',
          title: 'creates the status, lease and alert index',
          method: METHOD('ensureStuckReservationSweepIndex'),
          case: 'no index yet',
          run: () => service().ensureStuckReservationSweepIndex(),
        },
        {
          name: '21-stuck-sweep-is-safe-to-run-again',
          title: 'answers true when the index already exists',
          method: METHOD('ensureStuckReservationSweepIndex'),
          case: 'the exact index is already there',
          state: { indexes: { [RESERVATIONS]: [SWEEP_INDEX] } },
          run: () => service().ensureStuckReservationSweepIndex(),
        },
        {
          name: '22-stuck-sweep-meets-another-index-of-the-same-name',
          title:
            'warns and answers false when an index of that name has another key',
          method: METHOD('ensureStuckReservationSweepIndex'),
          case: 'same name, key { status: 1 }',
          state: {
            indexes: {
              [RESERVATIONS]: [{ key: { status: 1 }, name: STUCK_SWEEP }],
            },
          },
          run: () => service().ensureStuckReservationSweepIndex(),
        },
        {
          name: '23-stuck-sweep-store-failure',
          title: 'warns and answers false when the store refuses the index',
          method: METHOD('ensureStuckReservationSweepIndex'),
          case: 'affiliate_mint_reservations is a view',
          run: () => service(failing).ensureStuckReservationSweepIndex(),
        },
        {
          name: '50-stuck-sweep-concurrent-calls-send-one-create',
          title: 'sends one create for two calls made together',
          method: METHOD('ensureStuckReservationSweepIndex'),
          case: 'two concurrent calls on one service',
          run: () => {
            const svc = service();
            return Promise.all([
              svc.ensureStuckReservationSweepIndex(),
              svc.ensureStuckReservationSweepIndex(),
            ]);
          },
        },
      ];
      for (const step of steps) stepIt(step);
    });

    describe('ensureDestinationIdentityIndex', () => {
      const steps: Step[] = [
        {
          name: '24-destination-index-is-created-on-an-empty-collection',
          title: 'runs the preflight and creates the unique partial index',
          method: METHOD('ensureDestinationIdentityIndex'),
          case: 'no deeplinks',
          run: () => service().ensureDestinationIdentityIndex(),
        },
        {
          name: '25-destination-index-preflight-passes-when-one-identity-field-differs',
          title:
            'passes the preflight when each row differs from the base row in one identity field only',
          method: METHOD('ensureDestinationIdentityIndex'),
          case: 'six rows: the base, and one row each with another source, user, offer, merchant and hash',
          state: () => {
            resetDeeplinkIds();
            return {
              deeplinks: [
                deeplink(),
                deeplink({ source: 'optimise' }),
                deeplink({ user_id: USER_2 }),
                deeplink({ offer_id: 340 }),
                deeplink({ merchant_id: 7340 }),
                deeplink({ destination_hash: HASH_B }),
              ],
            };
          },
          run: () => service().ensureDestinationIdentityIndex(),
        },
        {
          name: '26-destination-index-is-refused-while-a-hashed-identity-is-held-twice',
          title:
            'warns, answers false and sends no create when a hashed identity is held twice',
          method: METHOD('ensureDestinationIdentityIndex'),
          case: 'two rows with the same source, user, offer, merchant and hash',
          state: () => {
            resetDeeplinkIds();
            return {
              deeplinks: [
                deeplink(),
                deeplink({ deeplink: 'https://invol.co/second' }),
                deeplink({ offer_id: 340 }),
              ],
            };
          },
          run: () => service().ensureDestinationIdentityIndex(),
        },
        {
          name: '27-destination-index-ignores-repeats-that-have-no-string-hash',
          title:
            'creates the index although rows with no string hash repeat an identity',
          method: METHOD('ensureDestinationIdentityIndex'),
          case: 'repeats with the hash missing, null and a number',
          state: () => {
            resetDeeplinkIds();
            return {
              deeplinks: [
                deeplink({ destination_hash: undefined }),
                deeplink({ destination_hash: undefined }),
                deeplink({ destination_hash: null }),
                deeplink({ destination_hash: null }),
                deeplink({ destination_hash: 12345 }),
                deeplink({ destination_hash: 12345 }),
              ],
            };
          },
          run: () => service().ensureDestinationIdentityIndex(),
        },
        {
          name: '28-destination-index-ignores-repeats-that-have-no-string-source',
          title:
            'creates the index although rows with no string source repeat an identity',
          method: METHOD('ensureDestinationIdentityIndex'),
          case: 'repeats with the source missing, null and a number',
          state: () => {
            resetDeeplinkIds();
            return {
              deeplinks: [
                deeplink({ source: undefined }),
                deeplink({ source: undefined }),
                deeplink({ source: null }),
                deeplink({ source: null }),
                deeplink({ source: 7 }),
                deeplink({ source: 7 }),
              ],
            };
          },
          run: () => service().ensureDestinationIdentityIndex(),
        },
        {
          name: '29-destination-index-is-safe-to-run-again',
          title:
            'runs the preflight and the create again when the index already exists',
          method: METHOD('ensureDestinationIdentityIndex'),
          case: 'the exact index is already there',
          state: { indexes: { [DEEPLINKS]: [DESTINATION_INDEX] } },
          run: () => service().ensureDestinationIdentityIndex(),
        },
        {
          name: '30-destination-index-accepts-a-stricter-index-that-won-the-race',
          title:
            'answers true after the create fails when a stricter non-partial index of that name exists',
          method: METHOD('ensureDestinationIdentityIndex'),
          case: 'same name and key, unique, no partial filter',
          state: {
            indexes: {
              [DEEPLINKS]: [
                {
                  key: { ...DESTINATION_KEY },
                  name: DESTINATION,
                  options: { unique: true },
                },
              ],
            },
          },
          run: () => service().ensureDestinationIdentityIndex(),
        },
        {
          name: '31-destination-index-never-becomes-ready-behind-a-non-unique-index',
          title:
            'polls twenty times, warns and answers false when the index of that name is not unique',
          method: METHOD('ensureDestinationIdentityIndex'),
          case: 'same name and key, not unique',
          state: {
            indexes: {
              [DEEPLINKS]: [{ key: { ...DESTINATION_KEY }, name: DESTINATION }],
            },
          },
          run: () => service().ensureDestinationIdentityIndex(),
        },
        {
          name: '32-destination-index-store-failure',
          title:
            'polls twenty times, warns and answers false when the store refuses the index',
          method: METHOD('ensureDestinationIdentityIndex'),
          case: 'deeplinks is a view',
          run: () => service(failing).ensureDestinationIdentityIndex(),
        },
        {
          name: '33-destination-index-concurrent-calls-run-once',
          title:
            'runs one preflight and one create for two calls made together',
          method: METHOD('ensureDestinationIdentityIndex'),
          case: 'two concurrent calls on one service',
          run: () => {
            const svc = service();
            return Promise.all([
              svc.ensureDestinationIdentityIndex(),
              svc.ensureDestinationIdentityIndex(),
            ]);
          },
        },
        {
          name: '34-destination-index-rechecks-a-ready-index-and-skips-the-preflight',
          title: 'lists the indexes and sends no preflight on the second call',
          method: METHOD('ensureDestinationIdentityIndex'),
          case: 'two sequential calls on one service',
          run: async () => {
            const svc = service();
            const first = await svc.ensureDestinationIdentityIndex();
            const second = await svc.ensureDestinationIdentityIndex();
            return [first, second];
          },
        },
        {
          name: '35-destination-index-is-built-again-after-an-operator-drops-it',
          title:
            'runs the preflight and the create again when the ready index was dropped',
          method: METHOD('ensureDestinationIdentityIndex'),
          case: 'a call, the index dropped outside the service, a second call',
          run: async () => {
            const svc = service();
            const first = await svc.ensureDestinationIdentityIndex();
            await plain.db!.collection(DEEPLINKS).dropIndex(DESTINATION);
            const second = await svc.ensureDestinationIdentityIndex();
            return [first, second];
          },
        },
      ];
      for (const step of steps) stepIt(step);
    });

    describe('hasDestinationIdentityIndex', () => {
      const withIndex = (seed: IndexSeed): State => ({
        indexes: { [DEEPLINKS]: [seed] },
      });
      const steps: Step[] = [
        {
          name: '36-destination-check-accepts-the-exact-partial-index',
          title: 'answers true for the exact index',
          method: METHOD('hasDestinationIdentityIndex'),
          case: 'five keys, unique, the two string-type predicates',
          state: withIndex(DESTINATION_INDEX),
          run: () => hasDestination(service()),
        },
        {
          name: '37-destination-check-accepts-a-stricter-non-partial-index',
          title: 'answers true for a unique index with no partial filter',
          method: METHOD('hasDestinationIdentityIndex'),
          case: 'five keys, unique, no partial filter',
          state: withIndex({
            ...DESTINATION_INDEX,
            options: { unique: true },
          }),
          run: () => hasDestination(service()),
        },
        {
          name: '38-destination-check-refuses-a-non-unique-index',
          title: 'answers false for an index that is not unique',
          method: METHOD('hasDestinationIdentityIndex'),
          case: 'five keys, the exact partial filter, not unique',
          state: withIndex({
            ...DESTINATION_INDEX,
            options: { partialFilterExpression: SAFE_PARTIAL },
          }),
          run: () => hasDestination(service()),
        },
        {
          name: '39-destination-check-refuses-an-index-with-an-extra-key',
          title: 'answers false for an index with a sixth key',
          method: METHOD('hasDestinationIdentityIndex'),
          case: 'the five keys and unsafe_extra',
          state: withIndex({
            ...DESTINATION_INDEX,
            key: { ...DESTINATION_KEY, unsafe_extra: 1 },
          }),
          run: () => hasDestination(service()),
        },
        {
          name: '40-destination-check-refuses-the-same-keys-in-another-order',
          title: 'answers false for the five keys in another order',
          method: METHOD('hasDestinationIdentityIndex'),
          case: 'user_id and source swapped',
          state: withIndex({
            ...DESTINATION_INDEX,
            key: {
              user_id: 1,
              source: 1,
              offer_id: 1,
              merchant_id: 1,
              destination_hash: 1,
            },
          }),
          run: () => hasDestination(service()),
        },
        {
          name: '41-destination-check-refuses-an-index-with-a-key-missing',
          title: 'answers false for an index without the hash key',
          method: METHOD('hasDestinationIdentityIndex'),
          case: 'four keys, destination_hash left out',
          state: withIndex({
            ...DESTINATION_INDEX,
            key: { source: 1, user_id: 1, offer_id: 1, merchant_id: 1 },
          }),
          run: () => hasDestination(service()),
        },
        {
          name: '42-destination-check-refuses-an-extra-partial-predicate',
          title: 'answers false for a partial filter with a third predicate',
          method: METHOD('hasDestinationIdentityIndex'),
          case: 'the two string-type predicates and environment: dev',
          state: withIndex({
            ...DESTINATION_INDEX,
            options: {
              unique: true,
              partialFilterExpression: { ...SAFE_PARTIAL, environment: 'dev' },
            },
          }),
          run: () => hasDestination(service()),
        },
        {
          name: '43-destination-check-refuses-a-partial-predicate-on-another-type',
          title: 'answers false when the hash predicate is not the string type',
          method: METHOD('hasDestinationIdentityIndex'),
          case: 'destination_hash $type number',
          state: withIndex({
            ...DESTINATION_INDEX,
            options: {
              unique: true,
              partialFilterExpression: {
                source: { $type: 'string' },
                destination_hash: { $type: 'number' },
              },
            },
          }),
          run: () => hasDestination(service()),
        },
        {
          name: '44-destination-check-refuses-a-source-predicate-on-another-type',
          title:
            'answers false when the source predicate is not the string type',
          method: METHOD('hasDestinationIdentityIndex'),
          case: 'source $type number',
          state: withIndex({
            ...DESTINATION_INDEX,
            options: {
              unique: true,
              partialFilterExpression: {
                source: { $type: 'number' },
                destination_hash: { $type: 'string' },
              },
            },
          }),
          run: () => hasDestination(service()),
        },
        {
          name: '45-destination-check-refuses-an-index-under-another-name',
          title: 'answers false for the exact definition under another name',
          method: METHOD('hasDestinationIdentityIndex'),
          case: 'name affiliate_destination_identity_unique_v2',
          state: withIndex({
            ...DESTINATION_INDEX,
            name: 'affiliate_destination_identity_unique_v2',
          }),
          run: () => hasDestination(service()),
        },
        {
          name: '46-destination-check-refuses-a-missing-index',
          title: 'answers false when the collection holds no such index',
          method: METHOD('hasDestinationIdentityIndex'),
          case: 'a row and no user index',
          state: () => {
            resetDeeplinkIds();
            return { deeplinks: [deeplink()] };
          },
          run: () => hasDestination(service()),
        },
        {
          name: '47-destination-check-answers-false-when-the-store-cannot-list',
          title:
            'answers false, and does not throw, when the store cannot list indexes',
          method: METHOD('hasDestinationIdentityIndex'),
          case: 'deeplinks is a view',
          run: () => hasDestination(service(failing)),
        },
      ];
      for (const step of steps) stepIt(step);
    });

    function stepIt(step: Step): void {
      it(step.title, async () => {
        await replay(
          step.name,
          { method: step.method, case: step.case },
          step.run,
          () =>
            prepare(
              typeof step.state === 'function' ? step.state() : step.state,
            ),
        );
      });
    }
  },
);
