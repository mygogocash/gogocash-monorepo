import mongoose from 'mongoose';

import { checkAdminV2PartnerCurrencyAccept } from '@gogocash/contracts';
import {
  type HeldCapCurrency,
  planCapCurrencyWrite,
  settleCapCurrency,
} from 'src/affiliate/cap-currency-guard';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { writePartnerCurrencyAccept } from './offer-partner-currency-accept';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import type { AffiliateCataloguePort } from 'src/affiliate/affiliate-catalogue.port';

/**
 * #6398 Part 7a: the helpers make their store calls through the catalogue
 * port. This spec builds the real MongoDB adapter on its own model doubles,
 * so every call it pins still reaches the double as before.
 */
const catalogueOf = (offers: unknown): AffiliateCataloguePort =>
  new MongoAffiliateCatalogueAdapter(offers as never, {} as never);

/**
 * #5438 slice 3 against a REAL Mongo: the partner sync's guard records the
 * partner currency it keeps out on the program, and the program page's
 * accept saves that currency and the caps typed again in one write. The
 * unit specs fake the store, so only this suite shows that the Offer schema
 * keeps the record, that the accept's filter on the record and the stored
 * currency misses when a sync moved either, that `$unset` clears it, and
 * that the next sync then holds nothing. Skipped unless QA_LOCAL_MONGO_URI
 * (or MONGO_URI) is a loopback URI; runs in its own database, dropped in
 * afterAll. Run it with `npm run test:mongo -w gogocash-api --
 * src/admin/offer-partner-currency-accept.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

suite('Partner currency accept on a real Mongo (#5438 slice 3)', () => {
  jest.setTimeout(60_000);

  const database = `partner_currency_accept_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let offerModel: mongoose.Model<Offer>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoUri, { autoIndex: false, autoCreate: false })
      .asPromise();
    offerModel = connection.model<Offer>(Offer.name, OfferSchema);
    await offerModel.createCollection();
    await offerModel.init();
  });

  afterAll(async () => {
    await connection?.db?.dropDatabase();
    await connection?.close();
  });

  beforeEach(async () => {
    await offerModel.deleteMany({});
  });

  /** A capped THB program, and a guarded sync run with the partner on `partner`. */
  async function heldProgram(id: number, partner = 'VND') {
    await offerModel.collection.insertOne({
      source: 'involve',
      offer_id: id,
      offer_name: `Program ${id}`,
      currency: 'THB',
      max_cap: 500,
      upsize_max_cap: 300,
    });
    return syncRun(id, partner);
  }

  async function syncRun(
    id: number,
    partner: string,
    mode: 'on' | 'dry-run' | 'off' = 'on',
  ) {
    const before = (await offerModel
      .findOne({ offer_id: id })
      .lean()) as unknown as Record<string, unknown>;
    const held: HeldCapCurrency[] = [];
    await settleCapCurrency(
      catalogueOf(offerModel),
      planCapCurrencyWrite(mode, before, { currency: partner }),
      before,
      held,
    );
    return held;
  }

  async function program(id: number) {
    return (await offerModel
      .findOne({ offer_id: id })
      .lean()) as unknown as Record<string, unknown>;
  }

  async function accept(id: number, body: Record<string, unknown>) {
    const stored = await program(id);
    const check = checkAdminV2PartnerCurrencyAccept({
      program: stored,
      body,
      guardOn: true,
    });
    if (check.ok === false) throw new Error(check.message);
    return writePartnerCurrencyAccept(offerModel, {
      programId: stored._id,
      storedCurrency: stored.currency,
      storedCaps: {
        max_cap: stored.max_cap,
        upsize_max_cap: stored.upsize_max_cap,
      },
      held: check.held,
      write: check.write,
    });
  }

  it('saves the held currency and the caps typed again in one write, and the next sync holds nothing', async () => {
    expect(await heldProgram(54381)).toHaveLength(1);

    await accept(54381, { currency: 'vnd', max_cap: 15, upsize_max_cap: 0 });

    const after = await program(54381);
    expect(after).toMatchObject({
      currency: 'VND',
      max_cap: 15,
      upsize_max_cap: 0,
    });
    expect(after).not.toHaveProperty('partner_currency_held');
    // The partner still sends VND: no switch now, nothing held or recorded.
    expect(await syncRun(54381, 'VND')).toEqual([]);
    expect(await program(54381)).not.toHaveProperty('partner_currency_held');
  });

  it('saves nothing when the partner moved to another currency after the page read the program', async () => {
    await heldProgram(54382);
    const stored = await program(54382);
    const check = checkAdminV2PartnerCurrencyAccept({
      program: stored,
      body: { currency: 'VND', max_cap: 15, upsize_max_cap: 9 },
      guardOn: true,
    });
    if (check.ok === false) throw new Error(check.message);
    // A sync records USD between the check and the write.
    expect(await syncRun(54382, 'USD')).toHaveLength(1);

    await expect(
      writePartnerCurrencyAccept(offerModel, {
        programId: stored._id,
        storedCurrency: stored.currency,
        storedCaps: {
          max_cap: stored.max_cap,
          upsize_max_cap: stored.upsize_max_cap,
        },
        held: check.held,
        write: check.write,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(await program(54382)).toMatchObject({
      currency: 'THB',
      max_cap: 500,
      partner_currency_held: { currency: 'USD', kept: 'THB' },
    });
  });

  it('saves nothing when the program took another currency after the page read it', async () => {
    await heldProgram(54383);
    const stored = await program(54383);
    const check = checkAdminV2PartnerCurrencyAccept({
      program: stored,
      body: { currency: 'VND', max_cap: 15, upsize_max_cap: 9 },
      guardOn: true,
    });
    if (check.ok === false) throw new Error(check.message);
    await offerModel.updateOne(
      { offer_id: 54383 },
      { $set: { currency: 'MYR' } },
    );

    await expect(
      writePartnerCurrencyAccept(offerModel, {
        programId: stored._id,
        storedCurrency: stored.currency,
        storedCaps: {
          max_cap: stored.max_cap,
          upsize_max_cap: stored.upsize_max_cap,
        },
        held: check.held,
        write: check.write,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(await program(54383)).toMatchObject({
      currency: 'MYR',
      max_cap: 500,
    });
  });

  it('saves the caps currency with the caps, so a later sync reads 15 as USD (review round 1, M1 and M2)', async () => {
    await heldProgram(54385);

    await accept(54385, { currency: 'VND', max_cap: 15, upsize_max_cap: 9 });

    expect(await program(54385)).toMatchObject({
      currency: 'VND',
      cap_currency: 'USD',
      max_cap: 15,
    });
  });

  it('saves nothing when a cap was saved after the page read the program (review round 1, L5)', async () => {
    await offerModel.collection.insertOne({
      source: 'involve',
      offer_id: 54386,
      offer_name: 'Program 54386',
      currency: 'THB',
      max_cap: 500,
    });
    await syncRun(54386, 'VND');
    const stored = await program(54386);
    const check = checkAdminV2PartnerCurrencyAccept({
      program: stored,
      body: { currency: 'VND', max_cap: 15 },
      guardOn: true,
    });
    if (check.ok === false) throw new Error(check.message);
    // Another admin adds an upsize Max cap, typed in THB, in between.
    await offerModel.updateOne(
      { offer_id: 54386 },
      { $set: { upsize_max_cap: 300 } },
    );

    await expect(
      writePartnerCurrencyAccept(offerModel, {
        programId: stored._id,
        storedCurrency: stored.currency,
        storedCaps: {
          max_cap: stored.max_cap,
          upsize_max_cap: stored.upsize_max_cap,
        },
        held: check.held,
        write: check.write,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(await program(54386)).toMatchObject({
      currency: 'THB',
      upsize_max_cap: 300,
    });
  });

  it.each(['off', 'dry-run'] as const)(
    'a %s sync that writes the currency clears the record, so nothing stale is offered (review round 1, M1)',
    async (mode) => {
      const id = mode === 'off' ? 54387 : 54388;
      await heldProgram(id);

      await syncRun(id, 'THB', mode);

      expect(await program(id)).not.toHaveProperty('partner_currency_held');
    },
  );

  it('the guard clears the record when the partner goes back to THB, so there is nothing left to accept', async () => {
    await heldProgram(54384);

    expect(await syncRun(54384, 'THB')).toEqual([]);

    const after = await program(54384);
    expect(after).not.toHaveProperty('partner_currency_held');
    expect(
      checkAdminV2PartnerCurrencyAccept({
        program: after,
        body: { currency: 'VND', max_cap: 15, upsize_max_cap: 9 },
        guardOn: true,
      }),
    ).toMatchObject({ ok: false, status: 409 });
  });
});
