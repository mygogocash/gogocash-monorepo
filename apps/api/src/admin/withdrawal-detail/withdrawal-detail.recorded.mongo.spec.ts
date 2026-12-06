import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { Types, type Connection } from 'mongoose';

import { ADMIN_AGENT_HEADER } from '@gogocash/contracts';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import {
  commandLog,
  failPromiseOn,
  failQueryOn,
  hexId,
  injectedFailures,
  loggedLines,
  plainRow,
  type Row,
  type Setup,
} from '../member-summary/testing/recorded-reads';
import { WithdrawalDetailController } from './withdrawal-detail.controller';
import { WITHDRAWAL_DETAIL_PORT_PROVIDER } from './withdrawal-detail.mongo.adapter';
import { WithdrawalDetailService } from './withdrawal-detail.service';

/**
 * #6402 Part 4c: what clients see from `GET /admin/withdrawals/:id`, recorded
 * on the code BEFORE `withdrawal-detail/` moves behind the data-access layer
 * (Part 6). The real controller and service on a real MongoDB
 * (`npm run test:mongo`; skipped unless QA_LOCAL_MONGO_URI is a loopback URI),
 * a frozen clock, a stubbed `AuthAdminGuard` and the real `RolesGuard`. The
 * rate limit and the agent budget are stubbed, as the dashboard, missing
 * orders and tracking links recordings do: a recording run sends far more than
 * 60 calls and the guards read the clock the harness has frozen.
 *
 * Every step records the answer, the rows it changed in `withdraws` (read
 * through a second connection that does not monitor commands), the new rows
 * in `admin_activity_events`, every `Logger` line of all six levels, the
 * failures it injected, and every command sent to `withdraws` (whole texts,
 * see `member-summary/testing/recorded-reads.ts`).
 *
 * Every row is synthetic: ids start `4c0a`, members `4c0b`, and the payout
 * detail on a row (account, name, bank, slip, notes) is plainly fake text that
 * the answer must never carry. Each step starts from a state it names: the
 * caller is a head-office Super Admin unless the step changes it, the seeds
 * are never changed by a step (a step that needs more rows adds them and takes
 * them away again), so a step runs alone as well as in the whole file.
 */

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const at = (iso: string) => new Date(iso);
const wid = (n: number) => new Types.ObjectId(hexId('4c0a', n));
const uid = (n: number) => new Types.ObjectId(hexId('4c0b', n));
/** The id of withdrawal `n` as it is typed in a path. */
const typed = (n: number) => hexId('4c0a', n);

const WITHDRAWS = 'withdraws';

/** A parent withdrawal on its own member, so no unique index meets another row. */
const parent = (n: number, over: Row = {}): Row =>
  plainRow({
    _id: wid(n),
    user_id: uid(n),
    status: 'pending',
    method: 'bank_transfer',
    currency: 'THB',
    amount_total: 1000,
    amount_net: 975,
    market: 'TH',
    withdraw_mode: 'auto',
    createdAt: at('2026-11-10T03:00:00.000Z'),
    updatedAt: at('2026-11-10T04:00:00.000Z'),
    ...over,
  });

/** The MyCashback companion `n` of withdrawal `of`, live unless `over` voids it. */
const companion = (n: number, of: number, over: Row = {}): Row =>
  plainRow({
    _id: wid(n),
    user_id: uid(of),
    parent_withdraw_id: wid(of),
    status: 'pending',
    method: 'bank_transfer',
    currency: 'THB',
    amount_total: 50,
    amount_net: 50,
    market: 'TH',
    mycashback_voided_at: null,
    createdAt: at('2026-11-10T03:00:00.000Z'),
    updatedAt: at('2026-11-10T04:00:00.000Z'),
    ...over,
  });

