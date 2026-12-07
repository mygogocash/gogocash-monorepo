import { AsyncLocalStorage } from 'node:async_hooks';

import { ConflictException, Logger } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import {
  WithdrawFeeCoupon,
  WithdrawFeeCouponSchema,
} from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import {
  WithdrawFeeCouponRedemption,
  WithdrawFeeCouponRedemptionSchema,
} from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from 'src/withdraw/schemas/withdrawMethod.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { MongoAdminActivityAdapter } from './activity/admin-activity.mongo.adapter';
import { AdminActivityService } from './activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from './activity/schemas/admin-activity-event.schema';
import { AdminService } from './admin.service';
import { HQ_ACCESS } from './scope/admin-geo-scope';

/**
 * #6405 Part 33dA, PR A (test only), on a real replica set: two admins move
 * the same bank-transfer withdrawal at once through
 * `AdminService.updateRequestWithdraw`, as it is on main before Part 33d moves
 * its transaction behind the data-access layer. What main does is pinned here
 * so the move must keep it:
 *
 * - exactly one status transition and one `withdraw.status_changed` audit row;
 * - the GoGoPass slot and the fee coupon released at most once (one slot
 *   delete, one redemption delete, one coupon decrement, one audit row each);
 * - the per-member `withdraw_lock_seq` raised once when an approval or a
 *   return wins, and not at all when a rejection wins;
 * - the loser's answer: a same-status replay answers the stored row and
 *   writes nothing; a different status is refused with the transition
 *   conflict; a losing upload is deleted and the winner's never is.
 *
 * THE RACE IS FORCED. Both calls are held at their first read of the row in
 * the transaction until both have read it, so both pass every check on the
 * same seeded status before either writes. In the ordered rounds the first
 * caller then runs to its end before the second continues, which fixes who
 * wins; the free rounds let both continue together and accept either winner.
 * Either way the second writer's snapshot predates the first commit, so
 * MongoDB answers its first write with a write conflict and `withTransaction`
 * runs its callback again on the new row.
 *
 * THE CAS FILTER. A write conflict retried by `withTransaction` refuses a
 * stale write even with no status in the compare-and-set, so the races alone
 * cannot pin that filter. The last cases hand the transaction a row whose
 * status reads as `pending` while the stored row is already settled, with no
 * concurrent write: only the CAS filter (`{ _id, status: existing.status }`)
 * stands between that read and the write. Dropping its status condition makes
 * those cases write, and they fail.
 *
 * Its own database, dropped in afterAll. `npm run test:mongo -w gogocash-api
 * -- src/admin/admin-withdraw-write-race.mongo.spec.ts` starts one.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type AnyModel = Model<Record<string, unknown>>;
type Row = Record<string, unknown>;
type Admin = { id: string; label: string; email: string };
type Move = 'approve' | 'reject' | 'return';

const ADMIN_A: Admin = {
  id: 'race-admin-a',
  label: 'ops-a@example.test',
  email: 'ops-a@example.test',
};
const ADMIN_B: Admin = {
  id: 'race-admin-b',
  label: 'ops-b@example.test',
  email: 'ops-b@example.test',
};
const REASON: Record<string, string> = {
  [ADMIN_A.id]: 'Synthetic reason of admin A',
  [ADMIN_B.id]: 'Synthetic reason of admin B',
};
/** The lock counter every seeded member starts with: an increment shows. */
const SEEDED_LOCK = 7;
/** The coupon's used count before any release: a decrement shows. */
const SEEDED_USED = 3;
const STORED_SLIP = 'withdraw-slips/synthetic-race-stored-slip.png';
const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');
const ROUNDS = 6;

/** The status the transaction must reach for each move. */
const TARGET: Record<Move, string> = {
  approve: 'approved',
  reject: 'rejected',
  return: 'returned',
};

