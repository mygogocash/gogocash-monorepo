import mongoose, { Types } from 'mongoose';

import { MongoAdminActivityAdapter } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import type { AdminGeoAccess } from 'src/admin/scope/admin-geo-scope';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoOfferCouponWriteAdapter } from './offer-coupon-write.mongo.adapter';
import { OfferService } from './offer.service';
import { Coupon, CouponSchema } from './schemas/coupon.schema';
import { Offer, OfferSchema } from './schemas/offer.schema';

/**
 * #6463 Part 15 (a money Part, #3960): the three coupon transactions on a REAL
 * replica set, written before the move and run against main's service first.
 * The seams are the Mongoose model objects (the service held them before the
 * move, the adapter holds them after it), the activity writer and validators
 * on the collections, so only `makeService` changes with the move.
 *
 * - **Rollback, one `describe` per site** (the create, the edit, the archive),
 *   three cases each: the event write refused by the store after the coupon
 *   write; the coupon write itself refused, so nothing after it runs; and an
 *   activity writer that inserts a real event row with the transaction's
 *   session and then throws, so the row must be gone. In every case the caller
 *   gets the error and both collections are left as they were. Each refused
 *   write is fenced (`fenceRuns`): its run is sent once, and a run sent a
 *   third time stops at once, so a swallowed refusal fails in seconds instead
 *   of after the driver's 120 s retry.
 * - **Races, forced with barriers on the model calls** (each asserts both
 *   callers arrived; a re-run after a conflict never waits again):
 *   - two edits of one coupon, held after the read in the transaction until
 *     both have read the same row; the first runs to its commit, then the
 *     second goes on, conflicts and runs again on the committed row;
 *   - two archives of one live coupon, held before the archive is sent until
 *     both are in; the winner is then held with its archive written and not
 *     committed until the other has sent its archive again (it conflicted);
 *   - an edit by a country admin while head office moves the coupon's offer
 *     to another country after the coupon was read (#5603): the offer is read
 *     in the save's transaction, so the change is not seen.
 *
 * `COUPON_RACE_ROUNDS` repeats each race (default 1) and
 * `COUPON_RACE_DELAY_MS` adds a delay after each barrier (default 0), for the
 * 40-run timing check.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

const ROUNDS = Number(process.env.COUPON_RACE_ROUNDS ?? '1');
const DELAY_MS = Number(process.env.COUPON_RACE_DELAY_MS ?? '0');
/** How long a barrier waits for a caller before the test fails. */
const ARRIVAL_MS = 10_000;

const ACTOR = { id: '65f0c0ffee1234567890abce', label: 'ops' };
const ARCHIVER = { adminId: ACTOR.id, adminEmail: 'ops@gogocash.co' };
const TH_ACTOR = { id: '65f0c0ffee1234567890abc1', label: 'th-ops' };
const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const EARLIER = new Date('2026-11-14T05:00:00.000Z');

type Row = Record<string, unknown>;
type Appender = {
  appendRequired: jest.Mock<Promise<void>, [unknown, unknown]>;
  append: jest.Mock;
};

const pause = (ms: number) =>
  ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : undefined;

/** A promise the test resolves itself. */
function signal() {
  let fire!: () => void;
  const fired = new Promise<void>((resolve) => {
    fire = resolve;
  });
  return { fire, fired };
}

/** `work`, or a failure naming `what` after ARRIVAL_MS. */
async function within<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`timed out waiting for ${what}`)),
      ARRIVAL_MS,
    );
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

