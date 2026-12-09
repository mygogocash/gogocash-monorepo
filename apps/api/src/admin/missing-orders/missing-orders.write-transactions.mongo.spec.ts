import { ConflictException } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  TransactionPort,
  type TransactionToken,
} from 'src/data-access/transaction.port';
import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoAdminActivityAdapter } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { MongoMissingOrdersAdapter } from './missing-orders.mongo.adapter';
import { MissingOrdersPort } from './missing-orders.port';
import { MissingOrdersService } from './missing-orders.service';

/**
 * #6402 Part 33: `MissingOrdersService`'s two transaction sites (`submit`,
 * which moves a New claim to Submitted, and `addNote`), each with its admin
 * activity row, on the transaction port, on a real replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * Per site, two failures, and in each the claim is left as it was:
 * - the activity row, the site's last write, is refused: a view stands in
 *   for the activity collection, because the test replica set refuses fail
 *   points. The claim write before it rolls back with it. The claim write's
 *   sends are fenced, so a mutant that swallows the refusal fails at once
 *   instead of re-running for two minutes;
 * - the run fails after the site's work is done, the activity row written
 *   with the run's session included: neither the claim write nor the row may
 *   survive it.
 * Each has a control: the same call on the real collections commits both.
 *
 * And the race the `status: 'pending'` fence guards: two admins submit one
 * New claim at once, both inside their runs at the write, and exactly one
 * moves it.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const CLAIM = '6402330000000000000000c1';
const OTHER_CLAIM = '6402330000000000000000c0';
const MEMBER = '6402330000000000000000a1';
const OFFER = '6402330000000000000000b1';
const ADMIN_A = { adminId: '65f0c0ffee1234567890aaaa', adminName: 'Ops A' };
const ADMIN_B = { adminId: '65f0c0ffee1234567890bbbb', adminName: 'Ops B' };
const FILED = new Date('2026-10-01T05:00:00.000Z');
const AFTER_THE_WORK = new Error('the run fails after its work is done');

/** A transaction port whose runs fail once `fn` has done all its work. */
class FailsAfterTheWork extends TransactionPort {
  constructor(private readonly inner: TransactionPort) {
    super();
  }

  run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> {
    return this.inner.run(async (tx) => {
      await fn(tx);
      throw AFTER_THE_WORK;
    });
  }
}

/** The first `parties` arrivals wait for each other; any later one passes. */
function barrierOf(parties: number) {
  let arrived = 0;
  let release!: () => void;
  const open = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    arrivals: () => arrived,
    async arrive(): Promise<number> {
      arrived += 1;
      const mine = arrived;
      if (mine === parties) release();
      if (mine <= parties) await open;
      return mine;
    },
  };
}

/**
 * The adapter, with each claim move held at the barrier until both runs have
 * reached it; the second goes on `delayMs` after the first.
 */
