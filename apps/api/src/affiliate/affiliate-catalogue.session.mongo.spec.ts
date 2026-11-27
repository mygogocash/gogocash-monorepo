import mongoose, {
  type ClientSession,
  type Connection,
  type Model,
} from 'mongoose';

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
import { MongoAffiliateCatalogueAdapter } from './affiliate-catalogue.mongo.adapter';
import type { PartnerFeedBaseline } from './schemas/partner-feed-baseline.schema';

/**
 * #6398 Part 7a: a session the Involve sync hands in reaches the hide and
 * settle writes on a real replica set. Each case runs the helper inside a
 * transaction that it then aborts, and reads the row back unchanged: a write
 * sent without the session would commit on its own and survive the abort
 * (#6896 review L1).
 */
const ROLLBACK = 'force rollback';

async function abortAfter(
  connection: Connection,
  work: (session: ClientSession) => Promise<void>,
): Promise<void> {
  const session = await connection.startSession();
  try {
    await session.withTransaction(async () => {
      await work(session);
      throw new Error(ROLLBACK);
    });
  } catch (error) {
    if (!(error instanceof Error) || error.message !== ROLLBACK) throw error;
  } finally {
    await session.endSession();
  }
}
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

  const catalogue = () =>
    new MongoAffiliateCatalogueAdapter(
      offers,
      {} as Model<PartnerFeedBaseline>,
    );

  it('the hide sweep writes nothing outside an aborted caller session', async () => {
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
    const stored = await offers.findById(oid).lean();
    let hidden: unknown[] = [];
    await abortAfter(connection, async (session) => {
      hidden = await hideProgrammesMissingFromFeed({
        catalogue: catalogue(),
        filter: { source: 'optimise', offer_id: { $nin: [88099] } },
        patch: unavailableAffiliateSyncPatch(),
        actor: catalogueSyncActor('optimise'),
        now: new Date('2026-11-22T05:30:00.000Z'),
        session,
      });
    });
    // The sweep ran and found the row, then the abort took all three writes.
    expect(hidden).toHaveLength(1);
    expect(await offers.findById(oid).lean()).toEqual(stored);
  });

  it('settleCapCurrency writes nothing outside an aborted caller session', async () => {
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
    let patch: Record<string, unknown> = {};
    await abortAfter(connection, async (session) => {
      patch = await settleCapCurrency(catalogue(), plan, before, held, session);
    });
    // The guarded write matched inside the transaction, then the abort took it.
    expect(patch).toEqual({ currency: 'VND' });
    expect(await offers.findById(oid).lean()).toEqual(before);
  });
});
