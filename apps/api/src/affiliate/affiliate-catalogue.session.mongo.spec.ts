import mongoose, { type Connection, type Model } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  planCapCurrencyWrite,
  settleCapCurrency,
  type HeldCapCurrency,
} from './cap-currency-guard';
import {
  hideProgrammesMissingFromFeed,
  catalogueSyncActor,
} from './catalogue-visibility';
import { unavailableAffiliateSyncPatch } from './affiliate-commercial-sync';

/**
 * #6398 Part 7a: a session the Involve sync hands in reaches hide and settle
 * writes on a real replica set.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const suite = baseMongoUri ? describe : describe.skip;

suite('affiliate catalogue session handed in (#6398 Part 7a)', () => {
  jest.setTimeout(60_000);
  const database = `affiliate_session_p7a_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let offers: Model<Offer>;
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
    await offers.createCollection();
  });

  afterAll(async () => {
    await connection?.db?.dropDatabase();
    await connection?.close();
  });

  it('hide sweep updateMany carries the caller session', async () => {
    if (!transactions) return;
    const oid = new mongoose.Types.ObjectId('65e1000000000000000000f1');
    await offers.create({
      _id: oid,
      source: 'optimise',
      offer_id: 88000,
      merchant_id: 880000,
      offer_name: 'Session hide',
      partner_availability: 'available',
      status: 'approved',
      disabled: false,
    });
    const session = await connection.startSession();
    try {
      await session.withTransaction(async () => {
        await hideProgrammesMissingFromFeed({
          offerModel: offers,
          filter: { source: 'optimise', offer_id: { $nin: [88099] } },
          patch: unavailableAffiliateSyncPatch(),
          actor: catalogueSyncActor('optimise'),
          now: new Date('2026-11-22T05:30:00.000Z'),
          session,
        });
      });
    } finally {
      await session.endSession();
    }
    const row = await offers.findById(oid).lean();
    expect(row?.partner_availability).toBe('unavailable');
  });

  it('settleCapCurrency updateOne carries the caller session', async () => {
    if (!transactions) return;
    const oid = new mongoose.Types.ObjectId('65e1000000000000000000f2');
    await offers.create({
      _id: oid,
      source: 'involve',
      offer_id: 88002,
      merchant_id: 880020,
      offer_name: 'Session cap',
      currency: 'THB',
      max_cap: 0,
      upsize_max_cap: 0,
    });
    const before = (await offers.findById(oid).lean()) as unknown as Record<
      string,
      unknown
    >;
    const plan = planCapCurrencyWrite('on', before, { currency: 'VND' });
    const held: HeldCapCurrency[] = [];
    const session = await connection.startSession();
    try {
      await session.withTransaction(async () => {
        await settleCapCurrency(offers, plan, before, held, session);
      });
    } finally {
      await session.endSession();
    }
    const after = await offers.findById(oid).lean();
    expect(after?.currency).toBe('VND');
  });
});
