import mongoose, { Connection, Model, Types } from 'mongoose';

import { MongoAlertDigestsAdapter } from 'src/ops-alert/alert-digests.mongo.adapter';
import { WithdrawSlaReminderService } from 'src/ops-alert/withdraw-sla-reminder.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { UserSchema } from 'src/user/schemas/user.schema';
import { WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { AdminService } from './admin.service';
import { MongoDashboardMembersAdapter } from './dashboard/dashboard-members.mongo.adapter';
import { MongoDashboardEngagementAdapter } from './dashboard/dashboard-engagement.mongo.adapter';
import { MongoDashboardMoneyAdapter } from './dashboard/dashboard-money.mongo.adapter';
import { DashboardService } from './dashboard/dashboard.service';
import { HQ_ACCESS } from './scope/admin-geo-scope';

/*
 * #4809, with the rule #4965 set for page 7: which MyCashback halves are part
 * of the money still to be sent, on a real MongoDB with the real schema. One
 * set of stored withdrawals is read by the four surfaces that state it: the
 * ops SLA reminder (the amount ops wire), the admin withdrawal list (the
 * amount cell's half), the list's Pending card, and page 7's "Waiting on
 * member bank details" figure. They must add the same halves: under a
 * request still to be sent, a live half adds only while its own money is
 * still to be sent (pending or awaiting payout details, any case or spacing).
 * The unit specs pin each surface's logic; this pins the reads (the list's
 * and the summary's projections, a padded status as Mongo stores it).
 *
 * Lean CI skip, as the other *.mongo.spec.ts suites: set QA_LOCAL_MONGO_URI
 * to a loopback mongodb:// URI to run it, or use
 * `npm run test:mongo -w gogocash-api -- <this path>`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

/** Every request: 500 THB before a 10 THB fee; every half: 40 THB. */
const REQUEST = 500;
const FEE = 10;
const HALF = 40;
/** Old enough that every pending request is overdue at `NOW`. */
const CREATED = new Date('2026-09-01T03:00:00.000Z');
const NOW = new Date('2026-09-10T03:00:00.000Z');

/** The half statuses stored, and whether that half's money is still to be sent. */
const HALF_STATUSES: ReadonlyArray<readonly [string, boolean]> = [
  ['pending', true],
  ['awaiting_payout_details', true],
  [' Pending ', true],
  ['AWAITING_PAYOUT_DETAILS ', true],
  ['rejected', false],
  ['returned', false],
  ['approved', false],
  ['paid', false],
  ['completed', false],
  [' Approved ', false],
  ['cancelled', false],
];

function withdrawal(fields: Row): Row {
  return {
    _id: new Types.ObjectId(),
    user_id: new Types.ObjectId(),
    method: 'bank_transfer',
    currency: 'THB',
    market: 'TH',
    bank_name: 'KBANK',
    mycashback_voided_at: null,
    createdAt: CREATED,
    ...fields,
  };
}

/** A request in `status` with one live half stored as `halfStatus`. */
function requestWithHalf(status: string, halfStatus: string) {
  const request = withdrawal({
    status,
    amount_total: REQUEST,
    withdraw_fee_final: FEE,
  });
  const half = withdrawal({
    status: halfStatus,
    parent_withdraw_id: request._id,
    amount_total: HALF,
    amount_net: HALF,
    withdraw_fee_final: 0,
  });
  return { request, half };
}

describeLocalMongo(
  'MyCashback halves still to be sent, on a real MongoDB (#4809, the #4965 rule)',
  () => {
    const databaseName = `gogocash_withdraw_halves_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let withdrawModel: Model<Row>;
    let admin: AdminService;
    let dashboard: DashboardService;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, databaseName))
        .asPromise();
      withdrawModel = connection.model<Row>('Withdraw', WithdrawSchema);
      // The list populates each request's member.
      const userModel = connection.model('User', UserSchema);
      await connection.createCollection('withdraws');
      await connection.createCollection('users');
      await Promise.all([withdrawModel.init(), userModel.init()]);

      // Only what the list and the summary read: the withdrawals model,
      // second in AdminService's constructor (`@InjectModel(Withdraw.name)`).
      const adminArgs: unknown[] = [];
      adminArgs[1] = withdrawModel;
      admin = Reflect.construct(AdminService, adminArgs) as AdminService;

      const empty = {
        countDocuments: async () => 0,
        aggregate: async () => [{}],
        distinct: async () => [],
      };
      const withdrawReads = {
        aggregate: withdrawModel.aggregate.bind(withdrawModel),
        countDocuments: async () => 0,
        distinct: async () => [],
      };
      dashboard = new DashboardService(
        new MongoDashboardMembersAdapter(
          empty as never,
          empty as never,
          empty as never,
          empty as never,
          empty as never,
          withdrawReads as never,
        ),
        new MongoDashboardMoneyAdapter(empty as never, withdrawReads as never),
        new MongoDashboardEngagementAdapter(
          empty as never,
          empty as never,
          empty as never,
          { aggregate: async () => [] } as never,
          empty as never,
        ),
        {
          get: async () => ({ cached: true }),
          set: async () => undefined,
        } as never,
      );
    });

    beforeEach(async () => {
      await connection.collection('withdraws').deleteMany({});
    });

    afterAll(async () => {
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
    });

    it('gives the SLA reminder, the list, its Pending card and page 7 the same halves: under a request still to be sent, only a half still to be sent adds', async () => {
      const pending = HALF_STATUSES.map(([halfStatus, unsent]) => ({
        ...requestWithHalf('pending', halfStatus),
        unsent,
      }));
      const waiting = HALF_STATUSES.map(([halfStatus, unsent]) => ({
        ...requestWithHalf('awaiting_payout_details', halfStatus),
        unsent,
      }));
      // A settled request keeps its live half, as before.
      const settled = requestWithHalf('approved', 'approved');
      await connection
        .collection('withdraws')
        .insertMany(
          [...pending, ...waiting, settled].flatMap(({ request, half }) => [
            request,
            half,
          ]),
        );

      // The ops SLA reminder: one email per pending request, its wire amount.
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' as const });
      const reminder = new WithdrawSlaReminderService(
        new MongoAlertDigestsAdapter(
          {} as never,
          {} as never,
          withdrawModel as never,
          {} as never,
        ),
        { dispatch } as never,
      );
      await expect(reminder.sweepAndAlert(NOW)).resolves.toEqual({
        alerted: pending.length,
        status: 'sent',
      });
      const wired = new Map<string, string>(
        dispatch.mock.calls.map(([input]) => [
          String(input.occurrenceId),
          String(input.vars.amount),
        ]),
      );
      expect(
        pending.map(({ request }) => wired.get(String(request._id))),
      ).toEqual(pending.map(({ unsent }) => (unsent ? '530.00' : '490.00')));

      // The admin list: the half its amount cell adds, per request.
      const list = await admin.getWithdrawAll(
        1,
        100,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        HQ_ACCESS,
      );
      const listed = new Map(
        (list.data as Row[]).map((row) => [String(row._id), row]),
      );
      expect(listed.size).toBe(pending.length + waiting.length + 1);
      for (const { request, half, unsent } of [...pending, ...waiting]) {
        const companion = listed.get(String(request._id))
          ?.mycashback_companion as Row | undefined;
        expect([half.status, companion?._id ?? null]).toEqual([
          half.status,
          unsent ? half._id : null,
        ]);
      }
      expect(
        (listed.get(String(settled.request._id))?.mycashback_companion as Row)
          ?._id,
      ).toEqual(settled.half._id);

      // The list's Pending card: the same wire amounts, added up.
      const unsentPending = pending.filter(({ unsent }) => unsent).length;
      const summary = await admin.getWithdrawSummary(undefined, HQ_ACCESS);
      expect(summary.pending).toMatchObject({
        count: pending.length,
        totalThb: pending.length * (REQUEST - FEE) + unsentPending * HALF,
      });
      expect(summary.transferred).toMatchObject({
        count: 1,
        totalThb: REQUEST + HALF - FEE,
      });

      // Page 7: the waiting requests' money before the fee, with the same
      // halves the list folds into those requests (whole baht here, so the
      // sum is exact).
      let listedWaitingGross = 0;
      for (const { request } of waiting) {
        const row = listed.get(String(request._id)) as Row;
        const companion = row.mycashback_companion as Row | undefined;
        listedWaitingGross +=
          Number(row.amount_total) + Number(companion?.amount_total ?? 0);
      }
      expect(listedWaitingGross).toBe(
        waiting.length * REQUEST +
          waiting.filter(({ unsent }) => unsent).length * HALF,
      );
      const insights = await dashboard.getInsights('30d', HQ_ACCESS);
      expect(insights.awaitingPayoutDetailsByCurrency).toEqual([
        { currency: 'THB', count: waiting.length, total: listedWaitingGross },
      ]);
    });
  },
);
