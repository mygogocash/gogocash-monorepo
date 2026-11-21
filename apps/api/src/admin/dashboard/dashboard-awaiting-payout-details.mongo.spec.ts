import mongoose, { Connection, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { MongoDashboardMembersAdapter } from './dashboard-members.mongo.adapter';
import { MongoDashboardEngagementAdapter } from './dashboard-engagement.mongo.adapter';
import { MongoDashboardMoneyAdapter } from './dashboard-money.mongo.adapter';
import { DashboardService } from './dashboard.service';

/*
 * #4965: the money waiting on member bank details, on a real MongoDB. The
 * unit spec pins the stages the read sends; this runs them on stored
 * withdrawals and checks what the Platform dashboard's task shows: one line
 * per currency, each request cut to 2 decimals before the sum, a request and
 * its MyCashback companion counted once (#5130 review M1), every live half
 * added whatever its own status or market (round 1 review L3), voided rows
 * and other statuses left out, the admin's country scope, and an index under
 * the read and under each half's look-up.
 *
 * Lean CI skip, as the other *.mongo.spec.ts suites: set QA_LOCAL_MONGO_URI
 * to a loopback mongodb:// URI to run it, or use
 * `npm run test:mongo -w gogocash-api -- <this path>`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const AWAITING = 'awaiting_payout_details';
const CREATED = new Date('2026-10-20T03:00:00.000Z');

const thailand: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const vietnam: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};

type Row = Record<string, unknown>;

/** A stored withdrawal; a field set to undefined is left off the row. */
function withdrawal(fields: Row): Row {
  return Object.fromEntries(
    Object.entries({
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(),
      status: AWAITING,
      method: 'bank_transfer',
      currency: 'THB',
      market: 'TH',
      mycashback_voided_at: null,
      createdAt: CREATED,
      ...fields,
    }).filter(([, value]) => value !== undefined),
  );
}

/** `count` requests of `amount` each, in one currency and market. */
function requests(
  count: number,
  amount: number,
  currency: string,
  market: string,
): Row[] {
  return Array.from({ length: count }, () =>
    withdrawal({ amount_total: amount, currency, market }),
  );
}

/** 100 Thai requests of 10.559 THB and 50 Vietnamese ones of 1.999 USD. */
function oneHundredFifty(): Row[] {
  return [
    ...requests(100, 10.559, 'THB', 'TH'),
    ...requests(50, 1.999, 'USD', 'VN'),
  ];
}

describeLocalMongo(
  'Waiting on member bank details on a real MongoDB (#4965)',
  () => {
    const databaseName = `gogocash_dashboard_awaiting_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let service: DashboardService;
    /** Every pipeline the withdrawals model was sent, in order. */
    let sent: unknown[][];

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, databaseName))
        .asPromise();
      const withdrawModel = connection.model('Withdraw', WithdrawSchema);
      await connection.createCollection('withdraws');
      // The two schema indexes that lead on `status` (`money-collection-index`
      // migration), so the plan below is the one production gets.
      await connection
        .collection('withdraws')
        .createIndex(
          { status: 1, createdAt: -1 },
          { name: 'status_1_createdAt_-1' },
        );
      await connection
        .collection('withdraws')
        .createIndex(
          { market: 1, status: 1, createdAt: -1 },
          { name: 'market_1_status_1_createdAt_-1' },
        );
      // The schema index a request's MyCashback half is found by.
      await connection
        .collection('withdraws')
        .createIndex(
          { parent_withdraw_id: 1, status: 1 },
          { name: 'parent_withdraw_id_1_status_1' },
        );
      const aggregate = withdrawModel.aggregate.bind(withdrawModel);
      const recorded = {
        aggregate: (pipeline: unknown[], options?: unknown) => {
          sent.push(pipeline);
          return aggregate(pipeline as never, options as never);
        },
        countDocuments: async () => 0,
        distinct: async () => [],
      };
      const empty = {
        countDocuments: async () => 0,
        aggregate: async () => [{}],
        distinct: async () => [],
      };
      service = new DashboardService(
        new MongoDashboardMembersAdapter(
          empty as never,
          empty as never,
          empty as never,
          empty as never,
          empty as never,
          recorded as never,
        ),
        new MongoDashboardMoneyAdapter(empty as never, recorded as never),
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
      sent = [];
      await connection.collection('withdraws').deleteMany({});
    });

    afterAll(async () => {
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
    });

    async function seed(rows: Row[]) {
      await connection.collection('withdraws').insertMany(rows);
    }

    it('gives 150 waiting requests in two currencies two lines: each request cut to 2 decimals before the sum, never added across currencies', async () => {
      await seed(oneHundredFifty());

      const result = await service.getInsights('30d', HQ_ACCESS);

      // Cut: 100 x 10.55 and 50 x 1.99. Rounded would be 1,056.00 and 100.00;
      // one sum across both would be 1,154.50.
      expect(result.awaitingPayoutDetailsByCurrency).toEqual([
        { currency: 'THB', count: 100, total: 1055 },
        { currency: 'USD', count: 50, total: 99.5 },
      ]);
    });

    it('counts a request with its MyCashback companion once, adding both halves; a voided half, a self-voided request, a companion whose request is not waiting and other statuses add nothing', async () => {
      const withCompanion = new Types.ObjectId();
      const withVoidedHalf = new Types.ObjectId();
      const pendingParent = new Types.ObjectId();
      await seed([
        // One request: 1,000.559 cut to 1,000.55, plus its 200 THB half.
        withdrawal({ _id: withCompanion, amount_total: 1000.559 }),
        withdrawal({ parent_withdraw_id: withCompanion, amount_total: 200 }),
        // A Vietnamese request whose MyCashback half was voided (#4809).
        withdrawal({
          _id: withVoidedHalf,
          currency: 'USD',
          market: 'VN',
          amount_total: 12.349,
        }),
        withdrawal({
          parent_withdraw_id: withVoidedHalf,
          currency: 'USD',
          market: 'VN',
          amount_total: 5,
          mycashback_voided_at: new Date('2026-10-21T00:00:00.000Z'),
        }),
        // A request whose own void stamp is set holds no money (#4809).
        withdrawal({
          amount_total: 77,
          mycashback_voided_at: new Date('2026-10-21T00:00:00.000Z'),
        }),
        // A half left waiting while its request moved on is no request here.
        withdrawal({
          _id: pendingParent,
          status: 'pending',
          amount_total: 300,
        }),
        withdrawal({ parent_withdraw_id: pendingParent, amount_total: 99 }),
        withdrawal({ status: 'pending', amount_total: 500 }),
        withdrawal({ status: 'approved', amount_total: 600 }),
        // A legacy row: no void field and no market (Thailand's), a padded
        // lower-case code, 0.019 cut to 0.01.
        withdrawal({
          currency: ' thb ',
          market: undefined,
          mycashback_voided_at: undefined,
          amount_total: 0.019,
        }),
        // No currency on record: its own line, never THB.
        withdrawal({ currency: undefined, amount_total: 3.5 }),
      ]);

      const result = await service.getInsights('30d', HQ_ACCESS);

      expect(result.awaitingPayoutDetailsByCurrency).toEqual([
        // 1,000.55 + 200 + 0.01
        { currency: 'THB', count: 2, total: 1200.56 },
        { currency: 'UNKNOWN', count: 1, total: 3.5 },
        { currency: 'USD', count: 1, total: 12.34 },
      ]);
    });

    it("narrows to the admin's countries: Thailand also counts the rows with no market, Vietnam only its own, and a market asked for narrows head office", async () => {
      await seed([
        ...oneHundredFifty(),
        withdrawal({ market: undefined, amount_total: 0.019 }),
      ]);

      const thai = await service.getInsights('30d', thailand);
      const vietnamese = await service.getInsights('30d', vietnam);
      const headOfficeVietnam = await service.getInsights(
        '30d',
        HQ_ACCESS,
        'VN',
      );

      expect(thai.awaitingPayoutDetailsByCurrency).toEqual([
        { currency: 'THB', count: 101, total: 1055.01 },
      ]);
      expect(vietnamese.awaitingPayoutDetailsByCurrency).toEqual([
        { currency: 'USD', count: 50, total: 99.5 },
      ]);
      expect(headOfficeVietnam.awaitingPayoutDetailsByCurrency).toEqual([
        { currency: 'USD', count: 50, total: 99.5 },
      ]);
    });

    it("adds a request's live MyCashback half whatever the half's own status, as the admin list does: a half stored as 'Pending ' never moved with its request", async () => {
      const request = new Types.ObjectId();
      await seed([
        withdrawal({ _id: request, amount_total: 100 }),
        // The status move matches the exact status, so a padded one stayed.
        withdrawal({
          parent_withdraw_id: request,
          status: 'Pending ',
          amount_total: 50.009,
        }),
      ]);

      const result = await service.getInsights('30d', HQ_ACCESS);

      // 100 + 50.00, one request.
      expect(result.awaitingPayoutDetailsByCurrency).toEqual([
        { currency: 'THB', count: 1, total: 150 },
      ]);
    });

    it("adds the half of a Vietnamese request stored with no market (before #1890) to a Vietnamese admin's figure, and leaves both out of a Thai admin's", async () => {
      const request = new Types.ObjectId();
      await seed([
        withdrawal({
          _id: request,
          currency: 'USD',
          market: 'VN',
          amount_total: 10,
        }),
        withdrawal({
          parent_withdraw_id: request,
          currency: 'USD',
          market: undefined,
          amount_total: 2.509,
        }),
      ]);

      const vietnamese = await service.getInsights('30d', vietnam);
      const thai = await service.getInsights('30d', thailand);

      expect(vietnamese.awaitingPayoutDetailsByCurrency).toEqual([
        { currency: 'USD', count: 1, total: 12.5 },
      ]);
      expect(thai.awaitingPayoutDetailsByCurrency).toEqual([]);
    });

    it('adds a half only while its money is still to be sent (pending or waiting on bank details, any case or spacing): a released half, a settled one (approved, paid, completed) or one outside the vocabulary adds nothing', async () => {
      const halves: [string, number][] = [
        ['rejected', 10],
        ['Returned ', 20],
        // Legacy, not in the withdrawal vocabulary: never held.
        ['cancelled', 30],
        // Settled on its own: the money already left GoGoCash.
        ['approved', 40.009],
        [' PAID ', 5],
        ['completed', 6],
        // Still to be sent, padded and in another case.
        [' Awaiting_Payout_Details ', 7.009],
      ];
      const rows: Row[] = [];
      halves.forEach(([status, amount], i) => {
        const request = new Types.ObjectId();
        rows.push(withdrawal({ _id: request, amount_total: (i + 1) * 100 }));
        rows.push(
          withdrawal({
            parent_withdraw_id: request,
            status,
            amount_total: amount,
          }),
        );
      });
      await seed(rows);

      const result = await service.getInsights('30d', HQ_ACCESS);

      // 100 + 200 + ... + 700, plus the one half still to be sent (7.00).
      expect(result.awaitingPayoutDetailsByCurrency).toEqual([
        { currency: 'THB', count: 7, total: 2807 },
      ]);
    });

    it('answers an empty list when nothing waits, whatever else is stored', async () => {
      await seed([withdrawal({ status: 'pending', amount_total: 10 })]);

      const result = await service.getInsights('30d', HQ_ACCESS);

      expect(result.awaitingPayoutDetailsByCurrency).toEqual([]);
    });

    it.each([
      ['head office', HQ_ACCESS],
      ['a Thai admin', thailand],
    ])(
      'reads through an index for %s, never a collection scan',
      async (_label, access) => {
        await seed(oneHundredFifty());

        await service.getInsights('30d', access);

        // The second withdrawals read is the bank-details one (the first is the
        // status buckets, unchanged).
        expect(sent).toHaveLength(2);
        const explained = (await connection
          .collection('withdraws')
          .aggregate(sent[1] as never[])
          .explain('executionStats')) as { stages?: Row[] };
        const plan = JSON.stringify(explained);
        expect(plan).toContain('"IXSCAN"');
        expect(plan).not.toContain('"COLLSCAN"');
        // Each request's MyCashback halves are found through their index.
        const lookup = (explained.stages ?? []).find(
          (stage) => '$lookup' in stage,
        );
        expect(lookup).toMatchObject({
          collectionScans: 0,
          indexesUsed: ['parent_withdraw_id_1_status_1'],
        });
      },
    );
  },
);