const WITHDRAWALS: Row[] = [
  // 1: the baseline. Amounts above two decimals (cut, never rounded), a create
  // time one millisecond before Bangkok midnight and an update time on it, and
  // payout detail the answer must not carry.
  parent(1, {
    amount_total: 1000.239,
    amount_net: 975.999,
    createdAt: at('2026-11-14T16:59:59.999Z'),
    updatedAt: at('2026-11-14T17:00:00.000Z'),
    account_number: 'SYNTHETIC-ACCOUNT-0001',
    account_name: 'Synthetic Payee',
    bank_name: 'Synthetic Bank',
    slip_file: 'synthetic-slip.png',
    flag_reason: 'synthetic flag note',
    rejection_reason: 'synthetic reason',
    payout_correction_note: 'synthetic correction note',
    payout_correction_previous_account_number: 'SYNTHETIC-PREVIOUS-0001',
  }),
  // 2: a legacy row with no market, a lower-case currency, a companion whose
  // void stamp field is absent (a legacy companion).
  parent(2, {
    market: undefined,
    status: 'paid',
    method: 'minipay',
    currency: 'thb',
    amount_total: 500,
    amount_net: 480,
  }),
  // 3: another market, and a companion that was voided.
  parent(3, {
    market: 'VN',
    status: 'approved',
    method: 'on_chain',
    currency: 'USD',
    amount_total: 25.5,
    amount_net: 25,
  }),
  // 4: a market stored as a country name, and a status, a method and a
  // currency that are not tokens the answer names.
  parent(4, {
    market: 'Vietnam',
    status: 'processing',
    method: 'cash_in_hand',
    currency: 'N/A',
  }),
  // 5: a lower-case market, a rejection with its code, flagged, manual.
  parent(5, {
    market: 'th',
    status: 'rejected',
    rejection_code: 'payout_details_expired',
    flagged: true,
    withdraw_mode: 'manual',
  }),
  // 6: a payout correction: allowed field names (one twice) and a field name
  // that is not allowed, with its expiry.
  parent(6, {
    status: 'awaiting_payout_details',
    payout_correction_fields: [
      'account_number',
      'bank_name',
      'not_a_field',
      'account_number',
    ],
    payout_correction_expires_at: at('2026-11-20T17:30:00.000Z'),
  }),
  // 7, 8, 9: a companion whose amount is 0, is text, and is missing.
  parent(7),
  parent(8),
  parent(9),
  // 10: no companion of its own while others have one.
  parent(10),
  // 11: no member id. 12: no create time.
  parent(11, { user_id: undefined }),
  parent(12, { createdAt: undefined }),
  // 13: an explicit null parent marker is still a parent.
  parent(13, { parent_withdraw_id: null }),
  // 14: no update time.
  parent(14, { updatedAt: undefined }),
  // 15: a market no country team has.
  parent(15, { market: 'Narnia' }),
  // 16: a payout correction with fields and no expiry.
  parent(16, {
    status: 'awaiting_payout_details',
    payout_correction_fields: ['account_name'],
  }),
  // 17: an update time that is not a date, and amounts stored as text.
  parent(17, {
    updatedAt: 'not a date',
    amount_total: '100.505',
    amount_net: '90.5',
  }),
  // 18: no amounts at all.
  parent(18, { amount_total: undefined, amount_net: undefined }),
  // 19: a market that is blank text, which reads as Thailand.
  parent(19, { market: '   ' }),
  // Companions.
  companion(101, 1, { amount_total: 50.509 }),
  companion(102, 2, { mycashback_voided_at: undefined, amount_total: 20 }),
  companion(103, 3, {
    mycashback_voided_at: at('2026-11-12T00:00:00.000Z'),
    amount_total: 7,
  }),
  companion(107, 7, { amount_total: 0 }),
  companion(108, 8, { amount_total: '45.5' }),
  companion(109, 9, { amount_total: undefined }),
];

const get = (
  id: string,
  headers?: Record<string, string>,
): RecordedRequest => ({
  method: 'GET',
  path: `/admin/withdrawals/${id}`,
  ...(headers ? { headers } : {}),
});

type Step = {
  n: string;
  slug: string;
  request: RecordedRequest;
  setup?: Setup;
};

