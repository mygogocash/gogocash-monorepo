import path from 'node:path';

import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  loggerWarningLog,
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';

import { Offer, OfferSchema } from './schemas/offer.schema';
import {
  TopBrandConfig,
  TopBrandConfigSchema,
} from './schemas/top-brand-config.schema';
import {
  mirrorTopBrandExtraStoreFlags,
  syncOfferTopBrandMembership,
} from './top-brand-membership';

/**
 * #6463 Part 6. The helpers in `top-brand-membership.ts` answer no route and
 * `OfferService` never calls them (`AdminService` does), so this records what
 * `syncOfferTopBrandMembership` and `mirrorTopBrandExtraStoreFlags` return,
 * throw, warn and write on today's code. Moving them behind
 * `TopBrandMembershipPort` must leave every file under
 * `recorded/offer-top-brand-membership/` unchanged.
 *
 * Each step resets both collections and seeds its own rows, with fixed ids and
 * a seeded `updatedAt` older than the step's clock, so a recording shows
 * exactly what the step wrote. The clock moves one day per step (a write
 * stamps `updatedAt` from it). A random database name never appears: an
 * inserted row's id is omitted and commands drop `$db`.
 *
 * The two `find` commands with filter `{}` and no limit that end every
 * recording's commands are the harness reading both collections back to build
 * the row changes (`changedRowsIn`), as in the other recorded service specs.
 * They are not calls of the code under test; the call's own `find` has
 * `limit: 1`.
 *
 * The cap in these files is `MAX_TOP_BRANDS`, 30 (`top-brand.contract.ts`).
 * It is not 10: `MIN_TOP_BRANDS` (10, `offer.service.ts`) is the home page's
 * display floor.
 */
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const CONFIGS = 'topbrandconfigs';
const OFFERS = 'offers';

const A = '665f0c0ffee0000000000a01';
const B = '665f0c0ffee0000000000a02';
const C = '665f0c0ffee0000000000a03';
const D = '665f0c0ffee0000000000a04';
const E = '665f0c0ffee0000000000a05';

type Entry = { offerId: string; brandId?: string; cashback?: string };
type ConfigSeed = {
  id: string;
  market?: string;
  brands?: Entry[] | null;
  brandsDesktop?: Entry[] | null;
  brandsMobile?: Entry[] | null;
};
type OfferSeed = {
  id: string;
  name: string;
  /** Absent means the stored row has no `extra_store` field at all. */
  extraStore?: boolean;
};
type Seed = { configs?: ConfigSeed[]; offers?: OfferSeed[] };

function entry(offerId: string): Entry {
  return { offerId, cashback: '' };
}

/** `n` distinct 24-hex ids that are not A to E. */
function filler(n: number): Entry[] {
  return Array.from({ length: n }, (_, i) =>
    entry(`665f0c0ffee00000000b${i.toString(16).padStart(4, '0')}`),
  );
}

/**
 * `mongoCommandLog`, but each command is round-tripped through BSON first, so
 * the summary reads what goes on the wire. A `$set` of a subdocument array
 * reaches the driver as Mongoose subdocuments, which hold a reference to
 * their parent: the shared summary walks that cycle and overflows the stack,
 * and a command listener that throws fails the write itself, so the first
 * recording of an upsert read `RangeError`. The shared harness is left alone.
 */
function wireCommandLog(
  connection: () => Connection,
  collections: readonly string[],
): EffectSource {
  const { BSON } = mongoose.mongo;
  const seen: unknown[] = [];
  const names = new Set(collections);
  type Started = { commandName: string; command: Record<string, unknown> };
  let listener: ((event: Started) => void) | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        const wire = BSON.deserialize(BSON.serialize(event.command));
        for (const row of summarizeMongoCommand(event.commandName, wire)) {
          const collection = (row as { collection?: unknown }).collection;
          if (typeof collection === 'string' && names.has(collection)) {
            seen.push(row);
          }
        }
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

async function outcome(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
    return { resolved: true };
  } catch (error) {
    const failure = error as Error & { getStatus?: () => number };
    return {
      threw: {
        name: failure.constructor.name,
        message: failure.message,
        status:
          typeof failure.getStatus === 'function' ? failure.getStatus() : null,
      },
    };
  }
}

