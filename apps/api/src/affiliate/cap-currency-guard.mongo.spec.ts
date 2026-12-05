import mongoose from 'mongoose';

import { InvolveService } from 'src/involve/involve.service';
import { MongoInvolveStorageIndexAdapter } from 'src/involve/involve-storage-index.mongo.adapter';
import { MongoInvolveClickWriteAdapter } from 'src/involve/involve-click-write.mongo.adapter';
import { MongoInvolveReadAdapter } from 'src/involve/involve-read.mongo.adapter';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import {
  type HeldCapCurrency,
  planCapCurrencyWrite,
  reportHeldCapCurrencies,
  settleCapCurrency,
  withCapCurrencyPlan,
} from './cap-currency-guard';
import { MongoAffiliateCatalogueAdapter } from './affiliate-catalogue.mongo.adapter';
import { MongoInvolveMintReservationAdapter } from 'src/involve/involve-mint-reservation.mongo.adapter';
import { MongoInvolveCatalogueSyncAdapter } from 'src/involve/involve-catalogue-sync.mongo.adapter';
import type { AffiliateCataloguePort } from './affiliate-catalogue.port';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * #6398 Part 7a: the helpers make their store calls through the catalogue
 * port. This spec builds the real MongoDB adapter on its own model doubles,
 * so every call it pins still reaches the double as before.
 */
const catalogueOf = (offers: unknown): AffiliateCataloguePort =>
  new MongoAffiliateCatalogueAdapter(offers as never, {} as never);

