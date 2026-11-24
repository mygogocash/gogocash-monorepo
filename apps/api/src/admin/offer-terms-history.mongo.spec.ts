import mongoose, { Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { offerTermsVersionRecord } from 'src/withdraw/brand-terms-versions';
import {
  BrandTermsVersion,
  BrandTermsVersionSchema,
} from 'src/withdraw/schemas/brand-terms-version.schema';

import { MongoAdminOfferReviewAdapter } from './admin-offer-review.mongo.adapter';
import { listOfferTermsHistory } from './offer-terms-history';

/**
 * #5438 slice 3, review round 3, M1, against a REAL Mongo: a terms version
 * saved before slice 2 has no `cap_currency` on either side. After a
 * program accepts USD, the card read must not print those THB-era caps as
 * USD: a missing side reads the nearest newer version's recorded
 * `before.cap_currency` (the currency in force before that version), and
 * stays null when no newer version recorded one. Only a real store shows
 * that the read's sort and the raw stored shape (no `cap_currency` key at
 * all) give that. Skipped unless QA_LOCAL_MONGO_URI (or MONGO_URI) is a
 * loopback URI; runs in its own database, dropped in afterAll. Run it with
 * `npm run test:mongo -w gogocash-api --
 * src/admin/offer-terms-history.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

suite('Offer terms history on a real Mongo (#5438 slice 3, M1)', () => {
  jest.setTimeout(60_000);

  const database = `offer_terms_history_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let termsModel: mongoose.Model<BrandTermsVersion>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoUri, { autoIndex: false, autoCreate: false })
      .asPromise();
    termsModel = connection.model<BrandTermsVersion>(
      BrandTermsVersion.name,
      BrandTermsVersionSchema,
    );
    await termsModel.createCollection();
    await termsModel.init();
  });

  afterAll(async () => {
    await connection?.db?.dropDatabase();
    await connection?.close();
  });

  beforeEach(async () => {
    await termsModel.deleteMany({});
  });

  const OCTOBER = new Date('2026-10-01T03:00:00.000Z');
  const NOVEMBER = new Date('2026-11-01T03:00:00.000Z');
  const DECEMBER = new Date('2026-12-01T03:00:00.000Z');

  function program() {
    return {
      _id: new Types.ObjectId(),
      source: 'involve',
      offer_id: 5438,
    };
  }

  /** A version as every save wrote it before slice 2: no `cap_currency` key. */
  async function legacyVersion(
    offer: ReturnType<typeof program>,
    effectiveFrom: Date,
    before: number,
    after: number,
  ) {
    await termsModel.collection.insertOne({
      scope: 'offer',
      offer_source: offer.source,
      offer_id: offer.offer_id,
      offer_ref: offer._id,
      effective_from: effectiveFrom,
      before: { max_cap: before, member_rate: 3 },
      after: { max_cap: after, member_rate: 3 },
      actor_id: 'admin-7',
      actor_label: 'ploy.k',
      actor_role: 'superadmin',
    });
  }

  /** A version a save writes now: each side records its caps' currency. */
  async function recordedVersion(
    offer: ReturnType<typeof program>,
    effectiveFrom: Date,
    before: { max_cap: number; currency: string; cap_currency?: string },
    after: { max_cap: number; currency: string; cap_currency?: string },
  ) {
    const record = offerTermsVersionRecord({
      before: { ...offer, commission_store: 3, ...before },
      after: { commission_store: 3, ...after },
      effectiveFrom,
      actor: { id: 'admin-7', label: 'ploy.k', role: 'superadmin' },
    });
    expect(record).not.toBeNull();
    await termsModel.create(record);
  }

  // #6402 Part 42: the history reads through the offer review port; the
  // real adapter holds this spec's terms model, and the offer's `_id`
  // crosses as its text.
  const read = async (offer: ReturnType<typeof program>) =>
    (
      await listOfferTermsHistory(
        new MongoAdminOfferReviewAdapter(
          {} as never,
          {} as never,
          undefined,
          termsModel,
        ),
        { ...offer, _id: offer._id.toHexString() },
      )
    ).data.map((entry) => ({
      before: [entry.before.max_cap, entry.before.cap_currency],
      after: [entry.after.max_cap, entry.after.cap_currency],
    }));

  it('reviewer probe Q5: the October THB caps read THB after the program accepted USD, not USD', async () => {
    const offer = program();
    await legacyVersion(offer, OCTOBER, 300, 500);
    // The accept: the caps typed again in USD, the old ones recorded in THB.
    await recordedVersion(
      offer,
      DECEMBER,
      { max_cap: 500, currency: 'THB' },
      { max_cap: 15, currency: 'USD', cap_currency: 'USD' },
    );

    expect(await read(offer)).toEqual([
      { before: [500, 'THB'], after: [15, 'USD'] },
      { before: [300, 'THB'], after: [500, 'THB'] },
    ]);
  });

  it('a missing side reads the nearest newer recorded currency', async () => {
    const offer = program();
    await legacyVersion(offer, OCTOBER, 300, 400);
    await legacyVersion(offer, NOVEMBER, 400, 500);
    await recordedVersion(
      offer,
      DECEMBER,
      { max_cap: 500, currency: 'THB' },
      { max_cap: 15, currency: 'USD', cap_currency: 'USD' },
    );
    await recordedVersion(
      offer,
      new Date('2026-12-15T03:00:00.000Z'),
      { max_cap: 15, currency: 'USD' },
      { max_cap: 20, currency: 'USD' },
    );

    expect(await read(offer)).toEqual([
      { before: [15, 'USD'], after: [20, 'USD'] },
      { before: [500, 'THB'], after: [15, 'USD'] },
      { before: [400, 'THB'], after: [500, 'THB'] },
      { before: [300, 'THB'], after: [400, 'THB'] },
    ]);
  });

  it('with no newer recorded currency, both sides stay null, never the program currency now', async () => {
    const offer = program();
    await legacyVersion(offer, OCTOBER, 300, 400);
    await legacyVersion(offer, NOVEMBER, 400, 500);

    expect(await read(offer)).toEqual([
      { before: [400, null], after: [500, null] },
      { before: [300, null], after: [400, null] },
    ]);
  });
});
