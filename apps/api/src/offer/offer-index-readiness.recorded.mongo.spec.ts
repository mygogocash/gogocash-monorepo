import path from 'node:path';

import { Logger } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  loggerWarningLog,
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';

import { LandingRailMarketIndexReporter } from './landing-rail-market-index.reporter';
import { MongoOfferStorageAdapter } from './offer-storage.mongo.adapter';
import type { OfferStoragePort } from './offer-storage.port';
import { OfferService } from './offer.service';
import { type Banner } from './schemas/banner.schema';
import {
  LandingRailConfig,
  LandingRailConfigSchema,
} from './schemas/landing-rail-config.schema';
import { Offer, OfferSchema } from './schemas/offer.schema';
import {
  SPECIFIC_PAGE_BANNER_COLLECTION,
  SPECIFIC_PAGE_BANNER_MODEL,
  SpecificPageBannerSchema,
} from './schemas/specific-page-banner.schema';
import { SpecificPageBannerMarketIndexReporter } from './specific-page-banner-market-index.reporter';

/**
 * #6463 Part 7. The two startup reporters and OfferService.migrateLegacyOfferIndex
 * answer no route. These files were recorded on the code before the move.
 * The calls now go through OfferStoragePort and must replay byte for byte.
 * The database name is fixed so a warning that names the namespace stays the
 * same on replay.
 *
 * The shared command summary drops `dropIndexes` (it returns nothing). This
 * file adds that one op locally and leaves the shared harness alone. The find
 * commands that end each recording are the row snapshots reading the three
 * collections back, not calls of the code under test.
 */
const DATABASE = 'offer_index_readiness_6463';
const RAILS = 'landingrailconfigs';
const BANNERS = 'specific_page_banners';
const OFFERS = 'offers';
const RAILS_FAILING = 'landingrailconfigs_failing';
const BANNERS_FAILING = 'specific_page_banners_failing';
const OFFERS_FAILING = 'offers_failing';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type IndexSeed = {
  key: Record<string, 1>;
  name: string;
  unique?: boolean;
  sparse?: boolean;
};

type RailRow = {
  id: string;
  railId: string;
  /** Omit the property to store no `market` field. `null` is stored null. */
  market?: string | null;
};

function railRow(row: RailRow): Record<string, unknown> {
  const doc: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    railId: row.railId,
    title: row.railId,
  };
  if ('market' in row) doc.market = row.market;
  return doc;
}

function loggerLines(level: 'log'): EffectSource {
  let spy: jest.SpyInstance | undefined;
  return {
    begin() {
      spy?.mockRestore();
      spy = jest
        .spyOn(Logger.prototype, level)
        .mockImplementation(() => undefined);
    },
    end() {
      const lines = (spy?.mock.calls ?? []).map((call) =>
        call.map((part) => String(part)),
      );
      spy?.mockRestore();
      spy = undefined;
      return lines;
    },
  };
}

/**
 * `summarizeMongoCommand` plus `dropIndexes`, which the startup code sends
 * and the shared summary currently omits. A BSON round-trip reads the wire
 * document, as the top-brand recording does.
 */