/**
 * #5438 against a REAL Mongo. The unit specs fake the store, so only this
 * suite shows that the compare-and-set's `{ $not: { $gt: 0 } }` reads a cap
 * the way the guard means it (missing, null, 0 and below are no cap; any
 * number above 0 is one), that the Offer schema keeps the currency it writes,
 * and that the Involve sync, on its transactional path when the server is a
 * replica set, leaves a capped program in its currency. Skipped unless
 * QA_LOCAL_MONGO_URI (or MONGO_URI) is a loopback URI; runs in its own
 * database, dropped in afterAll. Run it with `npm run test:mongo -w
 * gogocash-api -- src/affiliate/cap-currency-guard.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

suite('Partner currency guard on a real Mongo (#5438)', () => {
  jest.setTimeout(60_000);

  const database = `cap_currency_guard_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let offerModel: mongoose.Model<Offer>;
  let transactions = false;
  const OLD = { ...process.env };

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoUri, { autoIndex: false, autoCreate: false })
      .asPromise();
    const hello = await connection.db!.admin().command({ hello: 1 });
    transactions = Boolean(hello.setName);
    offerModel = connection.model<Offer>(Offer.name, OfferSchema);
    await offerModel.createCollection();
    await offerModel.init();
  });

  afterAll(async () => {
    process.env = { ...OLD };
    await connection?.db?.dropDatabase();
    await connection?.close();
  });

  beforeEach(async () => {
    await offerModel.deleteMany({});
  });

  async function storeProgram(id: number, caps: Record<string, unknown>) {
    // Raw insert, so a cap Mongoose would cast or drop is stored as given.
    await offerModel.collection.insertOne({
      source: 'involve',
      offer_id: id,
      merchant_id: id * 10,
      offer_name: `Program ${id}`,
      currency: 'THB',
      status: 'approved',
      disabled: false,
      ...caps,
    });
    return offerModel.findOne({ offer_id: id }).lean();
  }

  it.each([
    ['no cap fields', {}, 'VND'],
    ['both caps null', { max_cap: null, upsize_max_cap: null }, 'VND'],
    ['both caps 0', { max_cap: 0, upsize_max_cap: 0 }, 'VND'],
    ['a negative cap', { max_cap: -1 }, 'VND'],
    ['a cap stored as text', { max_cap: '500' }, 'VND'],
    ['a Max cap of 0.01', { max_cap: 0.01 }, 'THB'],
    ['an upsize Max cap alone', { max_cap: 0, upsize_max_cap: 300 }, 'THB'],
    ['both caps', { max_cap: 500, upsize_max_cap: 300 }, 'THB'],
  ])(
    'with %s (%j), the compare-and-set leaves the program in %s',
    async (_label, caps, expected) => {
      const before = (await storeProgram(5450, caps)) as unknown as Record<
        string,
        unknown
      >;
      const plan = planCapCurrencyWrite('on', before, { currency: 'VND' });
      const held: HeldCapCurrency[] = [];

      await settleCapCurrency(catalogueOf(offerModel), plan, before, held);

      const after = await offerModel.findOne({ offer_id: 5450 }).lean();
      expect(after?.currency).toBe(expected);
      expect(held).toHaveLength(expected === 'THB' ? 1 : 0);
    },
  );

  it('keeps the currency when an admin saves a cap after the sync read the program', async () => {
    const before = (await storeProgram(5451, {})) as unknown as Record<
      string,
      unknown
    >;
    const plan = planCapCurrencyWrite('on', before, { currency: 'VND' });
    // The admin's save lands between the sync's read and its write.
    await offerModel.updateOne({ offer_id: 5451 }, { $set: { max_cap: 500 } });
    const held: HeldCapCurrency[] = [];

    await settleCapCurrency(catalogueOf(offerModel), plan, before, held);

    const after = await offerModel.findOne({ offer_id: 5451 }).lean();
    expect(after?.currency).toBe('THB');
    expect(held).toEqual([expect.objectContaining({ mode: 'on' })]);
  });

  it('dry-run records the currency the caps were typed in, once, while it saves the partner currency (#5438 slice 2, review M1)', async () => {
    const before = (await storeProgram(5458, {
      max_cap: 500,
    })) as unknown as Record<string, unknown>;
    const plan = planCapCurrencyWrite('dry-run', before, { currency: 'VND' });
    // The sync's own write saves the partner currency in dry-run.
    await offerModel.updateOne({ offer_id: 5458 }, { $set: plan.$set });
    await settleCapCurrency(catalogueOf(offerModel), plan, before, []);

    const moved = await offerModel.findOne({ offer_id: 5458 }).lean();
    expect(moved).toMatchObject({ currency: 'VND', cap_currency: 'THB' });

    // The partner goes on to USD: still a switch from the caps' THB, and
    // the record stays THB, never USD.
    const again = moved as unknown as Record<string, unknown>;
    const next = planCapCurrencyWrite('dry-run', again, { currency: 'USD' });
    expect(next.wouldHold).toMatchObject({ capCurrency: 'THB' });
    await settleCapCurrency(catalogueOf(offerModel), next, again, []);
    expect(
      (await offerModel.findOne({ offer_id: 5458 }).lean())?.cap_currency,
    ).toBe('THB');

    // Review round 2, N4: the next run, the partner still on VND, is no new
    // change: nothing is reported.
    const repeat: HeldCapCurrency[] = [];
    await settleCapCurrency(
      catalogueOf(offerModel),
      planCapCurrencyWrite('dry-run', again, { currency: 'VND' }),
      again,
      repeat,
    );
    expect(repeat).toEqual([]);

    // And back to THB: no switch any more.
    expect(
      planCapCurrencyWrite('on', again, { currency: 'THB' }).guarded,
    ).toBeNull();
  });

  it('the compare-and-set that saves the partner currency on an uncapped program clears a recorded caps currency', async () => {
    const before = (await storeProgram(5459, {
      max_cap: 0,
      cap_currency: 'THB',
    })) as unknown as Record<string, unknown>;
    const plan = planCapCurrencyWrite('on', before, { currency: 'VND' });

    await settleCapCurrency(catalogueOf(offerModel), plan, before, []);

    const after = await offerModel.findOne({ offer_id: 5459 }).lean();
    expect(after?.currency).toBe('VND');
    expect(after).not.toHaveProperty('cap_currency');
  });

  it('the upsert keeps a stored program in its currency, and seeds the partner currency on a program it inserts', async () => {
    const before = (await storeProgram(5454, {
      max_cap: 500,
    })) as unknown as Record<string, unknown>;
    const update = {
      $set: { currency: 'VND', commissions: [{ Commission: '7%' }] },
      $setOnInsert: { merchant_id: 54540, offer_name: 'Program 5454' },
    };
    const plan = planCapCurrencyWrite('on', before, update.$set);
    const filter = { source: 'involve' as const, offer_id: 5454 };

    await offerModel.updateOne(filter, withCapCurrencyPlan(update, plan), {
      upsert: true,
    });
    const stored = await offerModel.findOne(filter).lean();
    expect(stored?.currency).toBe('THB');
    expect(stored?.commissions).toEqual([{ Commission: '7%' }]);

    // Deleted since the guard read it: the upsert inserts it again.
    await offerModel.deleteOne(filter);
    await offerModel.updateOne(filter, withCapCurrencyPlan(update, plan), {
      upsert: true,
    });
    const inserted = await offerModel.findOne(filter).lean();
    expect(inserted?.currency).toBe('VND');
  });

  it('records the held currency once: a second run reports nothing, and a partner back on THB clears it (#5438 slice 3)', async () => {
    const before = (await storeProgram(5455, {
      max_cap: 500,
    })) as unknown as Record<string, unknown>;
    const plan = planCapCurrencyWrite('on', before, { currency: 'VND' });

    const first: HeldCapCurrency[] = [];
    await settleCapCurrency(catalogueOf(offerModel), plan, before, first);
    const recorded = await offerModel.findOne({ offer_id: 5455 }).lean();
    expect(recorded?.currency).toBe('THB');
    expect(recorded?.partner_currency_held).toEqual({
      currency: 'VND',
      kept: 'THB',
      since: expect.any(Date),
    });
    expect(first).toHaveLength(1);
    // The run's report went out (review round 1, L7: only then is it marked).
    await reportHeldCapCurrencies(undefined, undefined, {
      source: 'involve',
      actor: { type: 'system', id: 'test', label: 'test' },
      held: first,
      now: new Date(),
      catalogue: catalogueOf(offerModel),
    });
    const reported = await offerModel.findOne({ offer_id: 5455 }).lean();
    expect(reported?.partner_currency_held).toMatchObject({
      reported_at: expect.any(Date),
    });

    const againBefore = reported as unknown as Record<string, unknown>;
    const second: HeldCapCurrency[] = [];
    await settleCapCurrency(
      catalogueOf(offerModel),
      planCapCurrencyWrite('on', againBefore, { currency: 'VND' }),
      againBefore,
      second,
    );
    expect(second).toEqual([]);
    const same = await offerModel.findOne({ offer_id: 5455 }).lean();
    expect(same?.partner_currency_held).toEqual(
      reported?.partner_currency_held,
    );

    // The partner moves on to another currency the caps count as USD: a new
    // change, so it is recorded and reported again.
    const third: HeldCapCurrency[] = [];
    await settleCapCurrency(
      catalogueOf(offerModel),
      planCapCurrencyWrite('on', againBefore, { currency: 'USD' }),
      againBefore,
      third,
    );
    expect(third).toHaveLength(1);

    // The partner is back on THB: nothing is held any more.
    const backBefore = (await offerModel
      .findOne({ offer_id: 5455 })
      .lean()) as unknown as Record<string, unknown>;
    await settleCapCurrency(
      catalogueOf(offerModel),
      planCapCurrencyWrite('on', backBefore, { currency: 'THB' }),
      backBefore,
      [],
    );
    const cleared = await offerModel.findOne({ offer_id: 5455 }).lean();
    expect(cleared).not.toHaveProperty('partner_currency_held');
    expect(cleared?.currency).toBe('THB');
  });

  it('round 3, L1 and L2: one entry per run for a program met twice, and a failed email is owed until a later run sends it, with no second entry', async () => {
    await storeProgram(5460, { max_cap: 500 });
    const read = async () =>
      (await offerModel
        .findOne({ offer_id: 5460 })
        .lean()) as unknown as Record<string, unknown>;
    const run = async (status: string) => {
      const held: HeldCapCurrency[] = [];
      // Two feed rows for the same program in one run.
      for (let row = 0; row < 2; row += 1) {
        const before = await read();
        await settleCapCurrency(
          catalogueOf(offerModel),
          planCapCurrencyWrite('on', before, { currency: 'VND' }),
          before,
          held,
        );
      }
      const append = jest.fn().mockResolvedValue(undefined);
      await reportHeldCapCurrencies(
        { append },
        { dispatch: jest.fn().mockResolvedValue({ status }) } as never,
        {
          source: 'involve',
          actor: { type: 'system', id: 'test', label: 'test' },
          held,
          now: new Date(),
          catalogue: catalogueOf(offerModel),
        },
      );
      return { held, append };
    };

    const failed = await run('failed');
    expect(failed.held).toHaveLength(1);
    expect(failed.append).toHaveBeenCalledTimes(1);
    expect((await read()).partner_currency_held).toMatchObject({
      entry_at: expect.any(Date),
    });
    expect((await read()).partner_currency_held).not.toHaveProperty(
      'reported_at',
    );

    const sameDay = await run('skipped_duplicate');
    expect(sameDay.held).toHaveLength(1);
    expect(sameDay.append).not.toHaveBeenCalled();
    expect((await read()).partner_currency_held).not.toHaveProperty(
      'reported_at',
    );

    const nextDay = await run('sent');
    expect(nextDay.append).not.toHaveBeenCalled();
    expect((await read()).partner_currency_held).toMatchObject({
      reported_at: expect.any(Date),
    });
    expect((await run('sent')).held).toEqual([]);
  });

  it('records nothing for a program whose currency moved after the sync read it (#5438 slice 3)', async () => {
    const before = (await storeProgram(5456, {
      max_cap: 500,
    })) as unknown as Record<string, unknown>;
    const plan = planCapCurrencyWrite('on', before, { currency: 'VND' });
    // An admin accepts another currency between the read and the record.
    await offerModel.updateOne(
      { offer_id: 5456 },
      { $set: { currency: 'USD' } },
    );
    const held: HeldCapCurrency[] = [];

    await settleCapCurrency(catalogueOf(offerModel), plan, before, held);

    const after = await offerModel.findOne({ offer_id: 5456 }).lean();
    expect(after).not.toHaveProperty('partner_currency_held');
    expect(held).toEqual([]);
  });

  it('records the held currency on a program stored with no currency (#5438 slice 3)', async () => {
    await offerModel.collection.insertOne({
      source: 'involve',
      offer_id: 5457,
      offer_name: 'Program 5457',
      max_cap: 500,
    });
    const before = (await offerModel
      .findOne({ offer_id: 5457 })
      .lean()) as unknown as Record<string, unknown>;
    const held: HeldCapCurrency[] = [];

    await settleCapCurrency(
      catalogueOf(offerModel),
      planCapCurrencyWrite('on', before, { currency: 'VND' }),
      before,
      held,
    );

    const after = await offerModel.findOne({ offer_id: 5457 }).lean();
    expect(after?.partner_currency_held).toMatchObject({
      currency: 'VND',
      kept: '',
    });
    expect(held).toHaveLength(1);
  });

  it('the Involve sync keeps a capped program in THB and moves an uncapped one', async () => {
    process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED = '1';
    process.env.TRACKING_LIVENESS_PROBES_ENABLED = 'false';
    delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
    await storeProgram(5452, { max_cap: 500 });
    await storeProgram(5453, { max_cap: 0 });
    const appended: Array<Record<string, unknown>> = [];
    const dispatched: Array<Record<string, unknown>> = [];
    const categoryIntegrity = {
      withNormalWrite: ({
        legacy,
        enforced,
      }: {
        legacy: () => Promise<unknown>;
        enforced: () => Promise<unknown>;
      }) => (transactions ? enforced() : legacy()),
      withIntegrityMutationWithTx: (
        run: (tx: TransactionToken) => Promise<unknown>,
      ) => new MongoTransactionAdapter(connection).run(run),
    };
    const service = new InvolveService(
      { get: jest.fn(), set: jest.fn() } as never,
      offerModel as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      categoryIntegrity as never,
      new MongoInvolveStorageIndexAdapter(offerModel as never, {} as never),
      new MongoInvolveReadAdapter(
        offerModel as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      ),
      new MongoUserReadAdapter({} as never),
      new MongoInvolveClickWriteAdapter(
        offerModel as never,
        {} as never,
        {} as never,
      ),
      new MongoAffiliateCatalogueAdapter(offerModel as never, {} as never),
      new MongoInvolveMintReservationAdapter({} as never),
      new MongoInvolveCatalogueSyncAdapter(offerModel as never, {} as never),
      {
        dispatch: async (input: Record<string, unknown>) => {
          dispatched.push(input);
          return { status: 'sent' };
        },
      } as never,
      undefined,
      {
        append: async (entry: Record<string, unknown>) => {
          appended.push(entry);
        },
      } as never,
    );
    jest.spyOn(service, 'getOfferAll').mockResolvedValue({
      data: {
        data: [5452, 5453].map((id) => ({
          offer_id: id,
          merchant_id: id * 10,
          offer_name: `Program ${id}`,
          currency: 'VND',
          commissions: [{ Commission: '6%' }],
        })),
        nextPage: null,
      },
    } as never);

    await service.findAll();

    const capped = await offerModel.findOne({ offer_id: 5452 }).lean();
    const uncapped = await offerModel.findOne({ offer_id: 5453 }).lean();
    expect(capped?.currency).toBe('THB');
    expect(capped?.commissions).toEqual([{ Commission: '6%' }]);
    expect(capped?.max_cap).toBe(500);
    expect(uncapped?.currency).toBe('VND');
    expect(uncapped?.commissions).toEqual([{ Commission: '6%' }]);
    expect(
      appended.filter((e) => e.action === 'offer.partner_sync.currency_held'),
    ).toEqual([expect.objectContaining({ entity_id: String(capped?._id) })]);
    expect(
      dispatched.filter(
        (d) => d.event === 'ops.affiliate.partner_currency_held',
      ),
    ).toHaveLength(1);

    // #5438 slice 3: the next run sees the same change already recorded, so
    // it writes no second entry and sends no second email.
    await service.findAll();
    expect(
      appended.filter((e) => e.action === 'offer.partner_sync.currency_held'),
    ).toHaveLength(1);
    expect(
      dispatched.filter(
        (d) => d.event === 'ops.affiliate.partner_currency_held',
      ),
    ).toHaveLength(1);
    expect(
      (await offerModel.findOne({ offer_id: 5452 }).lean())
        ?.partner_currency_held,
    ).toMatchObject({ currency: 'VND', kept: 'THB' });
  });

  describe('each change is written and emailed once, also when a write fails (review round 3, L1; reviewer probes S1 to S4)', () => {
    // An ops-alert fake that keeps its ledger as OpsAlertService does: one
    // claim per occurrence id, a failed send keeps its claim, a repeat is
    // skipped_duplicate.
    function world() {
      const ledger = new Set<string>();
      const sends: Array<{ vars: Record<string, string> }> = [];
      const entries: Array<{ entity_id?: string }> = [];
      const fail = { nextSend: false, append: false };
      return {
        sends,
        entries,
        fail,
        activity: {
          append: async (entry: { entity_id?: string }) => {
            if (fail.append) throw new Error('activity down');
            entries.push(entry);
          },
        },
        opsAlerts: {
          dispatch: async (input: {
            occurrenceId: string;
            vars: Record<string, string>;
          }) => {
            if (ledger.has(input.occurrenceId)) {
              return { status: 'skipped_duplicate' };
            }
            ledger.add(input.occurrenceId);
            if (fail.nextSend) {
              fail.nextSend = false;
              return { status: 'failed' };
            }
            sends.push(input);
            return { status: 'sent' };
          },
        },
      };
    }

    const DAY1 = new Date('2026-11-06T03:00:00.000Z');
    const DAY1_LATER = new Date('2026-11-06T09:00:00.000Z');
    const DAY2 = new Date('2026-11-07T03:00:00.000Z');

    async function run(
      w: ReturnType<typeof world>,
      ids: number[],
      now: Date,
      offers: unknown = offerModel,
    ) {
      const held: HeldCapCurrency[] = [];
      for (const id of ids) {
        const before = (await offerModel
          .findOne({ offer_id: id })
          .lean()) as unknown as Record<string, unknown>;
        await settleCapCurrency(
          catalogueOf(offerModel),
          planCapCurrencyWrite('on', before, { currency: 'VND' }),
          before,
          held,
        );
      }
      await reportHeldCapCurrencies(w.activity, w.opsAlerts as never, {
        source: 'involve',
        actor: { type: 'system', id: 'test', label: 'test' },
        held,
        now,
        catalogue: catalogueOf(offers as never),
      });
      return held;
    }

    const record = async (id: number) =>
      (
        (await offerModel.findOne({ offer_id: id }).lean()) as unknown as {
          partner_currency_held?: Record<string, unknown>;
        }
      ).partner_currency_held;

    it('S1: a failed send is owed; a same-day retry sends nothing and adds no entry; the next day sends it once', async () => {
      await storeProgram(8001, { max_cap: 500 });
      const w = world();
      w.fail.nextSend = true;
      await run(w, [8001], DAY1);
      expect(await record(8001)).toHaveProperty('entry_at');
      expect(await record(8001)).not.toHaveProperty('reported_at');
      await run(w, [8001], DAY1_LATER);
      expect(w.sends).toHaveLength(0);
      await run(w, [8001], DAY2);
      expect(w.sends).toHaveLength(1);
      expect(await record(8001)).toHaveProperty('reported_at');
      await run(w, [8001], DAY2);
      expect(w.sends).toHaveLength(1);
      expect(w.entries).toHaveLength(1);
    });

    it('S2 (L1 a): an entry that failed while the email went out is written by the next run, and the change is never emailed again', async () => {
      await storeProgram(8002, { max_cap: 500 });
      const w = world();
      w.fail.append = true;
      await run(w, [8002], DAY1);
      expect(w.sends).toHaveLength(1);
      expect(await record(8002)).toHaveProperty('reported_at');
      expect(await record(8002)).not.toHaveProperty('entry_at');
      w.fail.append = false;
      await run(w, [8002], DAY1_LATER);
      expect(w.entries).toHaveLength(1);
      expect(await record(8002)).toHaveProperty('entry_at');
      await run(w, [8002], DAY2);
      expect(w.sends).toHaveLength(1);
      expect(w.entries).toHaveLength(1);
    });

    it('S3 (L1 b): a mark that cannot be saved sends nothing, so a later run with another change emails and writes each change once', async () => {
      await storeProgram(8003, { max_cap: 500 });
      await storeProgram(8004, { max_cap: 500 });
      const w = world();
      const failingMarks = {
        updateOne: async () => {
          throw new Error('mark failed');
        },
      };
      await run(w, [8003], DAY1, failingMarks);
      expect(w.sends).toHaveLength(0);
      expect(w.entries).toHaveLength(0);
      await run(w, [8003, 8004], DAY1_LATER);
      expect(w.sends).toHaveLength(1);
      expect(w.sends[0].vars.count).toBe('2');
      expect(w.entries.map((entry) => entry.entity_id).sort()).toHaveLength(2);
      await run(w, [8003, 8004], DAY2);
      expect(w.sends).toHaveLength(1);
      expect(w.entries).toHaveLength(2);
    });

    it('S4: one program named by two feed rows in one run: one entry, one email line', async () => {
      await storeProgram(8005, { max_cap: 500 });
      const w = world();
      const held = await run(w, [8005, 8005], DAY1);
      expect(held).toHaveLength(1);
      expect(w.entries).toHaveLength(1);
      expect(w.sends[0].vars.count).toBe('1');
    });
  });
});
