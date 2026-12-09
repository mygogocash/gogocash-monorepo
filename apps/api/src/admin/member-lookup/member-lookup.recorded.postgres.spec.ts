import path from 'node:path';

import { Module } from '@nestjs/common';
import { type INestApplication } from '@nestjs/common';
import type { Pool } from 'pg';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import { type RecordedRequest } from 'src/test-support/recorded-response';
import { UserDataModule } from 'src/user/user-data.module';

import { RECORDING_ADMIN } from '../brand-grouping/testing/recorded-effects';
import { asCaller } from '../brand-grouping/testing/recording-kit';
import { idOf, without, type Row } from '../gogopass/testing/recorded-reads';
import {
  ADMIN_F6_RECORDED_NOW,
  applyEnvOverrides,
  checkF6Replayed,
  createAdminF6FakeConnectionModule,
  freezeAdminF6Clock,
  replayAdminF6HttpStep,
  startAdminF6HttpApp,
  startAdminF6Postgres,
  type AdminF6PostgresHandle,
  type PgQueryHook,
} from '../testing/admin-f6-recording.postgres';
import { MemberLookupController } from './member-lookup.controller';
import { MemberLookupService } from './member-lookup.service';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[member-lookup recorded postgres spec] skipped: ${skipReason}`);
}

const DIR = path.join(
  __dirname,
  '..',
  '..',
  'test-support',
  'recorded',
  'admin-member-lookup',
);
const SCHEMA = 'public';

const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');
const FROZEN_AT = new Date('2026-11-10T03:00:00.000Z');
const userId = (n: number) => idOf(1, n);
const hex = (n: number) => userId(n).toHexString();

function user(n: number, username: string | null, extra: Row = {}): Row {
  const row: Row = {
    _id: hex(n),
    username,
    id_firebase: `synthetic-firebase-uid-${n}`,
    market: 'TH',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...extra,
  };
  return username === null ? without(row, 'username') : row;
}

const USERS: Row[] = [
  user(1, 'Synthetic Alpha', { email: 'alpha@example.invalid' }),
  user(2, 'Synthetic Bravo', {
    email: 'Bravo.Mixed@example.invalid',
    disabled: true,
  }),
  user(3, 'Synthetic Charlie', {
    email: 'charlie@example.invalid',
    mobile: '0800000003',
    wallet_frozen: true,
    wallet_frozen_at: FROZEN_AT,
  }),
  user(4, 'Synthetic Delta', {
    verified_phone_e164: '+66800000004',
    wallet_frozen: true,
  }),
  user(5, 'Synthetic Echo', {
    mobile: '+66800000005',
    wallet_frozen: false,
    wallet_frozen_at: FROZEN_AT,
  }),
  user(6, 'Synthetic Foxtrot', { market: 'VN', mobile: '+84900000006' }),
  without(
    user(7, 'Synthetic Golf', { email: 'golf@example.invalid' }),
    'market',
  ),
  user(8, 'Synthetic Hotel', { email: 'twin@example.invalid' }),
  user(9, 'Synthetic India', { email: 'Twin@example.invalid' }),
  user(10, 'Synthetic Juliet', { mobile: '0800000010' }),
  user(11, 'Synthetic Kilo', { verified_phone_e164: '+66800000010' }),
  user(12, 'Synthetic Lima', { mobile: '+66800000010' }),
  user(13, 'Synthetic Erased', {
    email: 'erased@example.invalid',
    mobile: '0800000013',
    anonymized_at: new Date('2026-10-20T00:00:00.000Z'),
  }),
  user(14, 'Synthetic Mike', { mobile: '080-000-0014' }),
  user(15, null, { email: 'nameless@example.invalid' }),
  user(16, 'Synthetic Papa', {
    email: 'lower.case@example.invalid',
    anonymized_at: null,
  }),
];

const get = (route: string): RecordedRequest => ({
  method: 'GET',
  path: route,
});
const lookup = (q: string) =>
  get(`/admin/members/lookup?q=${encodeURIComponent(q)}`);

const COUNTRY = (...codes: string[]): Row => ({
  scope: { kind: 'country', countryCodes: codes },
});
const REGION = (...ids: string[]): Row => ({
  scope: { kind: 'region', regionIds: ids },
});

type Opts = { as?: Row; hooks?: PgQueryHook[] };
type Step = [name: string, req: RecordedRequest, opts?: Opts];

const ID_STEPS: Step[] = [
  ['01-member-id-finds-the-member', lookup(hex(1))],
  ['02-member-id-in-capitals-finds-the-member', lookup(hex(1).toUpperCase())],
  ['03-member-id-that-no-account-holds-finds-nobody', lookup(hex(99))],
  ['04-member-id-of-an-erased-account-finds-nobody', lookup(hex(13))],
];

const EMAIL_STEPS: Step[] = [
  ['10-email-as-stored-finds-the-member', lookup('alpha@example.invalid')],
  [
    '11-email-typed-in-capitals-finds-the-lower-case-one',
    lookup('LOWER.CASE@example.invalid'),
  ],
  [
    '12-email-stored-in-mixed-case-is-found-as-typed',
    lookup('Bravo.Mixed@example.invalid'),
  ],
  [
    '13-email-stored-in-mixed-case-is-not-found-in-lower-case',
    lookup('bravo.mixed@example.invalid'),
  ],
  [
    '14-email-stored-in-mixed-case-is-not-found-in-capitals',
    lookup('BRAVO.MIXED@EXAMPLE.INVALID'),
  ],
  [
    '15-email-of-an-erased-account-finds-nobody',
    lookup('erased@example.invalid'),
  ],
  [
    '16-two-emails-that-differ-in-case-only-are-ambiguous',
    lookup('Twin@example.invalid'),
  ],
  [
    '17-lower-case-email-finds-only-its-own-account',
    lookup('twin@example.invalid'),
  ],
  [
    '18-email-with-spaces-around-it-is-trimmed-before-the-read',
    lookup('  alpha@example.invalid  '),
  ],
];

const PHONE_STEPS: Step[] = [
  [
    '20-phone-with-a-zero-finds-the-number-stored-as-typed',
    lookup('0800000003'),
  ],
  [
    '21-phone-with-a-zero-finds-the-number-stored-in-plus-form-in-the-verified-column',
    lookup('0800000004'),
  ],
  [
    '22-phone-in-plus-form-finds-the-number-stored-with-a-zero',
    lookup('+66800000003'),
  ],
  [
    '23-phone-with-spaces-dashes-and-brackets-is-read-without-them',
    lookup('(080) 000-0003'),
  ],
  [
    '24-phone-with-a-zero-finds-the-number-stored-in-plus-form-in-the-mobile-column',
    lookup('0800000005'),
  ],
  ['25-phone-that-is-not-thai-is-found-as-typed', lookup('+84 900 000 006')],
  ['26-phone-that-no-account-holds-finds-nobody', lookup('0800000099')],
  [
    '27-phone-stored-with-dashes-is-not-found-by-the-same-text',
    lookup('080-000-0014'),
  ],
  [
    '28-phone-held-by-three-accounts-is-ambiguous-and-two-are-read',
    lookup('0800000010'),
  ],
  ['29-phone-of-an-erased-account-finds-nobody', lookup('0800000013')],
  [
    '30-phone-of-7-digits-is-not-a-phone-and-nothing-is-read',
    lookup('1234567'),
  ],
  [
    '31-phone-of-16-digits-is-not-a-phone-and-nothing-is-read',
    lookup('1234567890123456'),
  ],
  [
    '32-phone-with-a-plus-in-the-middle-is-not-a-phone-and-nothing-is-read',
    lookup('080+0000003'),
  ],
  [
    '33-phone-with-a-letter-is-not-a-phone-and-nothing-is-read',
    lookup('080000000O3'),
  ],
  [
    '34-phone-of-8-digits-with-no-thai-form-is-read-as-typed',
    lookup('08000000'),
  ],
  [
    '35-text-that-is-not-an-id-an-email-or-a-phone-reads-nothing',
    lookup('Synthetic Alpha'),
  ],
  [
    '36-text-of-254-characters-is-allowed-and-reads-nothing',
    lookup('a'.repeat(254)),
  ],
  [
    '37-phone-in-plus-form-that-is-not-valid-is-read-as-typed',
    lookup('+0123456789'),
  ],
  [
    '38-phone-in-plus-66-form-of-9-digits-has-no-national-form',
    lookup('+6612345678'),
  ],
];

const HIT_STEPS: Step[] = [
  ['40-disabled-account-is-shown-as-disabled', lookup(hex(2))],
  ['41-frozen-wallet-shows-the-date-it-was-frozen', lookup(hex(3))],
  ['42-frozen-wallet-with-no-date-shows-none', lookup(hex(4))],
  ['43-unfrozen-wallet-shows-no-date-although-one-is-stored', lookup(hex(5))],
  ['44-account-with-no-username-has-no-name', lookup(hex(15))],
];

const SCOPE_STEPS: Step[] = [
  ['50-head-office-finds-a-member-of-any-market', lookup(hex(6))],
  [
    '51-country-team-does-not-find-a-member-of-another-market',
    lookup(hex(6)),
    { as: COUNTRY('TH') },
  ],
  [
    '52-country-team-finds-a-member-of-its-market',
    lookup(hex(1)),
    { as: COUNTRY('TH') },
  ],
  [
    '53-country-team-of-vietnam-finds-its-member',
    lookup(hex(6)),
    { as: COUNTRY('VN') },
  ],
  ['54-head-office-finds-a-member-with-no-market', lookup(hex(7))],
  [
    '55-country-team-does-not-find-a-member-with-no-market',
    lookup(hex(7)),
    { as: COUNTRY('TH') },
  ],
  [
    '56-region-team-finds-a-member-of-a-market-of-the-region',
    lookup(hex(6)),
    { as: REGION('sea') },
  ],
  [
    '57-region-team-does-not-find-a-member-with-no-market',
    lookup(hex(7)),
    { as: REGION('sea') },
  ],
  [
    '58-country-team-with-no-country-finds-nobody-and-reads-nothing',
    lookup(hex(1)),
    { as: COUNTRY() },
  ],
];

const ROLE_STEPS: Step[] = [
  [
    '60-custom-role-is-refused',
    lookup(hex(1)),
    { as: { role: 'custom-role-recorded', permissions: ['users:view'] } },
  ],
  ['61-viewer-is-refused', lookup(hex(1)), { as: { role: 'viewer' } }],
  ['62-support-is-let-in', lookup(hex(1)), { as: { role: 'support' } }],
  ['63-accountant-is-let-in', lookup(hex(1)), { as: { role: 'accountant' } }],
];

const REFUSED_STEPS: Step[] = [
  ['70-missing-search-is-refused', get('/admin/members/lookup')],
  ['71-blank-search-is-refused', lookup('   ')],
  ['72-two-search-values-are-refused', get('/admin/members/lookup?q=a&q=b')],
  ['73-search-of-255-characters-is-refused', lookup('a'.repeat(255))],
  [
    '74-another-query-key-is-refused',
    get(`/admin/members/lookup?q=${hex(1)}&market=TH`),
  ],
];

const FAILURE_STEPS: Step[] = [
  [
    '80-account-read-fails-and-answers-500',
    lookup(hex(1)),
    {
      hooks: [
        {
          match: /SELECT[\s\S]*FROM[\s\S]*"?users"?/i,
          call: 1,
          reject: new Error('mongo down'),
        },
      ],
    },
  ],
  [
    '81-access-log-write-fails-and-nothing-is-answered-but-500',
    lookup(hex(1)),
    {
      hooks: [
        {
          match: /INSERT INTO[\s\S]*admin_activity_events/i,
          call: 1,
          reject: new Error('mongo down'),
        },
      ],
    },
  ],
];

const STEPS: Step[] = [
  ...ID_STEPS,
  ...EMAIL_STEPS,
  ...PHONE_STEPS,
  ...HIT_STEPS,
  ...SCOPE_STEPS,
  ...ROLE_STEPS,
  ...REFUSED_STEPS,
  ...FAILURE_STEPS,
];

describePostgres('admin member lookup recorded parity (postgres 19)', () => {
  jest.setTimeout(120_000);
  let pg: AdminF6PostgresHandle;
  let pool: Pool;
  let app: INestApplication;
  let caller: Row;
  let restoreEnv: (() => void) | undefined;
  const replayed = new Set<string>();

  beforeAll(async () => {
    freezeAdminF6Clock(ADMIN_F6_RECORDED_NOW);
    pg = await startAdminF6Postgres();
    pool = pg.pool;
    restoreEnv = applyEnvOverrides({
      DATA_STORE: 'postgres',
      POSTGRES_URL: pg.postgresUrl,
    });

    const FakeConnModule = createAdminF6FakeConnectionModule();

    @Module({
      imports: [
        FakeConnModule,
        DataAccessModule,
        AdminScopeModule,
        UserDataModule,
      ],
      controllers: [MemberLookupController],
      providers: [
        MemberLookupService,
        AdminActivityService,
        ADMIN_ACTIVITY_PORT_PROVIDER,
        RolesGuard,
      ],
    })
    class MemberLookupPgRecordedModule {}

    const booted = await startAdminF6HttpApp({
      pool,
      modules: [MemberLookupPgRecordedModule],
      guards: [AuthAdminGuard, RateLimitGuard],
      user: structuredClone(RECORDING_ADMIN),
    });
    app = booted.app;
    caller = booted.caller;

    await pool.query(`TRUNCATE "${SCHEMA}".users CASCADE`);
    for (const r of USERS) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".users (
           id, id_firebase, username, email, mobile, verified_phone_e164,
           market, disabled, wallet_frozen, wallet_frozen_at, anonymized_at,
           created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          r._id,
          r.id_firebase,
          r.username ?? null,
          r.email ?? null,
          r.mobile ?? null,
          r.verified_phone_e164 ?? null,
          r.market ?? null,
          r.disabled ?? null,
          r.wallet_frozen ?? null,
          r.wallet_frozen_at ?? null,
          r.anonymized_at ?? null,
          r.createdAt ?? SEEDED_AT,
          r.updatedAt ?? SEEDED_AT,
        ],
      );
    }
  }, 60_000);

  afterAll(async () => {
    jest.useRealTimers();
    try {
      checkF6Replayed(DIR, replayed);
    } finally {
      await app?.close();
      await pg?.server.stop();
      restoreEnv?.();
    }
  });

  it('uses each step number once', () => {
    const numbers = STEPS.map(([name]) => /^\d+[a-z]?/.exec(name)?.[0]);
    expect(numbers.every(Boolean)).toBe(true);
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  it.each(STEPS)('%s', async (name, req, opts = {}) => {
    await asCaller(caller, opts.as ?? {}, () =>
      replayAdminF6HttpStep({
        pool,
        httpServer: app.getHttpServer(),
        dir: DIR,
        name,
        req,
        replayed,
        schema: SCHEMA,
        hooks: opts.hooks,
      }),
    );
  });
});
