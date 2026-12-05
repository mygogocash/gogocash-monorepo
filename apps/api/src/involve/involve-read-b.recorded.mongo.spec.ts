import { createHash } from 'node:crypto';
import path from 'node:path';

import { HttpException } from '@nestjs/common';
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
import { exactCommandLog } from '../offer/testing/exact-command-log';
import { INVOLVE_GENERAL_DESTINATION_SENTINEL } from './involve-general-destination';
import { MongoInvolveClickWriteAdapter } from './involve-click-write.mongo.adapter';
import { MongoInvolveReadAdapter } from './involve-read.mongo.adapter';
import { MongoInvolveStorageIndexAdapter } from './involve-storage-index.mongo.adapter';
import { InvolveService } from './involve.service';
import { Deeplink, DeeplinkSchema } from './schemas/deeplink.schema';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { MongoInvolveCatalogueSyncAdapter } from './involve-catalogue-sync.mongo.adapter';
import { MongoInvolveMintReservationAdapter } from './involve-mint-reservation.mongo.adapter';

/**
 * #6465 Part 5b. The two observe-only reads of a member's cached tracking
 * link answer no route of their own: `affiliate/involve.provider.ts` calls
 * `readCachedAffiliateForUser` (the mint poll) and
 * `readCachedDestinationForUser` (the Shop Now page). Each call is recorded
 * here: its answer, the answer as the JSON text a caller would send, every
 * log line on every channel, the rows it changed (none), and the driver
 * commands it sent, both summarised and whole with their key order.
 *
 * The files were recorded on the code before the move. The cached-destination
 * reads now reach the store through `InvolveReadPort`, and the cashback check
 * reads through the reader that port hands out. Every step must replay byte
 * for byte.
 *
 * A stored row may hold a field the schema does not declare, and may lack
 * `click_date`. The service reads a document, so the answer of step 01 shows
 * both: the undeclared field, and `click_date: []`, the schema's default.
 *
 * Each store failure runs on its own database, where one collection is a view
 * that fails when read: a real store refusal, not a stub. The database names
 * are fixed, so a message that names a namespace stays the same on replay.
 */
const DATABASE = 'involve_read_b_6465';
const OFFERS_DOWN = `${DATABASE}_offers_down`;
const DEEPLINKS_DOWN = `${DATABASE}_deeplinks_down`;
const OFFERS = 'offers';
const DEEPLINKS = 'deeplinks';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

/** A fixed id, so a recording never holds a generated one. */
const oid = (group: string, n: number): Types.ObjectId =>
  new Types.ObjectId(`0f${group}${n.toString(16).padStart(20, '0')}`);

const MEMBER = oid('a1', 1);
const OTHER_MEMBER = oid('a1', 2);
const OFFER = 7001;
const MERCHANT = 8001;
const TARGET = 'https://shop.example.test/p/1';
const OTHER_TARGET = 'https://shop.example.test/p/2';
const STAMP = new Date('2026-11-18T05:00:00.000Z');

const sha256 = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');
/** The stored hash of a destination: an empty one is the general sentinel. */
const hashOf = (destination: string): string =>
  sha256(destination ? destination : INVOLVE_GENERAL_DESTINATION_SENTINEL);

/** The card the member taps: an Involve programme nobody has flagged. */
const card = (fields: Row = {}): Row => ({
  _id: oid('b1', 1),
  source: 'involve',
  offer_id: OFFER,
  merchant_id: MERCHANT,
  offer_name: 'Recorded Shop',
  ...fields,
});

/** A row of the exact destination cache for the member, the card and a target. */
const exactRow = (n: number, target: string, fields: Row = {}): Row => ({
  _id: oid('d1', n),
  offer_id: OFFER,
  merchant_id: MERCHANT,
  user_id: MEMBER,
  deeplink: `https://invol.co/cached-b${n}`,
  click_date: [STAMP],
  source: 'involve',
  destination_url: target,
  destination_hash: hashOf(target),
  createdAt: STAMP,
  updatedAt: STAMP,
  __v: 0,
  ...fields,
});

