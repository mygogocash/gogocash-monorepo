import path from 'node:path';

import { Module } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { ADMIN_AGENT_HEADER } from '@gogocash/contracts';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { toPgPoolExecutor } from 'src/data-access/postgres/pg-sql';
import { checkEveryStepReplayed } from 'src/test-support/recorded-boot';
import {
  RECORDED_HQ_ADMIN,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import {
  bootPgAdminApp,
  describePgAdminF5Recorded,
  pgAdminRecordedHttp,
  withRefusedPgWrites,
} from '../admin-f5-pg-recording-kit';
import {
  hexId,
  plainRow,
  type Row,
} from '../member-summary/testing/recorded-reads';
import { WithdrawalDetailController } from './withdrawal-detail.controller';
import { WITHDRAWAL_DETAIL_PORT_PROVIDER } from './withdrawal-detail.mongo.adapter';
import {
  insertWithdrawalDetailRow,
  PostgresWithdrawalDetailAdapter,
} from './withdrawal-detail.postgres.adapter';
import { WithdrawalDetailService } from './withdrawal-detail.service';

const at = (iso: string) => new Date(iso);
const wid = (n: number) => new Types.ObjectId(hexId('4c0a', n));
const uid = (n: number) => new Types.ObjectId(hexId('4c0b', n));
const typed = (n: number) => hexId('4c0a', n);

const WITHDRAWS = 'withdraws';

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
  parent(2, {
    market: undefined,
    status: 'paid',
    method: 'minipay',
    currency: 'thb',
    amount_total: 500,
    amount_net: 480,
  }),
  parent(3, {
    market: 'VN',
    status: 'approved',
    method: 'on_chain',
    currency: 'USD',
    amount_total: 25.5,
    amount_net: 25,
  }),
  parent(4, {
    market: 'Vietnam',
    status: 'processing',
    method: 'cash_in_hand',
    currency: 'N/A',
  }),
  parent(5, {
    market: 'th',
    status: 'rejected',
    rejection_code: 'payout_details_expired',
    flagged: true,
    withdraw_mode: 'manual',
  }),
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
  parent(7),
  parent(8),
  parent(9),
  parent(10),
  parent(11, { user_id: undefined }),
  parent(12, { createdAt: undefined }),
  parent(13, { parent_withdraw_id: null }),
  parent(14, { updatedAt: undefined }),
  parent(15, { market: 'Narnia' }),
  parent(16, {
    status: 'awaiting_payout_details',
    payout_correction_fields: ['account_name'],
  }),
  parent(17, {
    updatedAt: 'not a date',
    amount_total: '100.505',
    amount_net: '90.5',
  }),
  parent(18, { amount_total: undefined, amount_net: undefined }),
  parent(19, { market: '   ' }),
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
  run?: (go: () => Promise<void>) => Promise<void>;
  setup?: () => void;
};

@Module({
  imports: [AdminScopeModule, AdminGuardAccountsModule],
  controllers: [WithdrawalDetailController],
  providers: [
    WithdrawalDetailService,
    WITHDRAWAL_DETAIL_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
  ],
})
class WithdrawalDetailPgRecordedModule {}

describePgAdminF5Recorded(
  'admin withdrawal detail route, PG19 recorded parity (#6402 Part 4c)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let closeApp: () => Promise<void>;
    let pool: Pool;
    const caller: Record<string, unknown> = {};
    let replay: (name: string, req: RecordedRequest) => Promise<void>;
    let unreplayed: (() => string[]) | undefined;

    const resetCaller = () => {
      for (const field of Object.keys(caller)) delete caller[field];
      Object.assign(caller, structuredClone(RECORDED_HQ_ADMIN), {
        username: 'recorder@example.invalid',
      });
    };

    beforeAll(async () => {
      const booted = await bootPgAdminApp({
        modules: [WithdrawalDetailPgRecordedModule],
        guards: [AuthAdminGuard, WebMcpBudgetGuard, RateLimitGuard],
        user: caller,
        schema,
      });
      jest.useFakeTimers({
        now: new Date('2026-11-15T05:00:00.000Z'),
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      closeApp = booted.close;
      pool = booted.pool;
      const exec = toPgPoolExecutor(pool);
      for (const row of WITHDRAWALS) {
        await insertWithdrawalDetailRow(exec, schema, row);
      }
      const runner = pgAdminRecordedHttp(
        () => booted.app.getHttpServer(),
        path.join(
          __dirname,
          '../../test-support/recorded/admin-withdrawal-detail',
        ),
        {
          pool: () => pool,
          schema,
          tables: [WITHDRAWS],
        },
      );
      replay = runner;
      unreplayed = runner.unreplayed;
    });

    beforeEach(resetCaller);

    afterEach(() => {
      jest.restoreAllMocks();
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        if (unreplayed) {
          checkEveryStepReplayed(
            unreplayed(),
            'admin-withdrawal-detail',
            undefined,
          );
        }
      } finally {
        if (closeApp) await closeApp();
      }
    });

    const asRole =
      (role: string, extra: Row = {}) =>
      () => {
        caller.role = role;
        Object.assign(caller, extra);
      };
    const withNoRole = () => {
      delete caller.role;
    };
    const asScope = (scope: Record<string, unknown>) => () => {
      caller.scope = scope;
    };
    const withClaims = (claims: Row) => () => {
      for (const [key, value] of Object.entries(claims)) {
        if (value === undefined) delete caller[key];
        else caller[key] = value;
      }
    };

    const failAdapter =
      (method: 'findWithdrawal' | 'findLiveCompanion') =>
      async (go: () => Promise<void>) => {
        const spy = jest
          .spyOn(PostgresWithdrawalDetailAdapter.prototype, method)
          .mockRejectedValueOnce(new Error('pg down'));
        try {
          await go();
        } finally {
          spy.mockRestore();
        }
      };

    const failAccessLog = async (go: () => Promise<void>) =>
      withRefusedPgWrites(pool, schema, 'admin_activity_events', null, go);

    const STEPS: Step[] = [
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
      {
        n: '46',
        slug: 'withdrawal-read-fails-and-answers-500-with-no-access-row',
        request: get(typed(1)),
        run: failAdapter('findWithdrawal'),
      },
      {
        n: '47',
        slug: 'companion-read-fails-and-answers-500-with-no-access-row',
        request: get(typed(1)),
        run: failAdapter('findLiveCompanion'),
      },
      {
        n: '48',
        slug: 'access-log-write-fails-and-answers-500-after-both-reads',
        request: get(typed(1)),
        run: failAccessLog,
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

    for (const step of STEPS) {
      const name = `${step.n}-${step.slug}`;
      it(name, async () => {
        step.setup?.();
        const go = () => replay(name, step.request);
        await (step.run ? step.run(go) : go());
      });
    }
  },
);
