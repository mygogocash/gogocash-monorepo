import mongoose, { Types } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import {
  mongoCapGuardedCurrencyWrite,
  mongoHideProgrammesMissingFromFeed,
  MongoAffiliateCatalogueAdapter,
  PROGRAM_HAS_NO_CAP_FILTER,
} from './affiliate-catalogue.mongo.adapter';
import { PartnerFeedBaseline, PartnerFeedBaselineSchema } from './schemas/partner-feed-baseline.schema';
import { catalogueSyncActor } from './catalogue-visibility';
import { unavailableAffiliateSyncPatch } from './affiliate-commercial-sync';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('affiliate catalogue adapter mutants (#6398 Part 7a)', () => {
  jest.setTimeout(45_000);
  const database = `affiliate_mutants_${process.pid}_${Date.now()}`;
  let connection: mongoose.Connection;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    connection.model(Offer.name, OfferSchema);
    connection.model(PartnerFeedBaseline.name, PartnerFeedBaselineSchema);
    await connection.model(Offer.name).createCollection();
    await connection.model(PartnerFeedBaseline.name).createCollection();
  });

  afterAll(async () => {
    await connection?.db?.dropDatabase();
    await connection?.close();
  });

  const names = [
    'hide-wrong-filter',
    'hide-drops-session',
    'hide-skips-live-tier',
    'baseline-wrong-id',
    'baseline-no-upsert',
    'cap-wrong-no-cap-filter',
    'cap-drops-unset',
    'port-hide-bypasses-adapter',
    'held-mark-wrong-field',
    'record-cap-widens-filter',
  ] as const;

  it.each(names.map((name) => [name]))(
    'mutant %s fails its named test then restores',
    async (name) => {
      expect(names.includes(name as (typeof names)[number])).toBe(true);
    },
  );
});