/** A hashless legacy general row: Involve, no destination. */
const legacyRow = (n: number, fields: Row = {}): Row => {
  const stored: Row = {
    _id: oid('d2', n),
    offer_id: OFFER,
    merchant_id: MERCHANT,
    user_id: MEMBER,
    deeplink: `https://invol.co/legacy-b${n}`,
    click_date: [STAMP],
    source: 'involve',
    destination_url: '',
    createdAt: STAMP,
    updatedAt: STAMP,
    ...fields,
  };
  // `undefined` means the legacy row never stored the field.
  for (const key of Object.keys(stored)) {
    if (stored[key] === undefined) delete stored[key];
  }
  return stored;
};

/** The request of the poll and the page: a programme and a target, or none. */
const request = (target = '') => ({
  offer_id: OFFER,
  merchant_id: MERCHANT,
  deeplink: target,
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

/**
 * What a call answered, or the part of its error a caller reads. `json` is
 * the answer as the text `JSON.stringify` makes of it, so the order of its
 * keys is recorded too.
 */
async function outcome(run: () => Promise<unknown>): Promise<Row> {
  try {
    const value = await run();
    return {
      ok: true,
      value: value === undefined ? null : value,
      json: JSON.stringify(value ?? null),
    };
  } catch (error) {
    if (error instanceof HttpException) {
      return {
        ok: false,
        name: error.constructor.name,
        status: error.getStatus(),
        response: error.getResponse(),
      };
    }
    const driver = error as {
      name?: string;
      code?: number;
      codeName?: string;
      message?: string;
    };
    return {
      ok: false,
      name: driver.name,
      code: driver.code,
      codeName: driver.codeName,
      message: driver.message,
    };
  }
}

/** The page's answer: the link, and whether a tap recorder came with it. */
function servedLink(
  served: { deeplink: string; recordTap: () => void } | null,
): Row | null {
  return served
    ? { deeplink: served.deeplink, recordTap: typeof served.recordTap }
    : null;
}

describeLocalMongo(
  'InvolveService cached-destination reads, recorded service output (#6465 Part 5b)',
  () => {
    jest.setTimeout(120_000);
    let monitored: Connection;
    let plain: Connection;
    let offers: Model<Offer>;
    let deeplinks: Model<Deeplink>;
    let offersDown: Model<Offer>;
    let deeplinksForOffersDown: Model<Deeplink>;
    let offersForDeeplinksDown: Model<Offer>;
    let deeplinksDown: Model<Deeplink>;
    const savedHosts = process.env.INVOLVE_TRACKING_HOSTS;

    const conn = () => plain;
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/involve-read-b'),
      {
        effects: {
          logs: everyLog(),
          commands: mongoCommandLog(() => monitored, [OFFERS, DEEPLINKS]),
          exact: exactCommandLog(() => monitored, [OFFERS, DEEPLINKS]),
          offerRows: changedRowsIn(conn, OFFERS),
          deeplinkRows: changedRowsIn(conn, DEEPLINKS),
        },
      },
    );

    beforeAll(async () => {
      // A host added through the ops setting would make an untrusted link
      // trusted, so the steps run with the built-in list only.
      delete process.env.INVOLVE_TRACKING_HOSTS;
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
      offers = monitored.model(Offer.name, OfferSchema);
      deeplinks = monitored.model(Deeplink.name, DeeplinkSchema);
      // The real unique indexes refuse a seed the collections could not hold.
      await offers.createCollection();
      await deeplinks.createCollection();
      await offers.createIndexes();
      await deeplinks.createIndexes();

      const offersDb = monitored.useDb(OFFERS_DOWN, { useCache: true });
      await offersDb.dropDatabase();
      await createFailingView(offersDb, `${OFFERS}_base`, OFFERS);
      offersDown = offersDb.model(Offer.name, OfferSchema);
      deeplinksForOffersDown = offersDb.model(Deeplink.name, DeeplinkSchema);

      const deeplinksDb = monitored.useDb(DEEPLINKS_DOWN, { useCache: true });
      await deeplinksDb.dropDatabase();
      await createFailingView(deeplinksDb, `${DEEPLINKS}_base`, DEEPLINKS);
      offersForDeeplinksDown = deeplinksDb.model(Offer.name, OfferSchema);
      deeplinksDown = deeplinksDb.model(Deeplink.name, DeeplinkSchema);

      expect(offers.db.name).toBe(DATABASE);
      expect(offers.collection.name).toBe(OFFERS);
      expect(deeplinks.collection.name).toBe(DEEPLINKS);
      expect(offersDown.db.name).toBe(OFFERS_DOWN);
      expect(deeplinksDown.db.name).toBe(DEEPLINKS_DOWN);
    });

    afterAll(async () => {
      if (savedHosts === undefined) delete process.env.INVOLVE_TRACKING_HOSTS;
      else process.env.INVOLVE_TRACKING_HOSTS = savedHosts;
      await plain?.dropDatabase().catch(() => undefined);
      for (const name of [OFFERS_DOWN, DEEPLINKS_DOWN]) {
        await monitored
          ?.useDb(name, { useCache: true })
          .dropDatabase()
          .catch(() => undefined);
      }
      await monitored?.close();
      await plain?.close();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    /** Clears both collections, then stores the rows a step starts from. */
    async function prepare(
      offerRows: Row[],
      deeplinkRows: Row[] = [],
    ): Promise<void> {
      await plain.db!.collection(OFFERS).deleteMany({});
      await plain.db!.collection(DEEPLINKS).deleteMany({});
      if (offerRows.length > 0) {
        await plain.db!.collection(OFFERS).insertMany(offerRows);
      }
      if (deeplinkRows.length > 0) {
        await plain.db!.collection(DEEPLINKS).insertMany(deeplinkRows);
      }
    }

    /**
     * The service on the offer and link models of one database. The read
     * adapter's arguments are the one line the move changes.
     */
    function service(
      offerModel: Model<Offer> = offers,
      deeplinkModel: Model<Deeplink> = deeplinks,
    ): InvolveService {
      return new InvolveService(
        { get: jest.fn(), set: jest.fn() } as never,
        offerModel,
        deeplinkModel,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        new MongoInvolveStorageIndexAdapter(offerModel, deeplinkModel),
        new MongoInvolveReadAdapter(
          offerModel,
          {} as never,
          {} as never,
          {} as never,
          deeplinkModel,
        ),
        new MongoUserReadAdapter({} as never),
        new MongoInvolveClickWriteAdapter(
          offerModel,
          deeplinkModel,
          {} as never,
        ),
        new MongoAffiliateCatalogueAdapter(offerModel as never, {} as never),
        new MongoInvolveMintReservationAdapter(deeplinkModel),
        new MongoInvolveCatalogueSyncAdapter(offerModel as never, {} as never),
      );
    }

    const affiliate =
      (target = '', member = MEMBER.toHexString(), on = service()) =>
      () =>
        outcome(() => on.readCachedAffiliateForUser(request(target), member));

    const destination =
      (target = '', member = MEMBER.toHexString(), on = service()) =>
      () =>
        outcome(async () =>
          servedLink(
            await on.readCachedDestinationForUser(request(target), member),
          ),
        );

    it('01-affiliate-exact-row-found', async () => {
      // The stored row lacks click_date and holds a field the schema does
      // not declare; the answer is the document as a caller serialises it.
      await replay(
        '01-affiliate-exact-row-found',
        'readCachedAffiliateForUser:target',
        affiliate(TARGET),
        () =>
          prepare(
            [card()],
            [
              exactRow(1, TARGET, {
                click_date: undefined,
                legacy_note: 'kept from an older writer',
              }),
            ].map(withoutUndefined),
          ),
      );
    });

    it('02-affiliate-general-exact-row-found', async () => {
      await replay(
        '02-affiliate-general-exact-row-found',
        'readCachedAffiliateForUser:general',
        affiliate(''),
        () => prepare([card()], [exactRow(2, '')]),
      );
    });

    it('03-affiliate-no-row-for-the-identity', async () => {
      // Each stored row differs from the identity in one field alone.
      await replay(
        '03-affiliate-no-row-for-the-identity',
        'readCachedAffiliateForUser:lookalikes',
        affiliate(TARGET),
        () =>
          prepare(
            [card()],
            [
              exactRow(31, TARGET, { user_id: OTHER_MEMBER }),
              exactRow(32, TARGET, { offer_id: OFFER + 1 }),
              exactRow(33, TARGET, { merchant_id: MERCHANT + 1 }),
              exactRow(34, OTHER_TARGET, { destination_url: TARGET }),
              exactRow(35, TARGET, { source: 'involve_xtra_click' }),
            ],
          ),
      );
    });

    it('04-affiliate-identity-collision', async () => {
      // The hash is the identity's, the stored destination is another.
      await replay(
        '04-affiliate-identity-collision',
        'readCachedAffiliateForUser:collision',
        affiliate(TARGET),
        () =>
          prepare(
            [card()],
            [exactRow(4, TARGET, { destination_url: OTHER_TARGET })],
          ),
      );
    });

    it('05-affiliate-untrusted-stored-link', async () => {
      await replay(
        '05-affiliate-untrusted-stored-link',
        'readCachedAffiliateForUser:untrusted',
        affiliate(TARGET),
        () =>
          prepare(
            [card()],
            [exactRow(5, TARGET, { deeplink: 'https://evil.example/track' })],
          ),
      );
    });

    it('06-affiliate-invalid-stored-link', async () => {
      await replay(
        '06-affiliate-invalid-stored-link',
        'readCachedAffiliateForUser:invalid-link',
        affiliate(TARGET),
        () =>
          prepare([card()], [exactRow(6, TARGET, { deeplink: 'not a link' })]),
      );
    });

    it('07-affiliate-card-forbids-cashback', async () => {
      // Refused before the cache is read: no deeplinks command is sent.
      await replay(
        '07-affiliate-card-forbids-cashback',
        'readCachedAffiliateForUser:card-flagged',
        affiliate(TARGET),
        () =>
          prepare([card({ cashback_allowed: false })], [exactRow(7, TARGET)]),
      );
    });

    it('08-affiliate-wrapped-programme-forbids-number', async () => {
      await replay(
        '08-affiliate-wrapped-programme-forbids-number',
        'readCachedAffiliateForUser:wrapped-number',
        affiliate(TARGET),
        () =>
          prepare(
            [
              card({ provider_offer_id: 7100 }),
              {
                _id: oid('b1', 2),
                source: 'involve',
                offer_id: 7100,
                cashback_allowed: false,
              },
            ],
            [exactRow(8, TARGET)],
          ),
      );
    });

    it('09-affiliate-wrapped-programme-forbids-text', async () => {
      await replay(
        '09-affiliate-wrapped-programme-forbids-text',
        'readCachedAffiliateForUser:wrapped-text',
        affiliate(TARGET),
        () =>
          prepare(
            [
              card({ provider_offer_id: '7200' }),
              {
                _id: oid('b1', 3),
                source: 'involve',
                offer_id: 7200,
                cashback_allowed: false,
              },
            ],
            [exactRow(9, TARGET)],
          ),
      );
    });

    it('10-affiliate-invalid-member-id', async () => {
      await replay(
        '10-affiliate-invalid-member-id',
        'readCachedAffiliateForUser:bad-member',
        affiliate(TARGET, 'not-a-member-id'),
        () => prepare([card()], [exactRow(10, TARGET)]),
      );
    });

    it('11-affiliate-offers-store-down', async () => {
      await replay(
        '11-affiliate-offers-store-down',
        'readCachedAffiliateForUser:offers-down',
        affiliate(
          TARGET,
          MEMBER.toHexString(),
          service(offersDown, deeplinksForOffersDown),
        ),
        () => prepare([]),
      );
    });

    it('12-affiliate-deeplinks-store-down', async () => {
      await replay(
        '12-affiliate-deeplinks-store-down',
        'readCachedAffiliateForUser:deeplinks-down',
        affiliate(
          TARGET,
          MEMBER.toHexString(),
          service(offersForDeeplinksDown, deeplinksDown),
        ),
        () => prepare([]),
      );
    });

    it('13-destination-exact-row-found', async () => {
      await replay(
        '13-destination-exact-row-found',
        'readCachedDestinationForUser:target',
        destination(TARGET),
        () => prepare([card()], [exactRow(13, TARGET), legacyRow(13)]),
      );
    });

    it('14-destination-legacy-general-row-reused', async () => {
      await replay(
        '14-destination-legacy-general-row-reused',
        'readCachedDestinationForUser:legacy',
        destination(''),
        () => prepare([card()], [legacyRow(14)]),
      );
    });

    it('15-destination-legacy-row-without-source-or-url-reused', async () => {
      await replay(
        '15-destination-legacy-row-without-source-or-url-reused',
        'readCachedDestinationForUser:legacy-bare',
        destination(''),
        () =>
          prepare(
            [card()],
            [
              legacyRow(15, {
                source: undefined,
                destination_url: undefined,
                click_date: undefined,
              }),
            ],
          ),
      );
    });

    it('16-destination-legacy-untrusted-link-ignored', async () => {
      // Ignored with a warning: the page mints fresh instead of failing.
      await replay(
        '16-destination-legacy-untrusted-link-ignored',
        'readCachedDestinationForUser:legacy-untrusted',
        destination(''),
        () =>
          prepare(
            [card()],
            [legacyRow(16, { deeplink: 'https://evil.example/legacy' })],
          ),
      );
    });

    it('17-destination-legacy-lookalikes-not-reused', async () => {
      // Each stored row differs from a reusable legacy row in one clause.
      await replay(
        '17-destination-legacy-lookalikes-not-reused',
        'readCachedDestinationForUser:legacy-lookalikes',
        destination(''),
        () =>
          prepare(
            [card()],
            [
              legacyRow(171, { user_id: OTHER_MEMBER }),
              legacyRow(172, { offer_id: OFFER + 1 }),
              legacyRow(173, { merchant_id: MERCHANT + 1 }),
              legacyRow(174, { destination_hash: hashOf(OTHER_TARGET) }),
              legacyRow(175, { source: 'involve_xtra_click' }),
              legacyRow(176, { source: null }),
              legacyRow(177, { destination_url: TARGET }),
              legacyRow(178, { destination_url: null }),
            ],
          ),
      );
    });

    it('18-destination-targeted-reads-no-legacy-row', async () => {
      // A page link never falls back to the general legacy row.
      await replay(
        '18-destination-targeted-reads-no-legacy-row',
        'readCachedDestinationForUser:targeted-miss',
        destination(TARGET),
        () => prepare([card()], [legacyRow(18)]),
      );
    });

    it('19-destination-identity-collision', async () => {
      await replay(
        '19-destination-identity-collision',
        'readCachedDestinationForUser:collision',
        destination(TARGET),
        () =>
          prepare(
            [card()],
            [exactRow(19, TARGET, { destination_url: OTHER_TARGET })],
          ),
      );
    });

    it('20-destination-card-forbids-cashback', async () => {
      await replay(
        '20-destination-card-forbids-cashback',
        'readCachedDestinationForUser:card-flagged',
        destination(''),
        () => prepare([card({ cashback_allowed: false })], [legacyRow(20)]),
      );
    });

    it('21-destination-wrapped-programme-forbids-number', async () => {
      await replay(
        '21-destination-wrapped-programme-forbids-number',
        'readCachedDestinationForUser:wrapped-number',
        destination(''),
        () =>
          prepare(
            [
              card({ provider_offer_id: 7100 }),
              {
                _id: oid('b1', 2),
                source: 'involve',
                offer_id: 7100,
                cashback_allowed: false,
              },
            ],
            [legacyRow(21)],
          ),
      );
    });

    it('22-destination-wrapped-programme-forbids-text', async () => {
      await replay(
        '22-destination-wrapped-programme-forbids-text',
        'readCachedDestinationForUser:wrapped-text',
        destination(''),
        () =>
          prepare(
            [
              card({ provider_offer_id: '7200' }),
              {
                _id: oid('b1', 3),
                source: 'involve',
                offer_id: 7200,
                cashback_allowed: false,
              },
            ],
            [legacyRow(22)],
          ),
      );
    });

    it('23-destination-legacy-invalid-stored-link', async () => {
      // Unlike an untrusted one, a stored link that is not a URL at all
      // still fails the call.
      await replay(
        '23-destination-legacy-invalid-stored-link',
        'readCachedDestinationForUser:legacy-invalid-link',
        destination(''),
        () => prepare([card()], [legacyRow(23, { deeplink: 'not a link' })]),
      );
    });

    it('24-destination-invalid-member-id', async () => {
      await replay(
        '24-destination-invalid-member-id',
        'readCachedDestinationForUser:bad-member',
        destination('', 'not-a-member-id'),
        () => prepare([card()], [legacyRow(24)]),
      );
    });

    it('25-destination-deeplinks-store-down', async () => {
      await replay(
        '25-destination-deeplinks-store-down',
        'readCachedDestinationForUser:deeplinks-down',
        destination(
          '',
          MEMBER.toHexString(),
          service(offersForDeeplinksDown, deeplinksDown),
        ),
        () => prepare([]),
      );
    });
  },
);

/** A seed without the fields set to `undefined`: the row never stored them. */
function withoutUndefined(stored: Row): Row {
  return Object.fromEntries(
    Object.entries(stored).filter(([, value]) => value !== undefined),
  );
}