function racingPort(
  inner: MissingOrdersPort,
  barrier: ReturnType<typeof barrierOf>,
  delayMs: number,
): MissingOrdersPort {
  return new Proxy(inner, {
    get(target, key, receiver) {
      if (key === 'markSubmitted') {
        return async (
          ...args: Parameters<MissingOrdersPort['markSubmitted']>
        ) => {
          const arrival = await barrier.arrive();
          if (arrival === 2 && delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
          }
          return target.markSubmitted(...args);
        };
      }
      const value = Reflect.get(target, key, receiver) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

describeLocalMongo(
  'MissingOrdersService transactions on a real MongoDB (#6402 Part 33)',
  () => {
    jest.setTimeout(120_000);
    const database = `missing_orders_tx_6402_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let claims: Model<MissionOrder>;
    let offers: Model<Offer>;
    let users: Model<User>;
    let conversions: Model<Conversion>;
    let feeRates: Model<FeeRate>;
    let events: Model<AdminActivityEvent>;
    let failingEvents: Model<AdminActivityEvent>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      claims = connection.model(MissionOrder.name, MissionOrderSchema);
      offers = connection.model(Offer.name, OfferSchema);
      users = connection.model(User.name, UserSchema);
      conversions = connection.model(Conversion.name, ConversionSchema);
      feeRates = connection.model(FeeRate.name, FeeRateSchema);
      events = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      );
      for (const model of [
        claims,
        offers,
        users,
        conversions,
        feeRates,
        events,
      ] as Model<unknown>[]) {
        await model.createCollection();
      }
      await claims.createIndexes();
      await createFailingView(
        connection,
        events.collection.name,
        `${events.collection.name}_failing`,
      );
      failingEvents = connection.model(
        `${AdminActivityEvent.name}Failing`,
        AdminActivityEventSchema,
        `${events.collection.name}_failing`,
      ) as unknown as Model<AdminActivityEvent>;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    beforeEach(async () => {
      jest.restoreAllMocks();
      for (const model of [
        claims,
        offers,
        users,
        conversions,
        feeRates,
        events,
      ] as Model<unknown>[]) {
        await model.collection.deleteMany({});
      }
      await users.collection.insertOne({
        _id: new Types.ObjectId(MEMBER),
        email: 'member@example.invalid',
        market: 'TH',
      });
      const claim = (id: string) => ({
        _id: new Types.ObjectId(id),
        user_id: new Types.ObjectId(MEMBER),
        offer_id: new Types.ObjectId(OFFER),
        customer_snapshot: {
          name: 'Ann Member',
          email: 'ann@example.invalid',
          phone: '+66800000000',
        },
        offer_snapshot: {
          source: 'involve',
          provider_offer_id: 6101,
          name: 'Alpha Shop',
        },
        order_id: 'ORD-6402',
        status: 'pending',
        notes: [],
        createdAt: FILED,
        updatedAt: FILED,
        __v: 0,
      });
      // The other claim is stored first, so a write that loses its id filter
      // moves the wrong claim.
      await claims.collection.insertMany([claim(OTHER_CLAIM), claim(CLAIM)]);
    });

    const adapter = () =>
      new MongoMissingOrdersAdapter(
        claims,
        offers,
        users,
        conversions,
        feeRates,
      );

    /** The service as the module builds it, over these models and these ports. */
    const serviceOver = (
      options: {
        events?: Model<AdminActivityEvent>;
        transactions?: TransactionPort;
        port?: MissingOrdersPort;
      } = {},
    ) =>
      new MissingOrdersService(
        undefined,
        new AdminActivityService(
          new MongoAdminActivityAdapter(options.events ?? events),
        ),
        options.port ?? adapter(),
        options.transactions ?? new MongoTransactionAdapter(connection),
      );
    const failingAfterTheWork = () =>
      serviceOver({
        transactions: new FailsAfterTheWork(
          new MongoTransactionAdapter(connection),
        ),
      });

    /** Everything the two sites write, as stored. */
    const snapshot = async () => ({
      claims: await claims.collection.find().sort({ _id: 1 }).toArray(),
      events: await events.collection.find().toArray(),
    });

    /** The error `call` fails with; it must fail. */
    const failureOf = async (call: () => Promise<unknown>) => {
      try {
        await call();
      } catch (error) {
        return error;
      }
      throw new Error('the call answered instead of failing');
    };
    /** A write refused because its collection is a view (code 166). */
    const isRefusedByTheView = (error: unknown) =>
      (error as { code?: unknown } | null)?.code === 166;

    /**
     * Counts the claim model's sends of `method` and refuses a third, so a
     * run that re-runs its work after a swallowed refusal fails at once.
     */
    const fenceSends = (method: 'findOneAndUpdate' | 'findByIdAndUpdate') => {
      const original = claims[method].bind(claims) as (
        ...args: unknown[]
      ) => unknown;
      let sends = 0;
      const spy = jest.spyOn(claims, method as never).mockImplementation(((
        ...args: unknown[]
      ) => {
        sends += 1;
        if (sends > 2) {
          throw new Error(`fenced: ${method} was sent a third time`);
        }
        return original(...args);
      }) as never);
      return () => spy.mock.calls.length;
    };

    describe('submit', () => {
      it('commits the move and its activity row together (the control)', async () => {
        await serviceOver().submit(CLAIM, ADMIN_A, HQ_ACCESS);
        const stored = await claims.collection.findOne({
          _id: new Types.ObjectId(CLAIM),
        });
        expect(stored?.status).toBe('under_review');
        expect(stored?.partner_submitted_by).toBe(ADMIN_A.adminId);
        expect(
          await events.collection.countDocuments({
            entity_id: CLAIM,
            action: 'missing_order.submitted',
          }),
        ).toBe(1);
        expect(
          (
            await claims.collection.findOne({
              _id: new Types.ObjectId(OTHER_CLAIM),
            })
          )?.status,
        ).toBe('pending');
      });

      it('leaves the claim New when its activity row, the last write, is refused', async () => {
        const before = await snapshot();
        const sends = fenceSends('findOneAndUpdate');
        const error = await failureOf(() =>
          serviceOver({ events: failingEvents }).submit(
            CLAIM,
            ADMIN_A,
            HQ_ACCESS,
          ),
        );
        expect(isRefusedByTheView(error)).toBe(true);
        expect(sends()).toBe(1);
        expect(await snapshot()).toEqual(before);
      });

      it('leaves the claim New, with no activity row, when the run fails after both writes', async () => {
        const before = await snapshot();
        await expect(
          failingAfterTheWork().submit(CLAIM, ADMIN_A, HQ_ACCESS),
        ).rejects.toBe(AFTER_THE_WORK);
        expect(await snapshot()).toEqual(before);
      });
    });

    describe('addNote', () => {
      it('commits the note and its activity row together (the control)', async () => {
        await serviceOver().addNote(
          CLAIM,
          ADMIN_A.adminId,
          ADMIN_A.adminName,
          'Asked the partner',
          HQ_ACCESS,
        );
        const stored = await claims.collection.findOne({
          _id: new Types.ObjectId(CLAIM),
        });
        expect(stored?.notes).toEqual([
          expect.objectContaining({ text: 'Asked the partner' }),
        ]);
        expect(
          await events.collection.countDocuments({
            entity_id: CLAIM,
            action: 'missing_order.note_added',
          }),
        ).toBe(1);
      });

      it('leaves the notes as they were when its activity row, the last write, is refused', async () => {
        const before = await snapshot();
        const sends = fenceSends('findByIdAndUpdate');
        const error = await failureOf(() =>
          serviceOver({ events: failingEvents }).addNote(
            CLAIM,
            ADMIN_A.adminId,
            ADMIN_A.adminName,
            'Asked the partner',
            HQ_ACCESS,
          ),
        );
        expect(isRefusedByTheView(error)).toBe(true);
        expect(sends()).toBe(1);
        expect(await snapshot()).toEqual(before);
      });

      it('leaves the notes as they were, with no activity row, when the run fails after both writes', async () => {
        const before = await snapshot();
        await expect(
          failingAfterTheWork().addNote(
            CLAIM,
            ADMIN_A.adminId,
            ADMIN_A.adminName,
            'Asked the partner',
            HQ_ACCESS,
          ),
        ).rejects.toBe(AFTER_THE_WORK);
        expect(await snapshot()).toEqual(before);
      });
    });

    describe('two admins submit one New claim at once', () => {
      it.each([0, 2, 5])(
        'one moves it and records it, the other is refused with a 409 (the second write %i ms later)',
        async (delayMs) => {
          const barrier = barrierOf(2);
          const service = serviceOver({
            port: racingPort(adapter(), barrier, delayMs),
          });
          const results = await Promise.allSettled([
            service.submit(CLAIM, ADMIN_A, HQ_ACCESS),
            service.submit(CLAIM, ADMIN_B, HQ_ACCESS),
          ]);
          expect(barrier.arrivals()).toBeGreaterThanOrEqual(2);
          const won = results.filter((each) => each.status === 'fulfilled');
          const lost = results.filter(
            (each): each is PromiseRejectedResult => each.status === 'rejected',
          );
          expect(won).toHaveLength(1);
          expect(lost).toHaveLength(1);
          expect(lost[0].reason).toBeInstanceOf(ConflictException);
          expect((lost[0].reason as ConflictException).getStatus()).toBe(409);
          const winner = results[0].status === 'fulfilled' ? ADMIN_A : ADMIN_B;
          const stored = await claims.collection.findOne({
            _id: new Types.ObjectId(CLAIM),
          });
          expect(stored?.status).toBe('under_review');
          expect(stored?.partner_submitted_by).toBe(winner.adminId);
          const rows = await events.collection
            .find({ entity_id: CLAIM, action: 'missing_order.submitted' })
            .toArray();
          expect(rows.map((row) => row.actor_id)).toEqual([winner.adminId]);
        },
      );
    });
  },
);
