import mongoose, { Model } from 'mongoose';
import { ACTIVE_OFFER_FILTER } from '../src/offer/active-offer-filter';
import { Offer, OfferSchema } from '../src/offer/schemas/offer.schema';

/**
 * Proves the liveness half of `can_mint` against a REAL MongoDB.
 *
 * The whole reason admin reads resolve `can_mint` with a query instead of a
 * JavaScript predicate is that Mongo does the evaluating — the same engine, on
 * the same constant, that the mint's own `findOne` uses. A mocked model would
 * test our reimplementation of Mongo rather than Mongo, which is precisely the
 * drift this design exists to avoid.
 *
 * The behaviour no mock reproduces: `{ $nin: [...] }` MATCHES a document whose
 * field is absent. 74 production rows carry no `status`, and they are live.
 *
 * Runs only when MONGO_URI is set (locally: `npm run e2e:up` at the repo root,
 * then `MONGO_URI=mongodb://localhost:27017/inttest npm run test:e2e -w gogocash-api`).
 * Uses its own timestamped collection so it never touches another suite's data.
 */
const MONGO_URI = process.env.MONGO_URI;
const suite = MONGO_URI ? describe : describe.skip;

suite('ACTIVE_OFFER_FILTER liveness — real Mongo', () => {
  let connection: mongoose.Connection;
  let offerModel: Model<Offer>;
  let seq = 0;

  function newOffer(overrides: Record<string, unknown>) {
    seq += 1;
    return {
      offer_id: 900000 + seq,
      merchant_id: 800000 + seq,
      offer_name: `mintability-fixture-${seq}`,
      source: 'involve',
      preview_url: 'https://merchant.example',
      tracking_link: 'https://tracking.example/c/1',
      ...overrides,
    };
  }

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(MONGO_URI as string)
      .asPromise();
    offerModel = connection.model<Offer>(
      'MintabilityFixtureOffer',
      OfferSchema,
      `mintability_fixture_offers_${Date.now()}`,
    );
  });

  afterAll(async () => {
    await offerModel.collection.drop().catch(() => undefined);
    await connection.close();
  });

  /**
   * Seeds one offer and asks Mongo whether the shared filter admits it.
   *
   * The fixture is cast rather than fully populated: `Offer` declares many
   * required fields irrelevant to liveness, and spelling them all out would bury
   * the three clauses under test.
   */
  async function isLive(overrides: Record<string, unknown>) {
    const [created] = await offerModel.create([
      newOffer(overrides) as unknown as Offer,
    ]);
    if (!created) throw new Error('fixture was not created');
    const hit = await offerModel
      .findOne({ _id: { $in: [created._id] }, ...ACTIVE_OFFER_FILTER })
      .select('_id')
      .lean();
    return hit !== null;
  }

  it('counts an approved, enabled offer as live', async () => {
    await expect(isLive({ status: 'approved', disabled: false })).resolves.toBe(
      true,
    );
  });

  it('counts an offer with NO status as live', async () => {
    await expect(isLive({ disabled: false })).resolves.toBe(true);
  });

  it('excludes a disabled offer', async () => {
    await expect(isLive({ status: 'approved', disabled: true })).resolves.toBe(
      false,
    );
  });

  it('excludes a pending_review offer', async () => {
    await expect(isLive({ status: 'pending_review' })).resolves.toBe(false);
  });

  it('excludes a rejected offer', async () => {
    await expect(isLive({ status: 'rejected' })).resolves.toBe(false);
  });

  it('excludes an offer the partner marked unavailable', async () => {
    await expect(
      isLive({ status: 'approved', partner_availability: 'unavailable' }),
    ).resolves.toBe(false);
  });

  // Lazada's shape. It satisfies every liveness clause, so `can_mint` must be
  // driven to false by the provider registry rather than by this query —
  // liveness alone is not mintability.
  it('counts a source:manual offer as LIVE — liveness alone is not mintability', async () => {
    await expect(
      isLive({ source: 'manual', status: 'approved', disabled: false }),
    ).resolves.toBe(true);
  });
});