@Module({
  imports: [
    AdminScopeModule,
    MongooseModule.forFeature([
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
  ],
  controllers: [WithdrawalDetailController],
  providers: [
    WithdrawalDetailService,
    // #6402 Part 6: the detail's reads go through their port.
    WITHDRAWAL_DETAIL_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
  ],
})
class WithdrawalDetailRecordedModule {}

describeLocalMongo(
  'admin withdrawal detail route, recorded responses (#6402 Part 4c)',
  () => {
    const connRef = (): Connection => connection();
    const secondRef = (): Connection => second;
    let second: Connection;
    const caller: Record<string, unknown> = {};
    const injected = injectedFailures();

    const { replay, connection } = useAdminSlice(
      'admin-withdrawal-detail',
      baseMongoUri!,
      {
        module: WithdrawalDetailRecordedModule,
        guards: [AuthAdminGuard, WebMcpBudgetGuard, RateLimitGuard],
        user: caller,
        mongo: { monitorCommands: true },
        effects: {
          commands: commandLog(connRef, () => [WITHDRAWS]),
          logs: loggedLines(),
          injected: injected.source,
          withdraws: changedRowsIn(secondRef, WITHDRAWS),
        },
      },
    );

    const rowsOf = (name: string) => connection().collection(name);

    const resetCaller = () => {
      for (const field of Object.keys(caller)) delete caller[field];
      Object.assign(caller, structuredClone(RECORDED_HQ_ADMIN), {
        username: 'recorder@example.invalid',
      });
    };

    beforeAll(async () => {
      second = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().name),
        )
        .asPromise();
      // Every collection and unique index exists before a seed is written.
      for (const model of [Withdraw, AdminActivityEvent]) {
        await connection().model(model.name).createIndexes();
      }
      await rowsOf(WITHDRAWS).insertMany(
        WITHDRAWALS.map((row) => ({ ...row })),
      );
    });

    beforeEach(resetCaller);

    afterAll(async () => {
      await second?.close();
    });

    // ---- caller -------------------------------------------------------------
    const asRole =
      (role: string, extra: Row = {}): Setup =>
      () => {
        caller.role = role;
        Object.assign(caller, extra);
      };
    const withNoRole: Setup = () => {
      delete caller.role;
    };
    const asScope =
      (scope: Record<string, unknown>): Setup =>
      () => {
        caller.scope = scope;
      };
    const withClaims =
      (claims: Row): Setup =>
      () => {
        for (const [key, value] of Object.entries(claims)) {
          if (value === undefined) delete caller[key];
          else caller[key] = value;
        }
      };

    // ---- store failures -----------------------------------------------------
    /** The `nth` `findOne` on the withdrawals fails when its answer is awaited. */
    const failRead =
      (nth: 1 | 2): Setup =>
      () => {
        let seen = 0;
        return failQueryOn(connection().model(Withdraw.name), 'findOne', {
          when: () => {
            seen += 1;
            return seen === nth;
          },
          note: () =>
            injected.note({ model: 'Withdraw', method: 'findOne', call: nth }),
        });
      };
    /** The access-log write fails with a rejected promise. */
    const failAccessLog: Setup = () =>
      failPromiseOn(connection().model(AdminActivityEvent.name), 'create', {
        note: () =>
          injected.note({ model: 'AdminActivityEvent', method: 'create' }),
      });

    const STEPS: Step[] = [
      // -- the answer ---------------------------------------------------------
      {
        n: '01',
        slug: 'head-office-reads-a-withdrawal-with-its-live-companion-and-no-payout-detail',
        request: get(typed(1)),
      },
      {
        n: '02',
        slug: 'legacy-withdrawal-with-no-market-reads-a-companion-with-no-void-stamp-and-logs-th',
        request: get(typed(2)),
      },
      {
        n: '03',
        slug: 'withdrawal-whose-only-companion-was-voided-has-no-companion-amount',
        request: get(typed(3)),
      },
      {
        n: '04',
        slug: 'market-name-and-values-the-answer-does-not-name-are-answered-null-and-unknown',
        request: get(typed(4)),
      },
      {
        n: '05',
        slug: 'lower-case-market-is-answered-in-upper-case-with-rejection-flag-and-manual-mode',
        request: get(typed(5)),
      },
      {
        n: '06',
        slug: 'payout-correction-lists-each-allowed-field-once-with-its-expiry-day',
        request: get(typed(6)),
      },
      {
        n: '07',
        slug: 'companion-amount-of-zero-is-a-number',
        request: get(typed(7)),
      },
      {
        n: '08',
        slug: 'companion-amount-stored-as-text-is-no-amount',
        request: get(typed(8)),
      },
      {
        n: '09',
        slug: 'companion-with-no-amount-is-no-amount',
        request: get(typed(9)),
      },
      {
        n: '10',
        slug: 'withdrawal-with-no-companion-of-its-own-while-others-have-one',
        request: get(typed(10)),
      },
      {
        n: '11',
        slug: 'null-parent-marker-is-still-a-parent',
        request: get(typed(13)),
      },
      {
        n: '12',
        slug: 'withdrawal-with-no-update-time-answers-its-create-time',
        request: get(typed(14)),
      },
      {
        n: '13',
        slug: 'payout-correction-with-no-expiry-answers-a-null-expiry-day',
        request: get(typed(16)),
      },
      {
        n: '14',
        slug: 'update-time-that-is-not-a-date-answers-the-create-time-and-amounts-stored-as-text-are-read',
        request: get(typed(17)),
      },
      {
        n: '15',
        slug: 'withdrawal-with-no-amounts-answers-zero',
        request: get(typed(18)),
      },
      {
        n: '16',
        slug: 'head-office-reads-a-withdrawal-whose-market-is-an-unknown-label',
        request: get(typed(15)),
      },
      // -- not found ----------------------------------------------------------
      {
        n: '17',
        slug: 'well-formed-id-of-no-withdrawal-is-not-found-after-one-read',
        request: get(typed(999)),
      },
      {
        n: '18',
        slug: 'companion-row-is-not-a-withdrawal-and-no-companion-is-read',
        request: get(typed(101)),
      },
      {
        n: '19',
        slug: 'withdrawal-with-no-member-is-not-found-after-both-reads',
        request: get(typed(11)),
      },
      {
        n: '20',
        slug: 'withdrawal-with-no-create-time-is-not-found-after-both-reads',
        request: get(typed(12)),
      },
      // -- the id -------------------------------------------------------------
      {
        n: '21',
        slug: 'id-of-23-characters-is-refused-and-nothing-is-read',
        request: get(typed(1).slice(0, 23)),
      },
      {
        n: '22',
        slug: 'id-of-25-characters-is-refused-and-nothing-is-read',
        request: get(`${typed(1)}0`),
      },
      {
        n: '23',
        slug: 'id-of-24-characters-with-a-non-hex-one-is-refused-and-nothing-is-read',
        request: get(`${typed(1).slice(0, 23)}g`),
      },
      {
        n: '24',
        slug: 'id-in-upper-case-is-read-and-answered-in-lower-case',
        request: get(typed(1).toUpperCase()),
      },
      {
        n: '25',
        slug: 'id-of-24-hex-characters-with-a-space-at-each-end-is-refused-and-nothing-is-read',
        request: get(`%20${typed(1)}%20`),
      },
      // -- roles --------------------------------------------------------------
      {
        n: '26',
        slug: 'viewer-reads-a-withdrawal',
        request: get(typed(1)),
        setup: asRole('viewer'),
      },
      {
        n: '27',
        slug: 'caller-with-no-role-is-read-as-viewer-and-reads-a-withdrawal',
        request: get(typed(1)),
        setup: withNoRole,
      },
      {
        n: '28',
        slug: 'custom-role-is-refused-and-nothing-is-read',
        request: get(typed(1)),
        setup: asRole('custom-role-1'),
      },
      {
        n: '29',
        slug: 'custom-role-holding-the-withdraw-view-permission-is-still-refused',
        request: get(typed(1)),
        setup: asRole('custom-role-1', { permissions: ['withdraw:view'] }),
      },
      // -- country scope ------------------------------------------------------
      {
        n: '30',
        slug: 'country-team-reads-a-withdrawal-of-its-market',
        request: get(typed(1)),
        setup: asScope({ kind: 'country', countryCodes: ['TH'] }),
      },
      {
        n: '31',
        slug: 'country-team-is-refused-a-withdrawal-of-another-market-as-missing-after-one-read',
        request: get(typed(1)),
        setup: asScope({ kind: 'country', countryCodes: ['VN'] }),
      },
      {
        n: '32',
        slug: 'country-team-of-two-markets-reads-a-withdrawal-of-the-second',
        request: get(typed(3)),
        setup: asScope({ kind: 'country', countryCodes: ['TH', 'VN'] }),
      },
      {
        n: '33',
        slug: 'country-team-of-thailand-reads-a-withdrawal-with-no-market',
        request: get(typed(2)),
        setup: asScope({ kind: 'country', countryCodes: ['TH'] }),
      },
      {
        n: '34',
        slug: 'country-team-of-another-market-is-refused-a-withdrawal-with-no-market',
        request: get(typed(2)),
        setup: asScope({ kind: 'country', countryCodes: ['VN'] }),
      },
      {
        n: '35',
        slug: 'country-team-reads-a-market-stored-as-its-country-name',
        request: get(typed(4)),
        setup: asScope({ kind: 'country', countryCodes: ['VN'] }),
      },
      {
        n: '36',
        slug: 'country-team-is-refused-a-withdrawal-whose-market-label-is-unknown',
        request: get(typed(15)),
        setup: asScope({ kind: 'country', countryCodes: ['TH'] }),
      },
      {
        n: '37',
        slug: 'region-team-reads-a-withdrawal-of-a-market-in-its-region',
        request: get(typed(3)),
        setup: asScope({ kind: 'region', regionIds: ['sea'] }),
      },
      {
        n: '38',
        slug: 'region-team-of-an-unknown-region-is-refused-before-anything-is-read',
        request: get(typed(1)),
        setup: asScope({ kind: 'region', regionIds: ['nowhere'] }),
      },
      {
        n: '39',
        slug: 'country-team-with-no-country-is-refused-before-anything-is-read',
        request: get(typed(1)),
        setup: asScope({ kind: 'country', countryCodes: [] }),
      },
      {
        n: '40',
        slug: 'country-team-with-no-country-is-refused-as-out-of-scope-before-a-bad-id-is-refused',
        request: get(typed(1).slice(0, 23)),
        setup: asScope({ kind: 'country', countryCodes: [] }),
      },
      // -- who is calling, and the access log ---------------------------------
      {
        n: '41',
        slug: 'caller-with-no-subject-is-refused-before-anything-is-read',
        request: get(typed(1)),
        setup: withClaims({ sub: undefined }),
      },
      {
        n: '42',
        slug: 'access-row-label-falls-back-to-the-email-claim',
        request: get(typed(1)),
        setup: withClaims({
          username: undefined,
          email: 'recorder-claim@example.invalid',
        }),
      },
      {
        n: '43',
        slug: 'access-row-label-falls-back-to-the-subject',
        request: get(typed(1)),
        setup: withClaims({ username: undefined, email: undefined }),
      },
      {
        n: '44',
        slug: 'agent-header-webmcp-is-marked-on-the-access-row',
        request: get(typed(1), { [ADMIN_AGENT_HEADER]: 'webmcp' }),
      },
      {
        n: '45',
        slug: 'agent-header-with-another-value-is-not-marked-on-the-access-row',
        request: get(typed(1), { [ADMIN_AGENT_HEADER]: 'other-agent' }),
      },
      // -- store failures -----------------------------------------------------
      {
        n: '46',
        slug: 'withdrawal-read-fails-and-answers-500-with-no-access-row',
        request: get(typed(1)),
        setup: failRead(1),
      },
      {
        n: '47',
        slug: 'companion-read-fails-and-answers-500-with-no-access-row',
        request: get(typed(1)),
        setup: failRead(2),
      },
      {
        n: '48',
        slug: 'access-log-write-fails-and-answers-500-after-both-reads',
        request: get(typed(1)),
        setup: failAccessLog,
      },
      {
        n: '49',
        slug: 'country-team-of-thailand-reads-a-withdrawal-whose-market-is-blank-text',
        request: get(typed(19)),
        setup: asScope({ kind: 'country', countryCodes: ['TH'] }),
      },
      {
        n: '50',
        slug: 'country-team-of-another-market-is-refused-a-withdrawal-whose-market-is-blank-text',
        request: get(typed(19)),
        setup: asScope({ kind: 'country', countryCodes: ['VN'] }),
      },
    ];

    it('uses each step number once and a unique name', () => {
      expect(new Set(STEPS.map((step) => step.n)).size).toBe(STEPS.length);
      expect(new Set(STEPS.map((step) => step.slug)).size).toBe(STEPS.length);
    });

    it('seeds the collection the commands are recorded for', () => {
      expect(connection().model(Withdraw.name).collection.collectionName).toBe(
        WITHDRAWS,
      );
    });

    for (const step of STEPS) {
      const name = `${step.n}-${step.slug}`;
      it(name, async () => {
        const undo = step.setup ? await step.setup() : undefined;
        try {
          await replay(name, step.request);
        } finally {
          if (typeof undo === 'function') await undo();
        }
      });
    }
  },
);
