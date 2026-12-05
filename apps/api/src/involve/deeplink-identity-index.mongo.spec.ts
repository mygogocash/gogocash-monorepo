import mongoose, { Connection, Model, Types } from 'mongoose';
import { ConversionIngestService } from './conversion-ingest.service';
import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';
import { InvolveService } from './involve.service';
import { MongoInvolveStorageIndexAdapter } from './involve-storage-index.mongo.adapter';
import { MongoInvolveClickWriteAdapter } from './involve-click-write.mongo.adapter';
import { MongoInvolveReadAdapter } from './involve-read.mongo.adapter';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import {
  Deeplink,
  DeeplinkSchema,
  XTRA_CLICK_SOURCE,
} from './schemas/deeplink.schema';
import {
  DEEPLINK_OWNER_OFFER_MERCHANT_INDEX,
  migrateDeeplinkOwnerOfferMerchantIndex,
} from './deeplink-identity-index.migration';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../test-support/local-mongo-uri';
import { selectedPlanUsesNamedIxscan } from './mongo-explain-index-proof';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { MongoInvolveCatalogueSyncAdapter } from './involve-catalogue-sync.mongo.adapter';
import { MongoInvolveMintReservationAdapter } from './involve-mint-reservation.mongo.adapter';

/** Lean CI skip + owner: see involve-mint-reservation.mongo.spec.ts / E2E_QA_PLAN §7.10. #2158. */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('deeplink owner/offer/merchant index (local Mongo)', () => {
  const databaseName = `gogocash_deeplink_index_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let deeplinkModel: Model<Deeplink>;
  let userId: Types.ObjectId;
  const offerId = 1466;
  const merchantId = 91466;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, databaseName))
      .asPromise();
    deeplinkModel = connection.model(
      'DeeplinkIdentityIndex',
      DeeplinkSchema,
      'deeplinks',
    );
  });

  beforeEach(async () => {
    await connection.dropDatabase();
    userId = new Types.ObjectId();
    const otherUser = new Types.ObjectId();
    await connection.db.collection('deeplinks').insertMany([
      {
        user_id: userId,
        offer_id: offerId,
        merchant_id: merchantId,
        deeplink: 'https://invol.co/mint',
        source: 'involve',
      },
      {
        user_id: userId,
        offer_id: offerId + 1,
        merchant_id: merchantId + 1,
        deeplink: 'https://invol.co/legacy',
      },
      ...Array.from({ length: 256 }, (_, index) => ({
        user_id: otherUser,
        offer_id: 20_000 + index,
        merchant_id: 30_000 + index,
        deeplink: `https://invol.co/noise-${index}`,
        source: 'involve',
      })),
    ]);
    await migrateDeeplinkOwnerOfferMerchantIndex(connection.db as never, {
      apply: true,
    });
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  function involveService() {
    const parentOfferId = new Types.ObjectId();
    const offerModel = {
      findOne: jest.fn(() => ({
        lean: jest.fn().mockResolvedValue({
          _id: parentOfferId,
          merchant_id: merchantId,
        }),
      })),
    };
    const involveShopModel = {
      findOne: jest.fn(() => ({
        lean: jest.fn().mockResolvedValue({
          trackingLink: 'https://invol.co/xtra-shop',
        }),
      })),
    };
    return new InvolveService(
      {} as never,
      offerModel as never,
      deeplinkModel,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      involveShopModel as never,
      {} as never,
      new MongoInvolveStorageIndexAdapter(offerModel as never, deeplinkModel),
      new MongoInvolveReadAdapter(
        offerModel as never,
        {} as never,
        {} as never,
        involveShopModel as never,
        deeplinkModel,
      ),
      new MongoUserReadAdapter({} as never),
      new MongoInvolveClickWriteAdapter(
        offerModel as never,
        deeplinkModel,
        {} as never,
      ),
      new MongoAffiliateCatalogueAdapter(offerModel as never, {} as never),
      new MongoInvolveMintReservationAdapter(deeplinkModel),
      new MongoInvolveCatalogueSyncAdapter(offerModel as never, {} as never),
    );
  }

  it('keeps all three existing money-path predicates intact and planned as IXSCAN', async () => {
    const ingest = new ConversionIngestService(
      {} as never,
      {} as never,
      new MongoConversionIngestAdapter(
        {} as never,
        deeplinkModel,
        {} as never,
        undefined as never,
        undefined as never,
      ),
      // #1890 market lookup — `hasIssuedMint` never reads users.
      {} as never,
    );
    const involve = involveService();

    // Exercise the production hasIssuedMint predicate, including its legacy
    // source branch, rather than a simplified equivalent.
    await expect(
      ingest.hasIssuedMint(
        userId.toHexString(),
        offerId,
        'involve',
        merchantId,
      ),
    ).resolves.toBe(true);

    // This private reader is the exact legacy predicate used before a fresh
    // mint. Its result verifies the source/destination guards remain intact.
    await expect(
      (involve as any).findLegacyGeneralDestination({
        user_id: userId,
        offer_id: offerId + 1,
        merchant_id: merchantId + 1,
      }),
    ).resolves.toMatchObject({ deeplink: 'https://invol.co/legacy' });

    // Exercise the real Xtra write path; it must remain the same non-unique
    // upsert, including its source boundary and $setOnInsert identity.
    await expect(
      involve.registerXtraClick(userId.toHexString(), offerId, 1466),
    ).resolves.toMatchObject({
      deeplink: `https://invol.co/xtra-shop?aff_sub=user_id%3A${userId.toHexString()}`,
    });

    const hasIssuedMintFilter = {
      $or: [
        { source: 'involve' },
        { source: { $exists: false } },
        { source: XTRA_CLICK_SOURCE },
      ],
      user_id: userId,
      offer_id: offerId,
      merchant_id: merchantId,
    };
    const legacyGeneralFilter = {
      user_id: userId,
      offer_id: offerId + 1,
      merchant_id: merchantId + 1,
      destination_hash: { $exists: false },
      $and: [
        { $or: [{ source: 'involve' }, { source: { $exists: false } }] },
        {
          $or: [
            { destination_url: '' },
            { destination_url: { $exists: false } },
          ],
        },
      ],
    };
    const xtraClickFilter = {
      source: XTRA_CLICK_SOURCE,
      user_id: userId,
      offer_id: offerId,
      merchant_id: merchantId,
    };
    const collection = connection.db.collection('deeplinks');
    const hasMintExplain = await collection
      .find(hasIssuedMintFilter)
      .explain('executionStats');
    const legacyExplain = await collection
      .find(legacyGeneralFilter)
      .explain('executionStats');
    const xtraUpsertExplain = await connection.db.command({
      explain: {
        update: 'deeplinks',
        updates: [
          {
            q: xtraClickFilter,
            u: {
              $setOnInsert: {
                source: XTRA_CLICK_SOURCE,
                user_id: userId,
                offer_id: offerId,
                merchant_id: merchantId,
                deeplink: 'https://invol.co/xtra-shop',
              },
              $push: { click_date: new Date() },
            },
            upsert: true,
            multi: false,
          },
        ],
      },
      verbosity: 'executionStats',
    });

    for (const explain of [hasMintExplain, legacyExplain, xtraUpsertExplain]) {
      expect(
        selectedPlanUsesNamedIxscan(
          explain,
          DEEPLINK_OWNER_OFFER_MERCHANT_INDEX.name,
        ),
      ).toBe(true);
    }
  });
});