function indexCommandLog(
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
        const wire = BSON.deserialize(BSON.serialize(event.command)) as Record<
          string,
          unknown
        >;
        const rows =
          event.commandName === 'dropIndexes'
            ? [
                {
                  op: 'dropIndexes',
                  collection: wire.dropIndexes,
                  index: wire.index ?? null,
                },
              ]
            : summarizeMongoCommand(event.commandName, wire);
        for (const row of rows) {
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

describeLocalMongo(
  'offer startup index readiness, recorded service output (#6463 Part 7)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let rails: Model<LandingRailConfig>;
    let banners: Model<Banner>;
    let offers: Model<Offer>;
    let failingRails: Model<LandingRailConfig>;
    let failingBanners: Model<Banner>;
    let failingOffers: Model<Offer>;

    const conn = () => connection;
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/offer-index-readiness'),
      {
        effects: {
          logs: loggerLines('log'),
          warnings: loggerWarningLog(),
          landingRailRows: changedRowsIn(conn, RAILS),
          bannerRows: changedRowsIn(conn, BANNERS),
          offerRows: changedRowsIn(conn, OFFERS),
          commands: indexCommandLog(conn, [
            RAILS,
            BANNERS,
            OFFERS,
            RAILS_FAILING,
            BANNERS_FAILING,
            OFFERS_FAILING,
          ]),
        },
      },
    );

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, DATABASE), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      await connection.dropDatabase();
      rails = connection.model(LandingRailConfig.name, LandingRailConfigSchema);
      banners = connection.model(
        SPECIFIC_PAGE_BANNER_MODEL,
        SpecificPageBannerSchema,
        SPECIFIC_PAGE_BANNER_COLLECTION,
      );
      offers = connection.model(Offer.name, OfferSchema);
      await rails.createCollection();
      await banners.createCollection();
      await offers.createCollection();
      expect(rails.collection.name).toBe(RAILS);
      expect(banners.collection.name).toBe(BANNERS);
      expect(offers.collection.name).toBe(OFFERS);
      expect(rails.db.name).toBe(DATABASE);

      await createFailingView(connection, RAILS, RAILS_FAILING);
      await createFailingView(connection, BANNERS, BANNERS_FAILING);
      await createFailingView(connection, OFFERS, OFFERS_FAILING);
      const railFailingSchema = LandingRailConfigSchema.clone();
      railFailingSchema.set('collection', RAILS_FAILING);
      const bannerFailingSchema = SpecificPageBannerSchema.clone();
      bannerFailingSchema.set('collection', BANNERS_FAILING);
      const offerFailingSchema = OfferSchema.clone();
      offerFailingSchema.set('collection', OFFERS_FAILING);
      failingRails = connection.model(
        `${LandingRailConfig.name}Failing`,
        railFailingSchema,
      );
      failingBanners = connection.model(
        `${SPECIFIC_PAGE_BANNER_MODEL}Failing`,
        bannerFailingSchema,
      );
      failingOffers = connection.model(
        `${Offer.name}Failing`,
        offerFailingSchema,
      );
      expect(failingRails.collection.name).toBe(RAILS_FAILING);
      expect(failingBanners.collection.name).toBe(BANNERS_FAILING);
      expect(failingOffers.collection.name).toBe(OFFERS_FAILING);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    async function replaceRows(
      name: string,
      rows: Record<string, unknown>[],
    ): Promise<void> {
      const collection = connection.db!.collection(name);
      await collection.deleteMany({});
      if (rows.length > 0) await collection.insertMany(rows);
    }

    async function replaceUserIndexes(
      name: string,
      indexes: IndexSeed[],
    ): Promise<void> {
      const collection = connection.db!.collection(name);
      const current = await collection.indexes();
      for (const index of current) {
        if (index.name && index.name !== '_id_') {
          await collection.dropIndex(index.name);
        }
      }
      for (const index of indexes) {
        await collection.createIndex(index.key, {
          name: index.name,
          ...(index.unique ? { unique: true } : {}),
          ...(index.sparse ? { sparse: true } : {}),
        });
      }
    }

    /** Clears every collection the recordings snapshot, then applies one case. */
    async function prepare(input: {
      rails?: RailRow[];
      railIndexes?: IndexSeed[];
      bannerIndexes?: IndexSeed[];
      offerIndexes?: IndexSeed[];
    }): Promise<void> {
      await replaceRows(RAILS, (input.rails ?? []).map(railRow));
      await replaceRows(BANNERS, []);
      await replaceRows(OFFERS, []);
      await replaceUserIndexes(RAILS, input.railIndexes ?? []);
      await replaceUserIndexes(BANNERS, input.bannerIndexes ?? []);
      await replaceUserIndexes(OFFERS, input.offerIndexes ?? []);
    }

    function storage(
      railModel: Model<LandingRailConfig>,
      bannerModel: Model<Banner>,
      offerModel: Model<Offer>,
    ): OfferStoragePort {
      return new MongoOfferStorageAdapter(railModel, bannerModel, offerModel);
    }

    function railReporter(model: Model<LandingRailConfig> = rails) {
      return new LandingRailMarketIndexReporter(
        storage(model, banners, offers),
      );
    }

    function bannerReporter(model: Model<Banner> = banners) {
      return new SpecificPageBannerMarketIndexReporter(
        storage(rails, model, offers),
      );
    }

    function dropLegacyOfferIndex(model: Model<Offer> = offers): Promise<void> {
      const service = Object.create(OfferService.prototype) as {
        offerStorage: OfferStoragePort;
        logger: Logger;
        migrateLegacyOfferIndex(): Promise<void>;
      };
      service.offerStorage = storage(rails, banners, model);
      service.logger = new Logger(OfferService.name);
      return service.migrateLegacyOfferIndex();
    }

    it('backfills absent, null and empty markets, and drops the legacy railId index', async () => {
      await replay(
        '01-landing-rail-backfill-and-legacy-drop',
        {
          method: 'LandingRailMarketIndexReporter.ensureMarketUniqueIndex',
          case: 'legacy unique railId; absent, null, empty, VN and TH',
        },
        () => railReporter().ensureMarketUniqueIndex(),
        () =>
          prepare({
            rails: [
              { id: '665f0c0ffee0000000000701', railId: 'absent-market' },
              {
                id: '665f0c0ffee0000000000702',
                railId: 'null-market',
                market: null,
              },
              {
                id: '665f0c0ffee0000000000703',
                railId: 'empty-market',
                market: '',
              },
              {
                id: '665f0c0ffee0000000000704',
                railId: 'vn-market',
                market: 'VN',
              },
              {
                id: '665f0c0ffee0000000000705',
                railId: 'th-market',
                market: 'TH',
              },
            ],
            railIndexes: [
              { key: { railId: 1 }, name: 'railId_1', unique: true },
            ],
          }),
      );
    });

    it('writes no row and drops nothing when every market is set and the legacy index is gone', async () => {
      await replay(
        '02-landing-rail-already-ready',
        {
          method: 'LandingRailMarketIndexReporter.ensureMarketUniqueIndex',
          case: 'compound index already present; VN and TH only',
        },
        () => railReporter().ensureMarketUniqueIndex(),
        () =>
          prepare({
            rails: [
              {
                id: '665f0c0ffee0000000000704',
                railId: 'vn-market',
                market: 'VN',
              },
              {
                id: '665f0c0ffee0000000000705',
                railId: 'th-market',
                market: 'TH',
              },
            ],
            railIndexes: [
              {
                key: { railId: 1, market: 1 },
                name: 'uniq_railid_market',
                unique: true,
              },
            ],
          }),
      );
    });

    it('keeps a non-unique railId index and a unique index on another key', async () => {
      await replay(
        '03-landing-rail-decoy-indexes-stay',
        {
          method: 'LandingRailMarketIndexReporter.ensureMarketUniqueIndex',
          case: 'non-unique railId and unique slug stay',
        },
        () => railReporter().ensureMarketUniqueIndex(),
        () =>
          prepare({
            rails: [
              {
                id: '665f0c0ffee0000000000704',
                railId: 'vn-market',
                market: 'VN',
              },
            ],
            railIndexes: [
              { key: { railId: 1 }, name: 'railId_1' },
              { key: { slug: 1 }, name: 'slug_1', unique: true },
            ],
          }),
      );
    });

    it('does not drop a unique railId index that already uses the compound name', async () => {
      await replay(
        '04-landing-rail-compound-name-is-not-dropped',
        {
          method: 'LandingRailMarketIndexReporter.ensureMarketUniqueIndex',
          case: 'unique railId named uniq_railid_market is kept',
        },
        () => railReporter().ensureMarketUniqueIndex(),
        () =>
          prepare({
            railIndexes: [
              {
                key: { railId: 1 },
                name: 'uniq_railid_market',
                unique: true,
              },
            ],
          }),
      );
    });

    it('warns and writes nothing when the landing-rail store refuses the backfill', async () => {
      await replay(
        '05-landing-rail-store-failure',
        {
          method: 'LandingRailMarketIndexReporter.ensureMarketUniqueIndex',
          case: 'failing view',
        },
        () => railReporter(failingRails).ensureMarketUniqueIndex(),
        () => prepare({}),
      );
    });

    it('drops only the legacy unique target index', async () => {
      await replay(
        '06-banner-drops-legacy-target-only',
        {
          method:
            'SpecificPageBannerMarketIndexReporter.ensureMarketUniqueIndex',
          case: 'unique target',
        },
        () => bannerReporter().ensureMarketUniqueIndex(),
        () =>
          prepare({
            bannerIndexes: [
              { key: { target: 1 }, name: 'target_1', unique: true },
            ],
          }),
      );
    });

    it('drops only the cloned unique market index', async () => {
      await replay(
        '07-banner-drops-cloned-market-only',
        {
          method:
            'SpecificPageBannerMarketIndexReporter.ensureMarketUniqueIndex',
          case: 'unique market',
        },
        () => bannerReporter().ensureMarketUniqueIndex(),
        () =>
          prepare({
            bannerIndexes: [
              {
                key: { market: 1 },
                name: 'uniq_banner_home_market',
                unique: true,
              },
            ],
          }),
      );
    });

    it('drops a cloned unique market index even when it uses the compound name', async () => {
      await replay(
        '08-banner-drops-cloned-market-under-the-compound-name',
        {
          method:
            'SpecificPageBannerMarketIndexReporter.ensureMarketUniqueIndex',
          case: 'unique market named uniq_specific_page_banner_target_market',
        },
        () => bannerReporter().ensureMarketUniqueIndex(),
        () =>
          prepare({
            bannerIndexes: [
              {
                key: { market: 1 },
                name: 'uniq_specific_page_banner_target_market',
                unique: true,
              },
            ],
          }),
      );
    });

    it('drops the legacy target and the cloned market index in list order', async () => {
      await replay(
        '09-banner-drops-both-legacy-indexes',
        {
          method:
            'SpecificPageBannerMarketIndexReporter.ensureMarketUniqueIndex',
          case: 'unique target and unique market',
        },
        () => bannerReporter().ensureMarketUniqueIndex(),
        () =>
          prepare({
            bannerIndexes: [
              { key: { target: 1 }, name: 'target_1', unique: true },
              {
                key: { market: 1 },
                name: 'uniq_banner_home_market',
                unique: true,
                sparse: true,
              },
            ],
          }),
      );
    });

    it('keeps a non-unique target, a non-unique market and a unique index on another key', async () => {
      await replay(
        '10-banner-decoy-indexes-stay',
        {
          method:
            'SpecificPageBannerMarketIndexReporter.ensureMarketUniqueIndex',
          case: 'non-unique target, non-unique market, unique page',
        },
        () => bannerReporter().ensureMarketUniqueIndex(),
        () =>
          prepare({
            bannerIndexes: [
              { key: { target: 1 }, name: 'target_1' },
              { key: { market: 1 }, name: 'market_1' },
              { key: { page: 1 }, name: 'page_1', unique: true },
            ],
          }),
      );
    });

    it('does not drop a unique target index that already uses the compound name', async () => {
      await replay(
        '11-banner-compound-name-on-target-is-not-dropped',
        {
          method:
            'SpecificPageBannerMarketIndexReporter.ensureMarketUniqueIndex',
          case: 'unique target named uniq_specific_page_banner_target_market',
        },
        () => bannerReporter().ensureMarketUniqueIndex(),
        () =>
          prepare({
            bannerIndexes: [
              {
                key: { target: 1 },
                name: 'uniq_specific_page_banner_target_market',
                unique: true,
              },
            ],
          }),
      );
    });

    it('warns when the banner store cannot list indexes', async () => {
      await replay(
        '12-banner-store-failure',
        {
          method:
            'SpecificPageBannerMarketIndexReporter.ensureMarketUniqueIndex',
          case: 'failing view',
        },
        () => bannerReporter(failingBanners).ensureMarketUniqueIndex(),
        () => prepare({}),
      );
    });

    it('drops only the index named offer_id_1', async () => {
      await replay(
        '13-offer-drops-only-offer-id-1',
        {
          method: 'OfferService.migrateLegacyOfferIndex',
          case: 'offer_id_1 plus merchant_id_1 and source_1_offer_id_1',
        },
        () => dropLegacyOfferIndex(),
        () =>
          prepare({
            offerIndexes: [
              { key: { offer_id: 1 }, name: 'offer_id_1', unique: true },
              { key: { merchant_id: 1 }, name: 'merchant_id_1', unique: true },
              {
                key: { source: 1, offer_id: 1 },
                name: 'source_1_offer_id_1',
              },
            ],
          }),
      );
    });

    it('drops nothing when offer_id_1 is absent', async () => {
      await replay(
        '14-offer-legacy-absent',
        {
          method: 'OfferService.migrateLegacyOfferIndex',
          case: 'source_1_offer_id_1 only',
        },
        () => dropLegacyOfferIndex(),
        () =>
          prepare({
            offerIndexes: [
              {
                key: { source: 1, offer_id: 1 },
                name: 'source_1_offer_id_1',
              },
            ],
          }),
      );
    });

    it('warns when the offer store cannot list indexes', async () => {
      await replay(
        '15-offer-store-failure',
        {
          method: 'OfferService.migrateLegacyOfferIndex',
          case: 'failing view',
        },
        () => dropLegacyOfferIndex(failingOffers),
        () => prepare({}),
      );
    });
  },
);