/**
 * Holds every caller at its first read of the row in the transaction until
 * `parties` callers have read it (2 s at most), then lets them on: all at
 * once (free), or the `first` caller at once and every other one only after
 * `firstDone` settles (ordered).
 */
function readBarrier(parties: number) {
  let arrived = 0;
  let open: () => void = () => undefined;
  const allRead = new Promise<void>((resolve) => {
    open = resolve;
  });
  const fallback = setTimeout(() => open(), 2_000);
  let firstDone: Promise<unknown> = Promise.resolve();
  return {
    setFirstDone(done: Promise<unknown>) {
      firstDone = done.catch(() => undefined);
    },
    async arrive(first: boolean | undefined): Promise<void> {
      arrived += 1;
      if (arrived >= parties) {
        clearTimeout(fallback);
        open();
      }
      await allRead;
      if (first === false) await firstDone;
    },
  };
}

describeLocalMongo(
  'two admins update one withdrawal at once (real Mongo, #6405 Part 33dA)',
  () => {
    const database = `withdraw_write_race_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let withdrawModel: AnyModel;
    let userModel: AnyModel;
    let couponModel: AnyModel;
    let redemptionModel: AnyModel;
    let slotModel: AnyModel;
    let methodModel: AnyModel;
    let activityModel: AnyModel;
    /** Which caller (`A` or `B`) a store call is made for. */
    const caller = new AsyncLocalStorage<'A' | 'B'>();
    const savedEnv = new Map<string, string | undefined>();
    const ENV_OFF = [
      'WITHDRAWALS_ENABLED',
      'WITHDRAWAL_SETTLEMENTS_ENABLED',
      'MAINTENANCE_WRITES_FROZEN_ENABLED',
      'WITHDRAW_APPROVAL_ACCOUNTANT_ONLY',
    ];

    /** The image store: every upload gets its own key; both calls are logged. */
    const media = {
      uploaded: [] as string[],
      deleted: [] as string[],
      upload: async (file: Express.Multer.File, folder: string) => {
        const key = `${folder}/synthetic-race-${media.uploaded.length + 1}-${file.originalname}`;
        media.uploaded.push(key);
        return key;
      },
      deleteStored: async (key: string) => {
        media.deleted.push(key);
      },
    };
    const uploadOf = (admin: Admin) =>
      media.uploaded.find((key) => key.endsWith(`-${admin.id}.png`));

    /** The route's service with only what `updateRequestWithdraw` reaches. */
    const buildService = (): AdminService => {
      const service = Object.create(AdminService.prototype) as AdminService;
      Object.assign(service as unknown as Record<string, unknown>, {
        connection,
        withdrawModel,
        userModel,
        withdrawFeeCouponModel: couponModel,
        withdrawFeeCouponRedemptionModel: redemptionModel,
        goGoPassBenefitRedemptionModel: slotModel,
        withdrawMethodModel: methodModel,
        storedMediaService: media,
        adminActivity: new AdminActivityService(
          new MongoAdminActivityAdapter(activityModel as never),
        ),
        logger: { warn: jest.fn(), log: jest.fn(), error: jest.fn() },
      });
      return service;
    };

    type World = {
      memberId: Types.ObjectId;
      withdrawId: Types.ObjectId;
      halfId: Types.ObjectId;
      couponId: Types.ObjectId;
      methodId: Types.ObjectId;
    };
    let nextSeed = 0;

    /**
     * One member (lock 7) with one bank-transfer request in `status`: a live
     * MyCashback half of 20 in the same status, fee coupon redemption (coupon
     * used 3), a GoGoPass waiver slot, and a saved method for the account.
     * `slip: false` leaves the request without payout evidence; `half: false`
     * stores no half (the CAS cases, so a write that passes the CAS commits).
     */
    const seed = async (
      status: string,
      opts: { slip?: boolean; half?: boolean } = {},
    ): Promise<World> => {
      nextSeed += 1;
      const n = nextSeed;
      const world: World = {
        memberId: new Types.ObjectId(),
        withdrawId: new Types.ObjectId(),
        halfId: new Types.ObjectId(),
        couponId: new Types.ObjectId(),
        methodId: new Types.ObjectId(),
      };
      const half = opts.half ?? true;
      await connection.collection('users').insertOne({
        _id: world.memberId,
        email: `race-member-${n}@example.test`,
        username: `synthetic_race_member_${n}`,
        id_firebase: `synthetic-race-firebase-${n}`,
        market: 'TH',
        withdraw_lock_seq: SEEDED_LOCK,
        createdAt: SEEDED_AT,
        updatedAt: SEEDED_AT,
      });
      await connection.collection('withdraws').insertOne({
        _id: world.withdrawId,
        user_id: world.memberId,
        method: 'bank_transfer',
        status,
        amount_total: 100,
        amount_net: 99,
        percent_fee: 1,
        withdraw_fee_final: 1,
        currency: 'THB',
        bank_name: 'Kasikornbank',
        account_number: '000-0-00099-1',
        account_name: `Synthetic Race Account ${n}`,
        market: 'TH',
        coupon_id: world.couponId,
        coupon_code: `RACE${n}`,
        ...(opts.slip === false ? {} : { slip_file: STORED_SLIP }),
        ...(half ? { mycashback_companion_amount: 20 } : {}),
        createdAt: SEEDED_AT,
        updatedAt: SEEDED_AT,
      });
      if (half) {
        await connection.collection('withdraws').insertOne({
          _id: world.halfId,
          user_id: world.memberId,
          parent_withdraw_id: world.withdrawId,
          method: 'mycashback',
          status,
          amount_total: 20,
          amount_net: 20,
          percent_fee: 0,
          withdraw_fee_final: 0,
          currency: 'THB',
          market: 'TH',
          createdAt: SEEDED_AT,
          updatedAt: SEEDED_AT,
        });
      }
      await connection.collection('withdraw_fee_coupons').insertOne({
        _id: world.couponId,
        code: `RACE${n}`,
        quantity: 10,
        quantity_used: SEEDED_USED,
        createdAt: SEEDED_AT,
        updatedAt: SEEDED_AT,
      });
      await connection.collection('withdraw_fee_coupon_redemptions').insertOne({
        coupon_id: world.couponId,
        withdraw_id: world.withdrawId,
        user_id: world.memberId,
        code_snapshot: `RACE${n}`,
        createdAt: SEEDED_AT,
        updatedAt: SEEDED_AT,
      });
      await connection.collection('gogopass_benefit_redemptions').insertOne({
        withdraw_id: world.withdrawId,
        user_id: world.memberId,
        membership_id: new Types.ObjectId(),
        benefit_key: 'withdraw_fee_waiver',
        period_start: SEEDED_AT,
        period_end: new Date('2026-12-01T05:00:00.000Z'),
        slot: 1,
        discount_amount: 10,
        createdAt: SEEDED_AT,
        updatedAt: SEEDED_AT,
      });
      await connection.collection('withdrawmethods').insertOne({
        _id: world.methodId,
        user_id: world.memberId,
        bank_name: 'Kasikornbank',
        account_no: '0000000991',
        createdAt: SEEDED_AT,
        updatedAt: SEEDED_AT,
      });
      return world;
    };

    /** A multer file, as the admin page uploads it. */
    const file = (name: string) =>
      ({
        originalname: name,
        mimetype: 'image/png',
        size: 20,
        buffer: Buffer.from(`synthetic bytes ${name}`),
      }) as Express.Multer.File;

    /** One admin's request for `move`, with an upload when `upload` is set. */
    const call = (
      service: AdminService,
      world: World,
      move: Move,
      admin: Admin,
      upload: boolean,
    ) => {
      const dto: Record<string, unknown> = {
        id: world.withdrawId.toHexString(),
        status: TARGET[move],
      };
      if (move === 'reject') dto.rejection_reason = REASON[admin.id];
      if (move === 'return') dto.return_reason = REASON[admin.id];
      return service.updateRequestWithdraw(
        dto as never,
        (upload ? file(`${admin.id}.png`) : undefined) as never,
        admin,
        HQ_ACCESS,
      );
    };

    /**
     * Runs A's and B's calls with the barrier on the first read of the row in
     * the transaction. Answers both settled results and the status every
     * in-transaction read of the row saw, in order.
     */
    const race = async (
      world: World,
      a: { move: Move; upload?: boolean },
      b: { move: Move; upload?: boolean },
      order: 'A first' | 'free',
    ) => {
      const service = buildService();
      const barrier = readBarrier(2);
      const seen: Array<{ who: string | undefined; status: unknown }> = [];
      let held = 0;
      const realFindById = withdrawModel.findById.bind(withdrawModel);
      const spy = jest.spyOn(withdrawModel, 'findById').mockImplementation(((
        ...args: Parameters<AnyModel['findById']>
      ) => {
        const query = realFindById(...args);
        const who = caller.getStore();
        const realExec = query.exec.bind(query);
        query.exec = (async () => {
          const row = (await realExec()) as Row | null;
          if (query.getOptions().session) {
            seen.push({ who, status: row?.status });
            held += 1;
            if (held <= 2) {
              await barrier.arrive(order === 'free' ? undefined : who === 'A');
            }
          }
          return row;
        }) as never;
        return query;
      }) as never);
      try {
        const first = caller.run('A', () =>
          call(service, world, a.move, ADMIN_A, a.upload ?? false),
        );
        barrier.setFirstDone(first);
        const second = caller.run('B', () =>
          call(service, world, b.move, ADMIN_B, b.upload ?? false),
        );
        const [answerA, answerB] = await Promise.allSettled([first, second]);
        return { answerA, answerB, seen };
      } finally {
        spy.mockRestore();
      }
    };

    const storedRow = (id: Types.ObjectId) =>
      connection.collection('withdraws').findOne({ _id: id });
    const lockOf = async (world: World) =>
      (await connection.collection('users').findOne({ _id: world.memberId }))
        ?.withdraw_lock_seq;
    const audits = (world: World, action: string) =>
      connection
        .collection('admin_activity_events')
        .find(
          { entity_id: world.withdrawId.toHexString(), action },
          { projection: { _id: 0, actor_id: 1, metadata: 1 } },
        )
        .toArray();

    /** The reservation as the seed left it, or released exactly once. */
    const expectReservation = async (world: World, released: boolean) => {
      const coupon = await connection
        .collection('withdraw_fee_coupons')
        .findOne({ _id: world.couponId });
      expect(coupon?.quantity_used).toBe(
        released ? SEEDED_USED - 1 : SEEDED_USED,
      );
      expect(
        await connection
          .collection('withdraw_fee_coupon_redemptions')
          .countDocuments({ withdraw_id: world.withdrawId }),
      ).toBe(released ? 0 : 1);
      expect(
        await connection
          .collection('gogopass_benefit_redemptions')
          .countDocuments({ withdraw_id: world.withdrawId }),
      ).toBe(released ? 0 : 1);
      expect(
        await audits(world, 'withdraw.gogopass_benefit.released'),
      ).toHaveLength(released ? 1 : 0);
      expect(await audits(world, 'withdraw.fee_coupon.restored')).toHaveLength(
        released ? 1 : 0,
      );
    };

    /**
     * What one winning `move` by `winner` leaves: the row and its half in the
     * target status, one status_changed row by the winner, the lock raised
     * once for an approval or a return, the reservation released once for a
     * rejection or a return.
     */
    const expectOneTransition = async (
      world: World,
      from: string,
      move: Move,
      winner: Admin,
    ) => {
      const to = TARGET[move];
      const row = await storedRow(world.withdrawId);
      expect(row?.status).toBe(to);
      if (move === 'approve') expect(row?.approved_by).toBe(winner.id);
      else expect(row).not.toHaveProperty('approved_by');
      if (move === 'reject') {
        expect(row?.rejection_reason).toBe(REASON[winner.id]);
      } else {
        expect(row).not.toHaveProperty('rejection_reason');
      }
      if (move === 'return') {
        expect(row?.returned_by).toBe(winner.id);
        expect(row?.return_reason).toBe(REASON[winner.id]);
      } else {
        expect(row).not.toHaveProperty('returned_by');
      }
      expect((await storedRow(world.halfId))?.status).toBe(to);
      const changed = await audits(world, 'withdraw.status_changed');
      expect(changed).toEqual([
        expect.objectContaining({
          actor_id: winner.id,
          metadata: expect.objectContaining({
            from,
            to,
            companion_status_changes: 1,
          }),
        }),
      ]);
      expect(await lockOf(world)).toBe(
        move === 'reject' ? SEEDED_LOCK : SEEDED_LOCK + 1,
      );
      await expectReservation(world, move !== 'approve');
      const method = await connection
        .collection('withdrawmethods')
        .findOne({ _id: world.methodId });
      if (move === 'return') {
        expect(method?.needs_update_reason).toBe('transfer_returned');
      } else {
        expect(method).not.toHaveProperty('needs_update_reason');
      }
    };

    /** Both calls read the seeded status before either wrote, and the loser read again. */
    const expectBothReadTheSeed = (
      seen: Array<{ who: string | undefined; status: unknown }>,
      from: string,
      to: string,
    ) => {
      expect(seen.slice(0, 2).map((read) => read.status)).toEqual([from, from]);
      expect(new Set(seen.slice(0, 2).map((read) => read.who))).toEqual(
        new Set(['A', 'B']),
      );
      expect(seen.length).toBeGreaterThanOrEqual(3);
      expect(seen[seen.length - 1]?.status).toBe(to);
    };

    const transitionConflict = (from: string, to: string) =>
      expect.objectContaining({
        constructor: ConflictException,
        message: `Withdrawal status cannot change from ${from} to ${to}.`,
      });

    /** A fulfilled answer as a plain row (the service answers a document). */
    const fulfilledRow = (answer: PromiseSettledResult<unknown>): Row => {
      expect(answer.status).toBe('fulfilled');
      const value = (answer as PromiseFulfilledResult<unknown>).value as {
        toObject?: () => Row;
      };
      return value.toObject ? value.toObject() : (value as Row);
    };

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const hello = await connection.db.admin().command({ hello: 1 });
      if (connection.db.databaseName !== database || !hello.setName) {
        throw new Error(
          'This suite needs a loopback replica set and its own database; run it with npm run test:mongo -w gogocash-api.',
        );
      }
      withdrawModel = connection.model(
        Withdraw.name,
        WithdrawSchema,
      ) as unknown as AnyModel;
      userModel = connection.model(
        User.name,
        UserSchema,
      ) as unknown as AnyModel;
      couponModel = connection.model(
        WithdrawFeeCoupon.name,
        WithdrawFeeCouponSchema,
      ) as unknown as AnyModel;
      redemptionModel = connection.model(
        WithdrawFeeCouponRedemption.name,
        WithdrawFeeCouponRedemptionSchema,
      ) as unknown as AnyModel;
      slotModel = connection.model(
        GoGoPassBenefitRedemption.name,
        GoGoPassBenefitRedemptionSchema,
      ) as unknown as AnyModel;
      methodModel = connection.model(
        WithdrawMethod.name,
        WithdrawMethodSchema,
      ) as unknown as AnyModel;
      activityModel = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      ) as unknown as AnyModel;
      // The collections exist and carry their schema indexes (the unique
      // redemption and slot keys among them) before any transaction writes.
      for (const model of Object.values(connection.models)) {
        await model.createCollection();
        await model.createIndexes();
      }
      for (const key of ENV_OFF) {
        savedEnv.set(key, process.env[key]);
        delete process.env[key];
      }
    });

    afterAll(async () => {
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      if (connection) {
        try {
          await connection.dropDatabase();
        } finally {
          await connection.close();
        }
      }
    });

    beforeEach(() => {
      media.uploaded = [];
      media.deleted = [];
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    describe('approve and reject of one pending request', () => {
      it('approve first: the approval stands, the rejection is refused as a transition from approved, the lock is raised once and nothing is released', async () => {
        const world = await seed('pending');
        const { answerA, answerB, seen } = await race(
          world,
          { move: 'approve' },
          { move: 'reject' },
          'A first',
        );
        expect(fulfilledRow(answerA).status).toBe('approved');
        expect(answerB).toEqual({
          status: 'rejected',
          reason: transitionConflict('approved', 'rejected'),
        });
        expectBothReadTheSeed(seen, 'pending', 'approved');
        await expectOneTransition(world, 'pending', 'approve', ADMIN_A);
        expect(media.deleted).toEqual([]);
      }, 60_000);

      it('reject first: the rejection stands, the approval is refused as a transition from rejected, the lock is not raised and the reservation is released once', async () => {
        const world = await seed('pending');
        const { answerA, answerB, seen } = await race(
          world,
          { move: 'reject' },
          { move: 'approve' },
          'A first',
        );
        expect(fulfilledRow(answerA).status).toBe('rejected');
        expect(answerB).toEqual({
          status: 'rejected',
          reason: transitionConflict('rejected', 'approved'),
        });
        expectBothReadTheSeed(seen, 'pending', 'rejected');
        await expectOneTransition(world, 'pending', 'reject', ADMIN_A);
      }, 60_000);

      it(`moves once in each of ${ROUNDS} free rounds, whichever wins`, async () => {
        for (let round = 0; round < ROUNDS; round += 1) {
          const world = await seed('pending');
          const { answerA, answerB, seen } = await race(
            world,
            { move: 'approve' },
            { move: 'reject' },
            'free',
          );
          const settled = [answerA, answerB].map((answer) => answer.status);
          expect({ round, settled: settled.sort() }).toEqual({
            round,
            settled: ['fulfilled', 'rejected'],
          });
          const approveWon = answerA.status === 'fulfilled';
          expectBothReadTheSeed(
            seen,
            'pending',
            approveWon ? 'approved' : 'rejected',
          );
          expect(approveWon ? answerB : answerA).toEqual({
            status: 'rejected',
            reason: approveWon
              ? transitionConflict('approved', 'rejected')
              : transitionConflict('rejected', 'approved'),
          });
          await expectOneTransition(
            world,
            'pending',
            approveWon ? 'approve' : 'reject',
            approveWon ? ADMIN_A : ADMIN_B,
          );
        }
      }, 120_000);
    });

    describe('two approvals of one pending request', () => {
      it('with the stored slip: the second answers the approved row as a no-op replay, and the lock is raised once', async () => {
        const world = await seed('pending');
        const { answerA, answerB, seen } = await race(
          world,
          { move: 'approve' },
          { move: 'approve' },
          'A first',
        );
        expect(fulfilledRow(answerA)).toMatchObject({
          status: 'approved',
          approved_by: ADMIN_A.id,
        });
        expect(fulfilledRow(answerB)).toMatchObject({
          status: 'approved',
          approved_by: ADMIN_A.id,
        });
        expectBothReadTheSeed(seen, 'pending', 'approved');
        await expectOneTransition(world, 'pending', 'approve', ADMIN_A);
        expect(media.uploaded).toEqual([]);
      }, 60_000);

      it('each with an upload: the first slip stands, the second is refused as immutable evidence and only its own upload is deleted', async () => {
        const world = await seed('pending', { slip: false });
        const { answerA, answerB, seen } = await race(
          world,
          { move: 'approve', upload: true },
          { move: 'approve', upload: true },
          'A first',
        );
        const slipA = uploadOf(ADMIN_A);
        const slipB = uploadOf(ADMIN_B);
        expect(slipA).toEqual(expect.any(String));
        expect(slipB).toEqual(expect.any(String));
        expect(fulfilledRow(answerA).slip_file).toBe(slipA);
        expect(answerB).toEqual({
          status: 'rejected',
          reason: expect.objectContaining({
            constructor: ConflictException,
            message:
              'Payout evidence is immutable once attached. Use a dedicated correction workflow.',
          }),
        });
        expectBothReadTheSeed(seen, 'pending', 'approved');
        expect((await storedRow(world.withdrawId))?.slip_file).toBe(slipA);
        expect(media.deleted).toEqual([slipB]);
        await expectOneTransition(world, 'pending', 'approve', ADMIN_A);
        expect(await audits(world, 'withdraw.slip_updated')).toEqual([
          expect.objectContaining({
            actor_id: ADMIN_A.id,
            metadata: expect.objectContaining({ slip_file: slipA }),
          }),
        ]);
      }, 60_000);

      it(`moves once in each of ${ROUNDS} free rounds`, async () => {
        for (let round = 0; round < ROUNDS; round += 1) {
          const world = await seed('pending');
          const { answerA, answerB, seen } = await race(
            world,
            { move: 'approve' },
            { move: 'approve' },
            'free',
          );
          const winner = (await storedRow(world.withdrawId))?.approved_by;
          expect({ round, both: [answerA.status, answerB.status] }).toEqual({
            round,
            both: ['fulfilled', 'fulfilled'],
          });
          expectBothReadTheSeed(seen, 'pending', 'approved');
          await expectOneTransition(
            world,
            'pending',
            'approve',
            winner === ADMIN_A.id ? ADMIN_A : ADMIN_B,
          );
        }
      }, 120_000);
    });

    describe('two rejections of one pending request', () => {
      it('the second answers the rejected row with the first reason as a no-op replay; the reservation is released once and the lock not raised', async () => {
        const world = await seed('pending');
        const { answerA, answerB, seen } = await race(
          world,
          { move: 'reject' },
          { move: 'reject' },
          'A first',
        );
        expect(fulfilledRow(answerA)).toMatchObject({
          status: 'rejected',
          rejection_reason: REASON[ADMIN_A.id],
        });
        expect(fulfilledRow(answerB)).toMatchObject({
          status: 'rejected',
          rejection_reason: REASON[ADMIN_A.id],
        });
        expectBothReadTheSeed(seen, 'pending', 'rejected');
        await expectOneTransition(world, 'pending', 'reject', ADMIN_A);
      }, 60_000);

      it(`moves once in each of ${ROUNDS} free rounds`, async () => {
        for (let round = 0; round < ROUNDS; round += 1) {
          const world = await seed('pending');
          const { answerA, answerB, seen } = await race(
            world,
            { move: 'reject' },
            { move: 'reject' },
            'free',
          );
          expect({ round, both: [answerA.status, answerB.status] }).toEqual({
            round,
            both: ['fulfilled', 'fulfilled'],
          });
          const reason = (await storedRow(world.withdrawId))?.rejection_reason;
          expectBothReadTheSeed(seen, 'pending', 'rejected');
          await expectOneTransition(
            world,
            'pending',
            'reject',
            reason === REASON[ADMIN_A.id] ? ADMIN_A : ADMIN_B,
          );
        }
      }, 120_000);
    });

    describe('two returns of one approved request', () => {
      it('the second answers the returned row as a no-op replay and deletes only its own unused evidence; lock raised once, reservation released once, the saved method flagged', async () => {
        const world = await seed('approved');
        const { answerA, answerB, seen } = await race(
          world,
          { move: 'return', upload: true },
          { move: 'return', upload: true },
          'A first',
        );
        const evidenceA = uploadOf(ADMIN_A);
        const evidenceB = uploadOf(ADMIN_B);
        expect(evidenceA).toEqual(expect.any(String));
        expect(evidenceB).toEqual(expect.any(String));
        expect(fulfilledRow(answerA)).toMatchObject({
          status: 'returned',
          returned_by: ADMIN_A.id,
        });
        expect(fulfilledRow(answerB)).toMatchObject({
          status: 'returned',
          returned_by: ADMIN_A.id,
        });
        expectBothReadTheSeed(seen, 'approved', 'returned');
        expect((await storedRow(world.withdrawId))?.return_evidence_file).toBe(
          evidenceA,
        );
        expect(media.deleted).toEqual([evidenceB]);
        await expectOneTransition(world, 'approved', 'return', ADMIN_A);
      }, 60_000);

      it(`moves once in each of ${ROUNDS} free rounds`, async () => {
        for (let round = 0; round < ROUNDS; round += 1) {
          media.uploaded = [];
          media.deleted = [];
          const world = await seed('approved');
          const { answerA, answerB, seen } = await race(
            world,
            { move: 'return', upload: true },
            { move: 'return', upload: true },
            'free',
          );
          expect({ round, both: [answerA.status, answerB.status] }).toEqual({
            round,
            both: ['fulfilled', 'fulfilled'],
          });
          const row = await storedRow(world.withdrawId);
          const winner = row?.returned_by === ADMIN_A.id ? ADMIN_A : ADMIN_B;
          const loser = winner === ADMIN_A ? ADMIN_B : ADMIN_A;
          expect(media.deleted).toEqual([uploadOf(loser)]);
          expect(row?.return_evidence_file).toBe(uploadOf(winner));
          expectBothReadTheSeed(seen, 'approved', 'returned');
          await expectOneTransition(world, 'approved', 'return', winner);
        }
      }, 120_000);
    });

    /*
     * The CAS filter, alone. The transaction's read of the row answers it
     * with `status: 'pending'` while the stored row is already settled, and
     * nothing else writes: no write conflict, no retry. Only the status in
     * the compare-and-set refuses the write.
     */
    describe('a stale status read in the transaction (the CAS filter)', () => {
      it.each([
        ['approve', 'rejected'],
        ['reject', 'approved'],
      ] as const)(
        '%s over a row stored %s is refused as changed, and the lock, row, reservation and audit log stay as seeded',
        async (move, storedStatus) => {
          const world = await seed(storedStatus, { half: false });
          const seededRow = await storedRow(world.withdrawId);
          const service = buildService();
          let reads = 0;
          const realFindById = withdrawModel.findById.bind(withdrawModel);
          jest.spyOn(withdrawModel, 'findById').mockImplementation(((
            ...args: Parameters<AnyModel['findById']>
          ) => {
            const query = realFindById(...args);
            const realExec = query.exec.bind(query);
            query.exec = (async () => {
              const row = (await realExec()) as { status?: unknown } | null;
              if (query.getOptions().session && row) {
                reads += 1;
                // Read before another admin settled it: still pending.
                expect(row.status).toBe(storedStatus);
                row.status = 'pending';
              }
              return row;
            }) as never;
            return query;
          }) as never);

          await expect(
            call(service, world, move, ADMIN_A, false),
          ).rejects.toEqual(
            expect.objectContaining({
              constructor: ConflictException,
              message:
                'The withdrawal changed while you were editing. Refresh and try again.',
            }),
          );
          // One attempt: a retry would have read the settled row and been
          // refused by the transition check instead.
          expect(reads).toBe(1);
          expect(await storedRow(world.withdrawId)).toEqual(seededRow);
          expect(await lockOf(world)).toBe(SEEDED_LOCK);
          await expectReservation(world, false);
          expect(
            await connection
              .collection('admin_activity_events')
              .countDocuments({ entity_id: world.withdrawId.toHexString() }),
          ).toBe(0);
        },
        30_000,
      );
    });
  },
);
