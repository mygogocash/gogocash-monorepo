import mongoose, { Types, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoOfferFavoriteAdapter } from './offer-favorite.mongo.adapter';
import { OfferService } from './offer.service';
import {
  FavoriteOffer,
  FavoriteOfferSchema,
} from './schemas/favorite-offer.schema';
import { Offer, OfferSchema } from './schemas/offer.schema';

/**
 * #6463 Part 11: two favorite toggles at once, through `OfferService` and the
 * real favorites adapter on a real replica set (`npm run test:mongo`).
 *
 * The toggle is a read and then a write (`favoriteOfferByUser`), and the
 * favorites index `favorite_user_offer_v1` is not unique. Two calls that each
 * read first do not reach the store together on their own, so each is held at
 * its write until both have arrived (a two-party barrier around the model's
 * `save` and `deleteOne`), then both are let go. The test counts the arrivals,
 * so a run that never overlapped fails instead of passing by luck.
 *
 * What these pin is what the route does today. The move adds no guard, so two
 * toggles of one pair at once store two rows. That is a defect on main (a
 * double tap on the heart can store the favorite twice), pinned here so that
 * the move cannot change it silently and so that the fix, a unique key or an
 * idempotent write in its own PR, has to change this test on purpose.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const MEMBER = new Types.ObjectId('64c000000000000000000001').toHexString();
const OTHER = new Types.ObjectId('64c000000000000000000002').toHexString();
const OFFER_ID = new Types.ObjectId('64c000000000000000000011').toHexString();

describeLocalMongo('favorite toggles at once (#6463 Part 11)', () => {
  jest.setTimeout(60_000);
  const database = `offer_favorite_toggle_race_6463_${process.pid}_${Date.now()}`;
  let connection: mongoose.Connection;
  let favorites: Model<FavoriteOffer>;
  let service: OfferService;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    favorites = connection.model(FavoriteOffer.name, FavoriteOfferSchema);
    const offers = connection.model(Offer.name, OfferSchema);
    await favorites.createCollection();
    // The index the route has always had: not unique.
    await favorites.createIndexes();
    service = Object.assign(Object.create(OfferService.prototype), {
      favorites: new MongoOfferFavoriteAdapter(favorites, offers),
    }) as OfferService;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  beforeEach(async () => {
    await favorites.deleteMany({});
  });

  afterEach(() => jest.restoreAllMocks());

  /**
   * Holds each write (an insert or a delete) until `parties` have arrived,
   * then lets them all go. `arrived()` is how many reached the barrier.
   */
  function holdAtTheWrite(parties: number) {
    let arrived = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const wrap = (target: object, method: 'save' | 'deleteOne') => {
      const original = (
        target as Record<string, (...args: unknown[]) => unknown>
      )[method];
      jest
        .spyOn(target as Record<string, () => unknown>, method)
        .mockImplementation(function (this: unknown, ...args: unknown[]) {
          arrived += 1;
          if (arrived >= parties) release();
          return gate.then(() => original.apply(this, args));
        });
    };
    wrap(favorites.prototype, 'save');
    wrap(favorites, 'deleteOne');
    return { arrived: () => arrived };
  }

  const storedPairs = async () =>
    (await favorites.collection.find({}).toArray())
      .map((row) => `${String(row.user_id)}:${String(row.offer_id)}`)
      .sort();

  it('two members toggle the same offer at once: each ends with exactly one row of their own', async () => {
    const barrier = holdAtTheWrite(2);

    const [first, second] = await Promise.all([
      service.favoriteOfferByUser(MEMBER, OFFER_ID),
      service.favoriteOfferByUser(OTHER, OFFER_ID),
    ]);

    expect(barrier.arrived()).toBe(2);
    expect(first).toMatchObject({ user_id: MEMBER, offer_id: OFFER_ID });
    expect(second).toMatchObject({ user_id: OTHER, offer_id: OFFER_ID });
    expect(await storedPairs()).toEqual(
      [`${MEMBER}:${OFFER_ID}`, `${OTHER}:${OFFER_ID}`].sort(),
    );
  });

  it("one member removes a favorite while another adds one for the same offer: exactly one row is left, the adder's", async () => {
    await favorites.collection.insertOne({
      user_id: new Types.ObjectId(MEMBER),
      offer_id: new Types.ObjectId(OFFER_ID),
    });
    const barrier = holdAtTheWrite(2);

    const [removed, added] = await Promise.all([
      service.favoriteOfferByUser(MEMBER, OFFER_ID),
      service.favoriteOfferByUser(OTHER, OFFER_ID),
    ]);

    expect(barrier.arrived()).toBe(2);
    expect(removed).toBeNull();
    expect(added).toMatchObject({ user_id: OTHER, offer_id: OFFER_ID });
    expect(await storedPairs()).toEqual([`${OTHER}:${OFFER_ID}`]);
  });

  it('the same member toggling twice at once from no favorite stores the favorite twice: the index is not unique, and the move adds no guard', async () => {
    const barrier = holdAtTheWrite(2);

    const [first, second] = await Promise.all([
      service.favoriteOfferByUser(MEMBER, OFFER_ID),
      service.favoriteOfferByUser(MEMBER, OFFER_ID),
    ]);

    expect(barrier.arrived()).toBe(2);
    // Both answered the row they stored, and the two rows are distinct.
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect((first as { _id: string })._id).not.toBe(
      (second as { _id: string })._id,
    );
    expect(await storedPairs()).toEqual([
      `${MEMBER}:${OFFER_ID}`,
      `${MEMBER}:${OFFER_ID}`,
    ]);
  });

  it('the same member toggling twice at once with the favorite stored removes it twice: the second removal finds nothing, neither call fails and no row is left', async () => {
    await favorites.collection.insertOne({
      user_id: new Types.ObjectId(MEMBER),
      offer_id: new Types.ObjectId(OFFER_ID),
    });
    const barrier = holdAtTheWrite(2);

    const answers = await Promise.all([
      service.favoriteOfferByUser(MEMBER, OFFER_ID),
      service.favoriteOfferByUser(MEMBER, OFFER_ID),
    ]);

    expect(barrier.arrived()).toBe(2);
    expect(answers).toEqual([null, null]);
    expect(await storedPairs()).toEqual([]);
  });

  it('toggling twice one after the other from no favorite stores one row and then removes it: the read keeps the pair single when calls do not overlap', async () => {
    const first = await service.favoriteOfferByUser(MEMBER, OFFER_ID);
    expect(first).not.toBeNull();
    expect(await storedPairs()).toEqual([`${MEMBER}:${OFFER_ID}`]);

    await expect(
      service.favoriteOfferByUser(MEMBER, OFFER_ID),
    ).resolves.toBeNull();
    expect(await storedPairs()).toEqual([]);
  });
});