describeLocalMongo(
  'top-brand membership, recorded service output (#6463 Part 6)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let configs: Model<TopBrandConfig>;
    let offers: Model<Offer>;

    const conn = () => connection;
    const omitInsertedId = (collection: string): EffectSource =>
      changedRowsIn(conn, collection, { omitInsertedId: true });
    const replay = recordedServiceCalls(
      path.join(
        __dirname,
        '../test-support/recorded/offer-top-brand-membership',
      ),
      {
        effects: {
          warnings: loggerWarningLog(),
          configRows: omitInsertedId(CONFIGS),
          offerRows: omitInsertedId(OFFERS),
          commands: wireCommandLog(conn, [CONFIGS, OFFERS]),
        },
      },
    );

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_AT,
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
      const database = `recorded_top_brand_membership_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      configs = connection.model(TopBrandConfig.name, TopBrandConfigSchema);
      offers = connection.model(Offer.name, OfferSchema);
      await configs.createCollection();
      await offers.createCollection();
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    /**
     * Both collections emptied, then this step's rows written outside the
     * service. The clock is set to the step's own day, so a recording does not
     * depend on which steps ran before it or on their order.
     */
    async function reset(seed: Seed, day: number): Promise<void> {
      await configs.collection.deleteMany({});
      await offers.collection.deleteMany({});
      for (const config of seed.configs ?? []) {
        await configs.collection.insertOne({
          _id: new Types.ObjectId(config.id),
          ...(config.market !== undefined ? { market: config.market } : {}),
          ...(config.brands !== undefined ? { brands: config.brands } : {}),
          ...(config.brandsDesktop !== undefined
            ? { brandsDesktop: config.brandsDesktop }
            : {}),
          ...(config.brandsMobile !== undefined
            ? { brandsMobile: config.brandsMobile }
            : {}),
          createdAt: SEEDED_AT,
          updatedAt: SEEDED_AT,
          __v: 0,
        });
      }
      for (const offer of seed.offers ?? []) {
        await offers.collection.insertOne({
          _id: new Types.ObjectId(offer.id),
          offer_id: 1,
          merchant_id: 1,
          offer_name: offer.name,
          ...(offer.extraStore !== undefined
            ? { extra_store: offer.extraStore }
            : {}),
          createdAt: SEEDED_AT,
          updatedAt: SEEDED_AT,
          __v: 0,
        });
      }
      jest.setSystemTime(new Date(RECORDED_AT.getTime() + day * DAY_MS));
    }

    /** One recorded step: `name` starts with its two-digit number, which is its day. */
    const record = (
      name: string,
      call: unknown,
      seed: Seed,
      run: () => Promise<unknown>,
    ) => replay(name, call, run, () => reset(seed, Number(name.slice(0, 2))));

    const CONFIG_ID = '665f0c0ffee0000000000c01';
    const SECOND_CONFIG_ID = '665f0c0ffee0000000000c02';

    const sync = (offerId: string, enabled: boolean, seed: Seed) => ({
      function: 'syncOfferTopBrandMembership',
      offerId,
      enabled,
      seed,
    });
    const mirror = (memberOfferIds: string[], seed: Seed) => ({
      function: 'mirrorTopBrandExtraStoreFlags',
      memberOfferIds,
      seed,
    });

    it('00 reads the two collections it records', () => {
      expect(configs.collection.name).toBe(CONFIGS);
      expect(offers.collection.name).toBe(OFFERS);
    });

    it('01 enabling with no stored config creates the document with both device lists', () => {
      const seed: Seed = {};
      return record(
        '01-enable-no-config-creates-the-document',
        sync(A, true, seed),
        seed,
        () => outcome(() => syncOfferTopBrandMembership(configs, A, true)),
      );
    });

    it('02 enabling a second offer appends it to the legacy list and both device lists', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [entry(A)],
            brandsDesktop: [entry(A)],
            brandsMobile: [entry(A)],
          },
        ],
      };
      return record(
        '02-enable-appends-to-both-lists',
        sync(B, true, seed),
        seed,
        () => outcome(() => syncOfferTopBrandMembership(configs, B, true)),
      );
    });

    it('03 enabling an offer already in both device lists sends no write', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [entry(A), entry(B)],
            brandsDesktop: [entry(A), entry(B)],
            brandsMobile: [entry(B), entry(A)],
          },
        ],
      };
      return record(
        '03-enable-already-member-writes-nothing',
        sync(B, true, seed),
        seed,
        () => outcome(() => syncOfferTopBrandMembership(configs, B, true)),
      );
    });

    it('04 enabling an offer only the desktop list holds adds it to mobile and rewrites the legacy list from desktop', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [entry(A)],
            brandsDesktop: [entry(A), entry(B)],
            brandsMobile: [entry(A)],
          },
        ],
      };
      return record(
        '04-enable-only-desktop-member-adds-to-mobile',
        sync(B, true, seed),
        seed,
        () => outcome(() => syncOfferTopBrandMembership(configs, B, true)),
      );
    });

    it('05 a legacy document with only brands feeds both device lists', () => {
      const seed: Seed = {
        configs: [{ id: CONFIG_ID, market: 'TH', brands: [entry(A)] }],
      };
      return record(
        '05-enable-legacy-brands-only-document',
        sync(B, true, seed),
        seed,
        () => outcome(() => syncOfferTopBrandMembership(configs, B, true)),
      );
    });

    it('06 a missing mobile list falls back to brands while desktop keeps its own order', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [entry(A)],
            brandsDesktop: [entry(A), entry(C)],
          },
        ],
      };
      return record(
        '06-enable-mobile-list-absent-falls-back-to-brands',
        sync(B, true, seed),
        seed,
        () => outcome(() => syncOfferTopBrandMembership(configs, B, true)),
      );
    });

    it('07 a null device list also falls back to brands', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [entry(A)],
            brandsDesktop: null,
            brandsMobile: null,
          },
        ],
      };
      return record(
        '07-enable-null-device-lists-fall-back-to-brands',
        sync(B, true, seed),
        seed,
        () => outcome(() => syncOfferTopBrandMembership(configs, B, true)),
      );
    });

    it('08 refuses to enable when the desktop list holds 30 and writes nothing', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: filler(30),
            brandsDesktop: filler(30),
            brandsMobile: filler(2),
          },
        ],
      };
      return record(
        '08-enable-refused-desktop-full',
        sync(A, true, seed),
        seed,
        () => outcome(() => syncOfferTopBrandMembership(configs, A, true)),
      );
    });

    it('09 refuses to enable when the mobile list holds 30 and desktop has room', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: filler(2),
            brandsDesktop: filler(2),
            brandsMobile: filler(30),
          },
        ],
      };
      return record(
        '09-enable-refused-mobile-full',
        sync(A, true, seed),
        seed,
        () => outcome(() => syncOfferTopBrandMembership(configs, A, true)),
      );
    });

    it('10 accepts the 30th offer when both lists hold 29', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: filler(29),
            brandsDesktop: filler(29),
            brandsMobile: filler(29),
          },
        ],
      };
      return record(
        '10-enable-the-thirtieth-is-accepted',
        sync(A, true, seed),
        seed,
        () => outcome(() => syncOfferTopBrandMembership(configs, A, true)),
      );
    });

    it('11 a full desktop list that already holds the offer still lets mobile take it', () => {
      const desktop = [...filler(29), entry(A)];
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: desktop,
            brandsDesktop: desktop,
            brandsMobile: filler(3),
          },
        ],
      };
      return record(
        '11-enable-desktop-full-but-already-member',
        sync(A, true, seed),
        seed,
        () => outcome(() => syncOfferTopBrandMembership(configs, A, true)),
      );
    });

    it('12 a list stored over the cap reads as the cap, so enabling is refused', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: filler(33),
            brandsDesktop: filler(33),
            brandsMobile: filler(33),
          },
        ],
      };
      return record(
        '12-enable-refused-list-stored-over-the-cap',
        sync(A, true, seed),
        seed,
        () => outcome(() => syncOfferTopBrandMembership(configs, A, true)),
      );
    });

    it('13 a blank id does nothing and sends no command', () => {
      const seed: Seed = {
        configs: [{ id: CONFIG_ID, market: 'TH', brandsDesktop: [entry(A)] }],
      };
      return record(
        '13-enable-blank-id-sends-nothing',
        sync('   ', true, seed),
        seed,
        () => outcome(() => syncOfferTopBrandMembership(configs, '   ', true)),
      );
    });

    it('14 the id is trimmed before it is stored', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [entry(A)],
            brandsDesktop: [entry(A)],
            brandsMobile: [entry(A)],
          },
        ],
      };
      return record(
        '14-enable-trims-the-id',
        sync(` ${B} `, true, seed),
        seed,
        () =>
          outcome(() => syncOfferTopBrandMembership(configs, ` ${B} `, true)),
      );
    });

    it('15 enabling rewrites stored entries as plain id and empty cashback, dropping duplicates, blanks and brandId', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [
              { offerId: A, brandId: 'brand-a', cashback: '9%' },
              entry(A),
              { offerId: '  ', cashback: '' },
            ],
            brandsDesktop: [
              { offerId: A, brandId: 'brand-a', cashback: '9%' },
              entry(A),
              { offerId: ` ${C} `, cashback: '3%' },
            ],
            brandsMobile: [{ offerId: C, brandId: 'brand-c', cashback: '' }],
          },
        ],
      };
      return record(
        '15-enable-normalises-the-stored-entries',
        sync(B, true, seed),
        seed,
        () => outcome(() => syncOfferTopBrandMembership(configs, B, true)),
      );
    });

    it('16 with two config documents the read and the write both use the first', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [entry(A)],
            brandsDesktop: [entry(A)],
            brandsMobile: [entry(A)],
          },
          {
            id: SECOND_CONFIG_ID,
            market: 'VN',
            brands: [entry(C)],
            brandsDesktop: [entry(C)],
            brandsMobile: [entry(C)],
          },
        ],
      };
      return record(
        '16-enable-two-documents-uses-the-first',
        sync(B, true, seed),
        seed,
        () => outcome(() => syncOfferTopBrandMembership(configs, B, true)),
      );
    });

    it('17 a failed read throws the store error and writes nothing', () => {
      const seed: Seed = {
        configs: [{ id: CONFIG_ID, market: 'TH', brandsDesktop: [entry(A)] }],
      };
      const failingRead = {
        findOne: () => ({
          lean: () => ({
            exec: () => Promise.reject(new Error('mongo down')),
          }),
        }),
        updateOne: (...args: unknown[]) =>
          (configs.updateOne as (...a: unknown[]) => unknown)(...args),
      };
      return record('17-enable-read-fails', sync(B, true, seed), seed, () =>
        outcome(() =>
          syncOfferTopBrandMembership(failingRead as never, B, true),
        ),
      );
    });

    it('18 a failed write throws the store error after a successful read', () => {
      const seed: Seed = {
        configs: [{ id: CONFIG_ID, market: 'TH', brandsDesktop: [entry(A)] }],
      };
      const failingWrite = {
        findOne: () => configs.findOne(),
        updateOne: () => Promise.reject(new Error('mongo down')),
      };
      return record('18-enable-write-fails', sync(B, true, seed), seed, () =>
        outcome(() => syncOfferTopBrandMembership(failingWrite, B, true)),
      );
    });

    it('19 disabling pulls the offer from the legacy list and both device lists and keeps the others', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [entry(A), entry(B), entry(C)],
            brandsDesktop: [entry(C), entry(B), entry(A)],
            brandsMobile: [entry(B)],
          },
        ],
      };
      return record(
        '19-disable-pulls-from-all-three-lists',
        sync(B, false, seed),
        seed,
        () => outcome(() => syncOfferTopBrandMembership(configs, B, false)),
      );
    });

    it('20 disabling an offer no list holds still stamps the document and removes nothing', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [entry(A)],
            brandsDesktop: [entry(A)],
            brandsMobile: [entry(A)],
          },
        ],
      };
      return record('20-disable-not-a-member', sync(D, false, seed), seed, () =>
        outcome(() => syncOfferTopBrandMembership(configs, D, false)),
      );
    });

    it('21 disabling when no config exists writes nothing and creates nothing', () => {
      const seed: Seed = {};
      return record('21-disable-no-config', sync(A, false, seed), seed, () =>
        outcome(() => syncOfferTopBrandMembership(configs, A, false)),
      );
    });

    it('22 disabling pulls only the first of two config documents', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [entry(A)],
            brandsDesktop: [entry(A)],
            brandsMobile: [entry(A)],
          },
          {
            id: SECOND_CONFIG_ID,
            market: 'VN',
            brands: [entry(A)],
            brandsDesktop: [entry(A)],
            brandsMobile: [entry(A)],
          },
        ],
      };
      return record(
        '22-disable-two-documents-pulls-the-first',
        sync(A, false, seed),
        seed,
        () => outcome(() => syncOfferTopBrandMembership(configs, A, false)),
      );
    });

    it('23 disabling a blank id sends no command', () => {
      const seed: Seed = {
        configs: [{ id: CONFIG_ID, market: 'TH', brandsDesktop: [entry(A)] }],
      };
      return record(
        '23-disable-blank-id-sends-nothing',
        sync('', false, seed),
        seed,
        () => outcome(() => syncOfferTopBrandMembership(configs, '', false)),
      );
    });

    it('24 a failed pull throws the store error', () => {
      const seed: Seed = {
        configs: [{ id: CONFIG_ID, market: 'TH', brandsDesktop: [entry(A)] }],
      };
      const failingPull = {
        findOne: () => configs.findOne(),
        updateOne: () => Promise.reject(new Error('mongo down')),
      };
      return record('24-disable-write-fails', sync(A, false, seed), seed, () =>
        outcome(() => syncOfferTopBrandMembership(failingPull, A, false)),
      );
    });

    it('25 mirroring sets the members on, the others off, and leaves a never-flagged offer alone', () => {
      const seed: Seed = {
        offers: [
          { id: A, name: 'Offer A', extraStore: false },
          { id: B, name: 'Offer B', extraStore: true },
          { id: C, name: 'Offer C', extraStore: true },
          { id: D, name: 'Offer D' },
        ],
      };
      return record(
        '25-mirror-members-on-others-off',
        mirror([A, C], seed),
        seed,
        () => outcome(() => mirrorTopBrandExtraStoreFlags(offers, [A, C])),
      );
    });

    it('26 mirroring with no members clears every flag in one command', () => {
      const seed: Seed = {
        offers: [
          { id: A, name: 'Offer A', extraStore: true },
          { id: B, name: 'Offer B', extraStore: true },
          { id: C, name: 'Offer C', extraStore: false },
          { id: D, name: 'Offer D' },
        ],
      };
      return record(
        '26-mirror-no-members-clears-every-flag',
        mirror([], seed),
        seed,
        () => outcome(() => mirrorTopBrandExtraStoreFlags(offers, [])),
      );
    });

    it('27 mirroring ids that are not valid offer ids counts them as no members', () => {
      const seed: Seed = {
        offers: [
          { id: A, name: 'Offer A', extraStore: true },
          { id: B, name: 'Offer B', extraStore: false },
        ],
      };
      return record(
        '27-mirror-only-invalid-ids-clears-every-flag',
        mirror(['not-an-id', ''], seed),
        seed,
        () =>
          outcome(() =>
            mirrorTopBrandExtraStoreFlags(offers, ['not-an-id', '']),
          ),
      );
    });

    it('28 mirroring drops an invalid id beside a valid one', () => {
      const seed: Seed = {
        offers: [
          { id: A, name: 'Offer A', extraStore: false },
          { id: B, name: 'Offer B', extraStore: true },
        ],
      };
      return record(
        '28-mirror-drops-an-invalid-id',
        mirror(['not-an-id', A], seed),
        seed,
        () =>
          outcome(() =>
            mirrorTopBrandExtraStoreFlags(offers, ['not-an-id', A]),
          ),
      );
    });

    it('29 mirroring trims the ids and counts a repeated id once', () => {
      const seed: Seed = {
        offers: [
          { id: A, name: 'Offer A', extraStore: false },
          { id: B, name: 'Offer B', extraStore: false },
          { id: C, name: 'Offer C', extraStore: true },
        ],
      };
      return record(
        '29-mirror-trims-and-dedupes-the-ids',
        mirror([` ${A} `, A, B], seed),
        seed,
        () =>
          outcome(() =>
            mirrorTopBrandExtraStoreFlags(offers, [` ${A} `, A, B]),
          ),
      );
    });

    it('30 mirroring a member that is no offer creates no row', () => {
      const seed: Seed = {
        offers: [{ id: A, name: 'Offer A', extraStore: true }],
      };
      return record(
        '30-mirror-unknown-member-creates-nothing',
        mirror([E], seed),
        seed,
        () => outcome(() => mirrorTopBrandExtraStoreFlags(offers, [E])),
      );
    });

    it('31 a failed first write throws the store error and changes no row', () => {
      const seed: Seed = {
        offers: [
          { id: A, name: 'Offer A', extraStore: false },
          { id: B, name: 'Offer B', extraStore: true },
        ],
      };
      const failingFirst = {
        updateMany: () => ({
          exec: () => Promise.reject(new Error('mongo down')),
        }),
      };
      return record(
        '31-mirror-first-write-fails',
        mirror([A], seed),
        seed,
        () => outcome(() => mirrorTopBrandExtraStoreFlags(failingFirst, [A])),
      );
    });

    it('32 a failed second write throws the store error and leaves the first applied', () => {
      const seed: Seed = {
        offers: [
          { id: A, name: 'Offer A', extraStore: false },
          { id: B, name: 'Offer B', extraStore: true },
        ],
      };
      let calls = 0;
      const failingSecond = {
        updateMany: (
          filter: Record<string, unknown>,
          update: Record<string, unknown>,
        ) => {
          calls += 1;
          if (calls === 2) {
            return { exec: () => Promise.reject(new Error('mongo down')) };
          }
          return offers.updateMany(filter, update);
        },
      };
      return record(
        '32-mirror-second-write-fails',
        mirror([A], seed),
        seed,
        () => outcome(() => mirrorTopBrandExtraStoreFlags(failingSecond, [A])),
      );
    });
  },
);