suite('Coupon write transactions on a real replica set (#6463 Part 15)', () => {
  jest.setTimeout(120_000);

  const database = `coupon_write_tx_${process.pid}_${Date.now()}`;
  let connection: mongoose.Connection;
  let couponModel: mongoose.Model<Coupon>;
  let offerModel: mongoose.Model<Offer>;
  let activityModel: mongoose.Model<AdminActivityEvent>;
  const OFFER_TH = new Types.ObjectId('65f0c0ffee1234567890ab11');

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    const hello = await connection.db!.admin().command({ hello: 1 });
    if (!hello.setName) {
      await connection.close();
      throw new Error(
        'The coupon write transaction suite needs a loopback replica set; set QA_LOCAL_MONGO_URI to e.g. mongodb://127.0.0.1:27018/?replicaSet=rs0',
      );
    }
    couponModel = connection.model<Coupon>(Coupon.name, CouponSchema);
    offerModel = connection.model<Offer>(Offer.name, OfferSchema);
    activityModel = connection.model<AdminActivityEvent>(
      AdminActivityEvent.name,
      AdminActivityEventSchema,
    );
    // Every collection exists before the first transaction writes to it.
    await couponModel.createCollection();
    await offerModel.createCollection();
    await activityModel.createCollection();
    await offerModel.collection.insertOne({
      _id: OFFER_TH,
      countries_iso: ['TH'],
      countries: 'Thailand',
    });
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** OfferService built positionally: offers first, coupons sixth. */
  function makeService(activity: unknown): OfferService {
    const positional = Array.from({ length: 23 }, () => ({}) as never);
    positional[0] = offerModel as never;
    positional[5] = couponModel as never;
    const service = new (
      OfferService as unknown as new (...args: never[]) => OfferService
    )(...positional);
    // Property-injected in Nest (offer.service.ts), so set them the same way:
    // the coupon write port over the two models (the seams these tests hold),
    // and the transaction port on their connection (#6463 Part 15).
    Object.assign(service, {
      adminActivity: activity,
      couponWrites: new MongoOfferCouponWriteAdapter(couponModel, offerModel),
      transactions: new MongoTransactionAdapter(connection),
    });
    return service;
  }

  /** The real activity writer, its calls counted. */
  function realActivity(): Appender {
    const real = new AdminActivityService(
      new MongoAdminActivityAdapter(activityModel),
    );
    return {
      appendRequired: jest.fn((entry: unknown, session: unknown) =>
        real.appendRequired(entry as never, session as never),
      ),
      append: jest.fn(),
    };
  }

  /** Writes the event row in the given session, then throws `error`. */
  function insertsThenThrows(error: Error): Appender {
    const real = new AdminActivityService(
      new MongoAdminActivityAdapter(activityModel),
    );
    return {
      appendRequired: jest.fn(async (entry: unknown, session: unknown) => {
        await real.appendRequired(entry as never, session as never);
        throw error;
      }),
      append: jest.fn(),
    };
  }

  async function refuseWrites(
    model: mongoose.Model<never>,
    validator: Row,
  ): Promise<void> {
    await connection.db!.command({
      collMod: model.collection.collectionName,
      validator,
      validationLevel: 'strict',
      validationAction: 'error',
    });
  }

  async function acceptWrites(model: mongoose.Model<never>): Promise<void> {
    await connection.db!.command({
      collMod: model.collection.collectionName,
      validator: {},
      validationLevel: 'off',
    });
  }

  async function seedOffer(countries: string[]): Promise<Types.ObjectId> {
    const id = new Types.ObjectId();
    await offerModel.collection.insertOne({
      _id: id,
      countries_iso: countries,
      countries: countries.join(','),
    });
    return id;
  }

  async function seedCoupon(
    offer: Types.ObjectId,
    discount: number,
  ): Promise<string> {
    const id = new Types.ObjectId();
    await couponModel.collection.insertOne({
      _id: id,
      name: `MONEY-${id.toHexString().slice(-6)}`,
      code: 'MONEY',
      code_enabled: true,
      offer_id: offer,
      start_date: '2026-11-01',
      end_date: '2026-11-30',
      discount,
      quantity: 0,
      quantity_used: 0,
      disabled: false,
      createdAt: EARLIER,
      updatedAt: EARLIER,
    });
    return id.toHexString();
  }

  const body = (name: string, discount: string, offer = OFFER_TH) => ({
    name,
    code: name,
    offer_id: offer.toHexString(),
    discount,
    start_date: '2026-11-01',
    end_date: '2026-11-30',
  });

  const edit = (id: string, discount: string, offer = OFFER_TH) => ({
    ...body(`MONEY-${id.slice(-6)}`, discount, offer),
    id,
  });

  const stored = (id: string) =>
    couponModel.collection.findOne({ _id: new Types.ObjectId(id) });

  const eventsOf = (id: string, action: string) =>
    activityModel.collection.find({ entity_id: id, action }).toArray();

  /**
   * Counts the sends of the coupon write `method`, and stops a run that sends
   * it a third time: a refused event that the run swallowed would make the
   * server abort, the commit fail as transient and the driver run the work
   * again for up to 120 s, so the fence shows the count instead
   * (`api/2026-11-15-a-duplicate-swallowed-inside-a-transaction-reruns-it-for-two-minutes.md`).
   */
  function fenceRuns(
    method: 'create' | 'findByIdAndUpdate' | 'findOneAndUpdate',
  ): { sent: number } {
    const fence = { sent: 0 };
    const target = couponModel as unknown as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    const original = target[method].bind(couponModel);
    jest.spyOn(target, method).mockImplementation((...args: unknown[]) => {
      fence.sent += 1;
      if (fence.sent > 2) {
        throw new Error(`the run was sent again: ${fence.sent} runs`);
      }
      return original(...args);
    });
    return fence;
  }

  /** How many coupons and events are stored, to show a failure adds none. */
  async function counts(): Promise<{ coupons: number; events: number }> {
    return {
      coupons: await couponModel.collection.countDocuments({}),
      events: await activityModel.collection.countDocuments({}),
    };
  }

  describe('rollback: the create (no id)', () => {
    it('the event refused after the coupon insert: the caller gets the refusal, and no coupon and no event are kept', async () => {
      const name = 'CREATE-EVENT-REFUSED';
      const activity = realActivity();
      const service = makeService(activity);
      const before = await counts();
      const fence = fenceRuns('create');
      await refuseWrites(activityModel as never, {
        action: { $ne: 'brand_coupon.created' },
      });
      try {
        await expect(
          service.updateCoupon(body(name, '10') as never, undefined, ACTOR),
        ).rejects.toMatchObject({ code: 121 });
      } finally {
        await acceptWrites(activityModel as never);
      }
      // The refusal ends the run at once: it is not run again.
      expect(fence.sent).toBe(1);
      expect(activity.appendRequired).toHaveBeenCalledTimes(1);
      await expect(
        couponModel.collection.countDocuments({ name }),
      ).resolves.toBe(0);
      await expect(counts()).resolves.toEqual(before);
    });

    it('the coupon insert refused: nothing after it runs, and no coupon and no event are kept', async () => {
      const name = 'CREATE-INSERT-REFUSED';
      const activity = realActivity();
      const service = makeService(activity);
      const before = await counts();
      const fence = fenceRuns('create');
      await refuseWrites(couponModel as never, { name: { $ne: name } });
      try {
        await expect(
          service.updateCoupon(body(name, '10') as never, undefined, ACTOR),
        ).rejects.toMatchObject({ code: 121 });
      } finally {
        await acceptWrites(couponModel as never);
      }
      expect(fence.sent).toBe(1);
      expect(activity.appendRequired).not.toHaveBeenCalled();
      await expect(counts()).resolves.toEqual(before);
    });

    it('an activity writer that inserts its row in the session and then throws: the caller gets its error, and the row and the coupon are gone', async () => {
      const name = 'CREATE-INSERT-THEN-THROW';
      const thrown = new Error('lost after the event insert');
      const activity = insertsThenThrows(thrown);
      const service = makeService(activity);
      const before = await counts();

      await expect(
        service.updateCoupon(body(name, '10') as never, undefined, ACTOR),
      ).rejects.toBe(thrown);

      expect(activity.appendRequired).toHaveBeenCalledTimes(1);
      await expect(
        couponModel.collection.countDocuments({ name }),
      ).resolves.toBe(0);
      await expect(counts()).resolves.toEqual(before);
    });
  });

  describe('rollback: the edit (an id)', () => {
    it('the event refused after the coupon update: the caller gets the refusal, the coupon is as it was and no event is kept', async () => {
      const id = await seedCoupon(OFFER_TH, 10);
      const activity = realActivity();
      const service = makeService(activity);
      const was = await stored(id);
      const before = await counts();
      const fence = fenceRuns('findByIdAndUpdate');
      await refuseWrites(activityModel as never, {
        action: { $ne: 'brand_coupon.updated' },
      });
      try {
        await expect(
          service.updateCoupon(edit(id, '15') as never, undefined, ACTOR),
        ).rejects.toMatchObject({ code: 121 });
      } finally {
        await acceptWrites(activityModel as never);
      }
      // The refusal ends the run at once: it is not run again.
      expect(fence.sent).toBe(1);
      expect(activity.appendRequired).toHaveBeenCalledTimes(1);
      await expect(stored(id)).resolves.toEqual(was);
      await expect(counts()).resolves.toEqual(before);
    });

    it('the coupon update refused: nothing after it runs, the coupon is as it was and no event is kept', async () => {
      const id = await seedCoupon(OFFER_TH, 10);
      const activity = realActivity();
      const service = makeService(activity);
      const was = await stored(id);
      const before = await counts();
      const fence = fenceRuns('findByIdAndUpdate');
      await refuseWrites(couponModel as never, { discount: { $ne: 15 } });
      try {
        await expect(
          service.updateCoupon(edit(id, '15') as never, undefined, ACTOR),
        ).rejects.toMatchObject({ code: 121 });
      } finally {
        await acceptWrites(couponModel as never);
      }
      expect(fence.sent).toBe(1);
      expect(activity.appendRequired).not.toHaveBeenCalled();
      await expect(stored(id)).resolves.toEqual(was);
      await expect(counts()).resolves.toEqual(before);
    });

    it('an activity writer that inserts its row in the session and then throws: the caller gets its error, the row is gone and the coupon is as it was', async () => {
      const id = await seedCoupon(OFFER_TH, 10);
      const thrown = new Error('lost after the event insert');
      const activity = insertsThenThrows(thrown);
      const service = makeService(activity);
      const was = await stored(id);
      const before = await counts();

      await expect(
        service.updateCoupon(edit(id, '15') as never, undefined, ACTOR),
      ).rejects.toBe(thrown);

      expect(activity.appendRequired).toHaveBeenCalledTimes(1);
      await expect(stored(id)).resolves.toEqual(was);
      await expect(eventsOf(id, 'brand_coupon.updated')).resolves.toEqual([]);
      await expect(counts()).resolves.toEqual(before);
    });
  });

  describe('rollback: the archive', () => {
    it('the event refused after the archive: the caller gets the refusal, the coupon stays live and no event is kept', async () => {
      const id = await seedCoupon(OFFER_TH, 10);
      const activity = realActivity();
      const service = makeService(activity);
      const was = await stored(id);
      const before = await counts();
      const fence = fenceRuns('findOneAndUpdate');
      await refuseWrites(activityModel as never, {
        action: { $ne: 'brand_coupon.archived' },
      });
      try {
        await expect(service.archiveCoupon(id, ARCHIVER)).rejects.toMatchObject(
          { code: 121 },
        );
      } finally {
        await acceptWrites(activityModel as never);
      }
      // The refusal ends the run at once: it is not run again.
      expect(fence.sent).toBe(1);
      expect(activity.appendRequired).toHaveBeenCalledTimes(1);
      await expect(stored(id)).resolves.toEqual(was);
      await expect(counts()).resolves.toEqual(before);
    });

    it('the archive itself refused: nothing after it runs, the coupon stays live and no event is kept', async () => {
      const id = await seedCoupon(OFFER_TH, 10);
      const activity = realActivity();
      const service = makeService(activity);
      const was = await stored(id);
      const before = await counts();
      const fence = fenceRuns('findOneAndUpdate');
      await refuseWrites(couponModel as never, {
        archived_at: { $exists: false },
      });
      try {
        await expect(service.archiveCoupon(id, ARCHIVER)).rejects.toMatchObject(
          { code: 121 },
        );
      } finally {
        await acceptWrites(couponModel as never);
      }
      expect(fence.sent).toBe(1);
      expect(activity.appendRequired).not.toHaveBeenCalled();
      await expect(stored(id)).resolves.toEqual(was);
      await expect(counts()).resolves.toEqual(before);
    });

    it('an activity writer that inserts its row in the session and then throws: the caller gets its error, the row is gone and the coupon stays live', async () => {
      const id = await seedCoupon(OFFER_TH, 10);
      const thrown = new Error('lost after the event insert');
      const activity = insertsThenThrows(thrown);
      const service = makeService(activity);
      const was = await stored(id);
      const before = await counts();

      await expect(service.archiveCoupon(id, ARCHIVER)).rejects.toBe(thrown);

      expect(activity.appendRequired).toHaveBeenCalledTimes(1);
      await expect(stored(id)).resolves.toEqual(was);
      await expect(eventsOf(id, 'brand_coupon.archived')).resolves.toEqual([]);
      await expect(counts()).resolves.toEqual(before);
    });
  });

  describe('races', () => {
    it('two edits of one coupon held after both read it: one commits, the other conflicts and runs again, the second event starts where the first ended, and the second patch is stored', async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const id = await seedCoupon(OFFER_TH, 10);
        const service = makeService(realActivity());
        const gates = [signal(), signal()];
        const bothIn = signal();
        let arrivals = 0;
        let reads = 0;
        const original = couponModel.findById.bind(couponModel);
        jest.spyOn(couponModel, 'findById').mockImplementation(((
          ...args: unknown[]
        ) => {
          const query = (
            original as (...a: unknown[]) => mongoose.Query<unknown, unknown>
          )(...args);
          if (String(args[0]) !== id) return query;
          const exec = query.exec.bind(query);
          query.exec = (async () => {
            const row = await exec();
            reads += 1;
            // Only each caller's first read waits; a re-run goes straight on.
            if (reads <= 2) {
              const gate = gates[reads - 1];
              arrivals += 1;
              if (arrivals === 2) bothIn.fire();
              await gate.fired;
              await pause(DELAY_MS);
            }
            return row;
          }) as typeof query.exec;
          return query;
        }) as never);

        const answers: Array<'A' | 'B'> = [];
        const a = service
          .updateCoupon(edit(id, '20') as never, undefined, ACTOR)
          .then(() => answers.push('A'));
        const b = service
          .updateCoupon(edit(id, '30') as never, undefined, ACTOR)
          .then(() => answers.push('B'));
        await within(bothIn.fired, 'both edits to read the coupon');
        expect(arrivals).toBe(2);
        // The first to read runs to its commit; the second waits at its read.
        gates[0].fire();
        await within(Promise.race([a, b]), 'the first edit to commit');
        gates[1].fire();
        await within(Promise.all([a, b]), 'the second edit');
        jest.restoreAllMocks();

        const discountOf: Record<'A' | 'B', number> = { A: 20, B: 30 };
        const [first, second] = answers.map((who) => discountOf[who]);
        // The second ran again after its conflict: three reads in all.
        expect(reads).toBe(3);
        const changes = (await eventsOf(id, 'brand_coupon.updated')).map(
          (event) =>
            (event.metadata as { changes: Row[] }).changes.find(
              (change) => change.field === 'discount',
            ),
        );
        expect(changes).toHaveLength(2);
        expect(changes).toEqual(
          expect.arrayContaining([
            { field: 'discount', from: 10, to: first },
            { field: 'discount', from: first, to: second },
          ]),
        );
        await expect(stored(id)).resolves.toMatchObject({ discount: second });
      }
    });

    it('two archives of one live coupon held until both are in: one archives with one event, the other conflicts while the winner holds its archive and then answers already archived', async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const id = await seedCoupon(OFFER_TH, 10);
        const service = makeService(realActivity());
        const bothIn = signal();
        const otherSentAgain = signal();
        const otherAnswered = signal();
        let arrivals = 0;
        let calls = 0;
        let winnerHeld = false;
        let sentAgainWhileHeld = false;
        let answered = 0;
        const sets: Row[] = [];
        let winnerSet: Row | undefined;
        const original = couponModel.findOneAndUpdate.bind(couponModel);
        jest.spyOn(couponModel, 'findOneAndUpdate').mockImplementation(((
          ...args: unknown[]
        ) => {
          const query = (
            original as (...a: unknown[]) => mongoose.Query<unknown, unknown>
          )(...args);
          const call = (calls += 1);
          const set = (args[1] as { $set: Row }).$set;
          sets.push(set);
          const exec = query.exec.bind(query);
          query.exec = (async () => {
            if (call <= 2) {
              arrivals += 1;
              if (arrivals === 2) bothIn.fire();
              await bothIn.fired;
              await pause(DELAY_MS);
            } else {
              // A call after the first two is a re-run of the loser's
              // transaction: it conflicted with the winner's archive.
              otherSentAgain.fire();
            }
            const row = await exec();
            if (call <= 2 && row && !winnerHeld) {
              winnerHeld = true;
              winnerSet = set;
              // The winner's archive is written and not committed: hold it
              // until the other caller has sent its archive again, or answered.
              await Promise.race([otherSentAgain.fired, otherAnswered.fired]);
              sentAgainWhileHeld = answered === 0;
            }
            return row;
          }) as typeof query.exec;
          return query;
        }) as never);

        const done = (answer: { alreadyArchived: boolean }) => {
          answered += 1;
          otherAnswered.fire();
          return answer;
        };
        const work = Promise.all([
          service.archiveCoupon(id, ARCHIVER).then(done),
          service.archiveCoupon(id, ARCHIVER).then(done),
        ]);
        await within(bothIn.fired, 'both archives to arrive');
        expect(arrivals).toBe(2);
        const answers = await within(work, 'both archives to answer');
        jest.restoreAllMocks();

        // The other caller conflicted while the winner held its archive.
        expect(sentAgainWhileHeld).toBe(true);
        expect(answers.map((answer) => answer.alreadyArchived).sort()).toEqual([
          false,
          true,
        ]);
        await expect(
          eventsOf(id, 'brand_coupon.archived'),
        ).resolves.toHaveLength(1);
        const archived = await stored(id);
        expect(archived?.archived_at).toEqual(winnerSet?.archived_at);
        expect(archived?.disabled).toBe(true);
        expect(sets.length).toBeGreaterThanOrEqual(3);
      }
    });

    it("an edit by a country admin while head office moves the coupon's offer to Vietnam after the coupon was read: the offer is read in the save's transaction, so the edit sees Thailand and commits (#5603)", async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const offer = await seedOffer(['TH']);
        const id = await seedCoupon(offer, 10);
        const service = makeService(realActivity());
        let moved = false;
        const original = couponModel.findById.bind(couponModel);
        jest.spyOn(couponModel, 'findById').mockImplementation(((
          ...args: unknown[]
        ) => {
          const query = (
            original as (...a: unknown[]) => mongoose.Query<unknown, unknown>
          )(...args);
          if (String(args[0]) !== id) return query;
          const exec = query.exec.bind(query);
          query.exec = (async () => {
            const row = await exec();
            if (!moved) {
              moved = true;
              // Head office, outside the edit's transaction, commits at once.
              await offerModel.collection.updateOne(
                { _id: offer },
                { $set: { countries_iso: ['VN'], countries: 'Vietnam' } },
              );
              await pause(DELAY_MS);
            }
            return row;
          }) as typeof query.exec;
          return query;
        }) as never);

        await service.updateCoupon(
          edit(id, '15', offer) as never,
          TH_ACCESS,
          TH_ACTOR,
        );
        jest.restoreAllMocks();

        expect(moved).toBe(true);
        await expect(stored(id)).resolves.toMatchObject({ discount: 15 });
        await expect(
          eventsOf(id, 'brand_coupon.updated'),
        ).resolves.toHaveLength(1);
        await expect(
          offerModel.collection.findOne({ _id: offer }),
        ).resolves.toMatchObject({ countries_iso: ['VN'] });
      }
    });
  });
});
