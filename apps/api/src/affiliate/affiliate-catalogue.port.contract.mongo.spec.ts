import mongoose, { type Connection, type Model } from 'mongoose';

import { unavailableAffiliateSyncPatch } from 'src/affiliate/affiliate-commercial-sync';
import {
  PartnerFeedBaseline,
  PartnerFeedBaselineSchema,
} from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoAffiliateCatalogueAdapter } from './affiliate-catalogue.mongo.adapter';
import {
  describeAffiliateCataloguePortContract,
  type AffiliateCatalogueContractHarness,
} from './affiliate-catalogue.port.contract';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoAffiliateCatalogueAdapter contract (#6398 Part 7a)',
  () => {
    jest.setTimeout(60_000);
    const database = `affiliate_catalogue_p7a_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let offers: Model<Offer>;
    let baselines: Model<PartnerFeedBaseline>;
    let brokenBaselines: Model<PartnerFeedBaseline>;
    let transactions = false;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const hello = await connection.db!.admin().command({ hello: 1 });
      transactions = Boolean(hello.setName);
      offers = connection.model(Offer.name, OfferSchema);
      baselines = connection.model(
        PartnerFeedBaseline.name,
        PartnerFeedBaselineSchema,
      );
      await offers.createCollection();
      await baselines.createCollection();
      await createFailingView(
        connection,
        baselines.collection.name,
        'partner_feed_baselines_fail',
      );
      brokenBaselines = connection.model(
        `${PartnerFeedBaseline.name}Failing`,
        PartnerFeedBaselineSchema,
        'partner_feed_baselines_fail',
      );
    });

    afterAll(async () => {
      await connection?.db?.dropDatabase();
      await connection?.close();
    });

    const harness = (): AffiliateCatalogueContractHarness => ({
      port: () => new MongoAffiliateCatalogueAdapter(offers, baselines),
      reset: async () => {
        await offers.deleteMany({});
        await baselines.deleteMany({});
      },
      seedBaseline: async (doc) => {
        await baselines.create(doc);
      },
      seedOffer: async (doc) => {
        await offers.create(doc);
      },
      offers: async () =>
        (await offers.find({}).lean()) as unknown as Record<string, unknown>[],
      baselines: async () =>
        (await baselines.find({}).lean()) as unknown as Record<
          string,
          unknown
        >[],
      session: () => connection.startSession(),
      brokenRead: () =>
        new MongoAffiliateCatalogueAdapter(
          offers,
          brokenBaselines as Model<PartnerFeedBaseline>,
        ),
    });

    describeAffiliateCataloguePortContract('mongo', harness);

    it('passes the hide session to update commands', async () => {
      if (!transactions) return;
      const h = harness();
      await h.reset();
      const oid = new mongoose.Types.ObjectId('65e100000000000000000099');
      await h.seedOffer({
        _id: oid,
        source: 'involve',
        offer_id: 9901,
        merchant_id: 99010,
        offer_name: 'Session hide row',
        partner_availability: 'available',
        status: 'approved',
        disabled: false,
      });
      const session = await h.session();
      try {
        await session.withTransaction(async () => {
          await new MongoAffiliateCatalogueAdapter(
            offers,
            baselines,
          ).hideProgrammesMissingFromFeed({
            filter: { _id: oid, source: 'involve' },
            patch: unavailableAffiliateSyncPatch(),
            actor: {
              type: 'system',
              id: 'catalogue-sync:involve',
              label: 'Involve',
            },
            now: new Date('2026-11-22T05:00:00.000Z'),
            session,
          });
        });
      } finally {
        await session.endSession();
      }
      const row = await offers.findById(oid).lean();
      expect(row?.partner_availability).toBe('unavailable');
    });
  },
);
