import * as path from 'path';

import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import type { Pool } from 'pg';

import {
  bootPgAdminApp,
  describePgAdminF5Recorded,
  pgAdminRecordedHttp,
  withRefusedPgWrites,
} from 'src/admin/admin-f5-pg-recording-kit';
import { seedPgMembershipWorld } from 'src/admin/admin-f5-membership-pg.helpers';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { AdminActivityPort } from 'src/admin/activity/admin-activity.port';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { RevenueCatConfigurationModule } from 'src/customer-billing/revenuecat-configuration.module';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  DirectPgTransactionAdapter,
  type PgPoolConnection,
} from 'src/data-access/postgres/pg-sql';
import { TransactionPort } from 'src/data-access/transaction.port';
import { checkEveryStepReplayed } from 'src/test-support/recorded-boot';
import type { RecordedRequest } from 'src/test-support/recorded-response';
import { UserDataModule } from 'src/user/user-data.module';

import { MembershipSummaryPort } from './membership-summary.port';
import { PostgresMembershipSummaryAdapter } from './membership-summary.postgres.adapter';
import { MembershipSummaryService } from './membership-summary.service';
import { MembershipController } from './membership.controller';
import { MembershipPort } from './membership.port';
import { PostgresMembershipAdapter } from './membership.postgres.adapter';
import { MembershipService } from './membership.service';
import {
  RECORDING_ADMIN,
  RecordedAnswerInterceptor,
  both,
  fixedId,
  pinObjectIds,
  setStepClock,
  type Around,
  type Row,
} from './testing/recording-kit';

/**
 * #6402 Part 20: PG19 recorded parity for `admin/membership`.
 */

@Module({
  imports: [AdminScopeModule, UserDataModule, RevenueCatConfigurationModule],
  controllers: [MembershipController],
  providers: [
    MembershipService,
    MembershipSummaryService,
    {
      provide: MembershipSummaryPort,
      inject: [POSTGRES_POOL],
      useFactory: (pool: PgPoolConnection) =>
        new PostgresMembershipSummaryAdapter(pool),
    },
    {
      provide: MembershipPort,
      inject: [POSTGRES_POOL],
      useFactory: (pool: PgPoolConnection) =>
        new PostgresMembershipAdapter(pool),
    },
    {
      provide: TransactionPort,
      inject: [POSTGRES_POOL],
      useFactory: (pool: PgPoolConnection) =>
        new DirectPgTransactionAdapter(pool as never),
    },
    AdminActivityService,
    {
      provide: AdminActivityPort,
      inject: [POSTGRES_POOL],
      useFactory: (pool: PgPoolConnection) =>
        new PostgresAdminActivityAdapter(pool),
    },
    RolesGuard,
    { provide: APP_INTERCEPTOR, useClass: RecordedAnswerInterceptor },
  ],
})
class MembershipPgRecordedModule {}

const ROUTE = '/admin/membership';
const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
const SEEDED = new Date('2026-11-01T05:00:00.000Z');
const at = (iso: string) => new Date(iso);

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const put = (path: string, body: unknown): RecordedRequest => ({
  method: 'PUT',
  path,
  body,
});
const post = (path: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path,
  body,
});
const del = (path: string): RecordedRequest => ({ method: 'DELETE', path });

// ---------------------------------------------------------------------------
// The synthetic world
// ---------------------------------------------------------------------------

const memberId = (n: number) => fixedId(1, n);
const tierId = (n: number) => fixedId(2, n);
const membershipId = (n: number) => fixedId(3, n);
const eventId = (n: number) => fixedId(4, n);
const hex = (id: { toHexString(): string }) => id.toHexString();

/** The tier RevenueCat maps; its refusals are recorded, so it is pinned. */
const REVENUECAT_TIER = 3;
const RECORDED_ENV = {
  REVENUECAT_GOGOPASS_TIER_ID: hex(tierId(REVENUECAT_TIER)),
  GOGOPASS_BILLING_LEDGER_ENABLED: undefined,
};

const WORDS = [
  '',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
];

/** A member; `market` undefined leaves the key out (a member with no market). */
function member(n: number, market: string | undefined, row: Row = {}): Row {
  return {
    _id: memberId(n),
    id_firebase: `synthetic-firebase-${n}`,
    email: `member.${n}@example.invalid`,
    username: `synthetic_${WORDS[n] ?? n}`,
    ...(market === undefined ? {} : { market }),
    credit_score: 100 + n,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    ...row,
  };
}

function tier(n: number, name: string, row: Row = {}): Row {
  return {
    _id: tierId(n),
    name,
    price: n * 100,
    currency: 'THB',
    benefits: [`Synthetic benefit ${n}`],
    cashback_bonus_percent: n,
    is_active: true,
    sort_order: 10 - n,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    ...row,
  };
}

function membership(n: number, user: number, tierNo: number, row: Row = {}) {
  return {
    _id: membershipId(n),
    user_id: memberId(user),
    tier_id: tierId(tierNo),
    tier_assignment_started_at: at('2026-10-15T05:00:00.000Z'),
    status: 'active',
    start_date: at('2026-10-15T05:00:00.000Z'),
    end_date: at('2026-12-15T05:00:00.000Z'),
    cancelled_at: null,
    cancellation_reason: null,
    source: 'admin',
    createdAt: at('2026-11-01T05:00:00.000Z'),
    updatedAt: at('2026-11-01T05:00:00.000Z'),
    ...row,
  } as Row;
}

/** A ledger row (a charge unless the row says otherwise). */
function charge(n: number, user: number | null, row: Row = {}): Row {
  const out: Row = {
    _id: eventId(n),
    provider: 'revenuecat',
    verification: 'reported',
    event_id: `synthetic-event-${n}`,
    provider_event_type: 'RENEWAL',
    event_type: 'renewal',
    store: 'app_store',
    store_transaction_id: `synthetic-transaction-${n}`,
    environment: 'production',
    price_minor: 4900,
    currency: 'THB',
    purchased_at: at('2026-11-10T05:00:00.000Z'),
    observed_at: at('2026-11-10T05:00:00.000Z'),
    received_at: at('2026-11-10T05:00:01.000Z'),
    ...row,
  };
  if (user !== null) out.user_id = memberId(user);
  for (const key of Object.keys(out)) {
    if (out[key] === undefined) delete out[key];
  }
  return out;
}

type World = {
  users: Row[];
  tiers: Row[];
  memberships: Row[];
  ledger: Row[];
};

/**
 * Members 1 and 2 are Thai, 3 has no market (read as Thai), 4 is in
 * Singapore, 5 and 8 in Vietnam, 6 is Thai; membership 7 has no member row. Tier sort order, price and name all rank the tiers
 * differently.
 */
function baseWorld(): World {
  return {
    users: [
      member(1, 'TH'),
      member(2, 'TH'),
      member(3, undefined),
      member(4, 'SG'),
      member(5, 'VN'),
      member(6, 'TH', { username: 'synthetic.six+' }),
      member(8, 'VN'),
    ],
    tiers: [
      tier(1, 'Synthetic Tier Basic', { sort_order: 3 }),
      tier(2, 'Synthetic Tier Plus', { sort_order: 1 }),
      tier(3, 'Synthetic Tier Gold', { sort_order: 2 }),
      tier(4, 'Synthetic Tier Unused', { sort_order: 4, is_active: false }),
    ],
    memberships: [
      membership(1, 1, 2, { createdAt: at('2026-11-10T05:00:00.000Z') }),
      membership(2, 2, 2, {
        source: 'revenuecat',
        will_renew: true,
        provider_status: 'active',
        createdAt: at('2026-10-20T05:00:00.000Z'),
      }),
      // A legacy row: no `source` key at all.
      membership(3, 3, 1, {
        source: undefined,
        createdAt: at('2026-11-06T05:00:00.000Z'),
      }),
      membership(4, 4, 3, {
        source: 'revenuecat',
        will_renew: false,
        createdAt: at('2026-11-12T05:00:00.000Z'),
      }),
      membership(5, 5, 1, {
        status: 'expired',
        end_date: at('2026-11-03T05:00:00.000Z'),
        createdAt: at('2026-09-15T05:00:00.000Z'),
      }),
      membership(6, 6, 2, {
        status: 'cancelled',
        cancelled_at: at('2026-11-09T05:00:00.000Z'),
        cancellation_reason: 'Synthetic reason',
        createdAt: at('2026-11-08T05:00:00.000Z'),
      }),
      membership(8, 8, 3, {
        will_renew: true,
        source: 'revenuecat',
        createdAt: at('2026-11-14T05:00:00.000Z'),
      }),
      // The member row is gone.
      {
        ...membership(7, 7, 2, { createdAt: at('2026-11-13T05:00:00.000Z') }),
        user_id: memberId(70),
      },
    ].map((row) => {
      for (const key of Object.keys(row)) {
        if (row[key] === undefined) delete row[key];
      }
      return row;
    }),
    ledger: [],
  };
}

const caller: Row = structuredClone(RECORDING_ADMIN);
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };
const SINGAPORE = { scope: { kind: 'country', countryCodes: ['SG'] } };
const VIETNAM = { scope: { kind: 'country', countryCodes: ['VN'] } };
const REGION = { scope: { kind: 'region', regionIds: ['sea'] } };
const NO_REGION = { scope: { kind: 'region', regionIds: ['nowhere'] } };
const NO_COUNTRY = { scope: { kind: 'country', countryCodes: [] } };

/** The start of the month in THIS process's zone, as the stats read it. */
function localMonthStart(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), 1);
}

describePgAdminF5Recorded(
  'admin membership, PG19 recorded parity (#6402 Part 20)',
  () => {
    jest.setTimeout(180_000);
    const schema = 'public';
    let closeApp: () => Promise<void>;
    let pool: Pool;
    let replay: (name: string, req: RecordedRequest) => Promise<void>;
    let unreplayed: (() => string[]) | undefined;
    const savedEnv: Record<string, string | undefined> = {};

    async function world(
      edit: ((w: World) => World) | undefined,
      name: string,
    ): Promise<void> {
      setStepClock(name, STEP_BASE);
      const w = edit ? edit(baseWorld()) : baseWorld();
      await seedPgMembershipWorld(pool, schema, w);
      pinObjectIds();
    }

    beforeAll(async () => {
      for (const [key, value] of Object.entries(RECORDED_ENV)) {
        savedEnv[key] = process.env[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      jest.useFakeTimers({
        now: STEP_BASE,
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
      const booted = await bootPgAdminApp({
        modules: [MembershipPgRecordedModule],
        guards: [AuthAdminGuard],
        user: caller,
        schema,
      });
      closeApp = booted.close;
      pool = booted.pool;
      const runner = pgAdminRecordedHttp(
        () => booted.app.getHttpServer(),
        path.join(__dirname, '../../test-support/recorded/admin-membership'),
        {
          pool: () => pool,
          schema,
          compareResponse: (live, recorded, req) => {
            const withoutEtagAndLen = (headers: Record<string, unknown>) =>
              Object.fromEntries(
                Object.entries(headers).filter(
                  ([header]) =>
                    header !== 'etag' && header !== 'content-length',
                ),
              );
            if (
              req.method === 'POST' &&
              req.path === `${ROUTE}/tiers` &&
              recorded.status === 201 &&
              live.body &&
              typeof live.body === 'object' &&
              recorded.body &&
              typeof recorded.body === 'object'
            ) {
              expect(live.status).toBe(recorded.status);
              const liveBody = live.body as Row;
              const recBody = recorded.body as Row;
              expect(liveBody._id).toMatch(/^[0-9a-f]{24}$/);
              expect({
                ...liveBody,
                _id: recBody._id,
                __v: recBody.__v,
              }).toStrictEqual(recBody);
              expect(withoutEtagAndLen(live.headers)).toStrictEqual(
                withoutEtagAndLen(recorded.headers),
              );
              return true;
            }
            if (
              live.body &&
              typeof live.body === 'object' &&
              recorded.body &&
              typeof recorded.body === 'object' &&
              (recorded.body as Row).tier_assignment_started_at ===
                '<the clock of the server that wrote it>'
            ) {
              expect(live.status).toBe(recorded.status);
              const liveBody = live.body as Row;
              const recBody = recorded.body as Row;
              expect(typeof liveBody.tier_assignment_started_at).toBe('string');
              expect(
                Number.isFinite(
                  Date.parse(String(liveBody.tier_assignment_started_at)),
                ),
              ).toBe(true);
              expect({
                ...liveBody,
                tier_assignment_started_at: recBody.tier_assignment_started_at,
              }).toStrictEqual(recBody);
              expect(withoutEtagAndLen(live.headers)).toStrictEqual(
                withoutEtagAndLen(recorded.headers),
              );
              return true;
            }
            return false;
          },
        },
      );
      replay = runner;
      unreplayed = runner.unreplayed;
      pinObjectIds();
    });

    afterAll(async () => {
      jest.useRealTimers();
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      try {
        if (unreplayed) {
          checkEveryStepReplayed(unreplayed(), 'admin-membership', undefined);
        }
      } finally {
        if (closeApp) await closeApp();
      }
    });

    type StepOptions = {
      edit?: (w: World) => World;
      as?: Row;
      around?: Around;
    };

    const failAdapter =
      <T extends object>(proto: T, method: keyof T, nth = 1): Around =>
      async (go) => {
        let count = 0;
        const orig = proto[method] as (...args: unknown[]) => Promise<unknown>;
        const spy = jest
          .spyOn(
            proto as Record<string, (...args: unknown[]) => Promise<unknown>>,
            method as string,
          )
          .mockImplementation(async function (
            this: unknown,
            ...args: unknown[]
          ) {
            count += 1;
            if (count === nth) throw new Error('pg down');
            return orig.apply(this, args);
          });
        try {
          await go();
        } finally {
          spy.mockRestore();
        }
      };

    const answerAdapterOnce =
      <T extends object>(proto: T, method: keyof T, value: unknown): Around =>
      async (go) => {
        const spy = jest
          .spyOn(
            proto as Record<string, (...args: unknown[]) => Promise<unknown>>,
            method as string,
          )
          .mockResolvedValueOnce(value);
        try {
          await go();
        } finally {
          spy.mockRestore();
        }
      };

    const beforeAdapter =
      <T extends object>(
        proto: T,
        method: keyof T,
        action: () => Promise<unknown>,
      ): Around =>
      async (go) => {
        const orig = proto[method] as (...args: unknown[]) => Promise<unknown>;
        const spy = jest
          .spyOn(
            proto as Record<string, (...args: unknown[]) => Promise<unknown>>,
            method as string,
          )
          .mockImplementationOnce(async function (
            this: unknown,
            ...args: unknown[]
          ) {
            await action();
            return orig.apply(this, args);
          });
        try {
          await go();
        } finally {
          spy.mockRestore();
        }
      };

    const refuseTableWrites =
      (table: string): Around =>
      async (go) => {
        await withRefusedPgWrites(pool, schema, table, null, go);
      };

    async function runStep(
      name: string,
      req: RecordedRequest,
      opts: StepOptions = {},
    ): Promise<void> {
      await world(opts.edit, name);
      const saved = structuredClone(caller);
      Object.assign(caller, opts.as ?? {});
      try {
        const go = () => replay(name, req);
        await (opts.around ? opts.around(go) : go());
      } finally {
        for (const key of Object.keys(caller)) delete caller[key];
        Object.assign(caller, saved);
      }
    }

    const step = (name: string, req: RecordedRequest, opts: StepOptions = {}) =>
      it(name, () => runStep(name, req, opts));

    /** The variable is set for the step and put back after, even on a throw. */
    const withEnv =
      (name: string, value: string): Around =>
      async (go) => {
        const saved = process.env[name];
        process.env[name] = value;
        try {
          await go();
        } finally {
          if (saved === undefined) delete process.env[name];
          else process.env[name] = saved;
        }
      };

    const ledgerOn = withEnv('GOGOPASS_BILLING_LEDGER_ENABLED', '1');
    const tierQuery = (n: number) => `tierId=${hex(tierId(n))}`;

    const only = (rows: Partial<World>) => (w: World) => ({ ...w, ...rows });
    const addRows = (rows: Partial<World>) => (w: World) => ({
      users: [...w.users, ...(rows.users ?? [])],
      tiers: [...w.tiers, ...(rows.tiers ?? [])],
      memberships: [...w.memberships, ...(rows.memberships ?? [])],
      ledger: [...w.ledger, ...(rows.ledger ?? [])],
    });
    const without =
      (key: 'memberships' | 'users' | 'tiers', ids: number[]) =>
      (w: World): World => ({
        ...w,
        [key]: w[key].filter(
          (row) =>
            !ids.some((n) =>
              [memberId(n), tierId(n), membershipId(n)].some(
                (id) => hex(id) === hex(row._id as typeof id),
              ),
            ),
        ),
      });

    // -----------------------------------------------------------------------
    // Gates: the class holds every route to Super Admin; a session with no
    // admin identity is refused before anything is read.
    // -----------------------------------------------------------------------

    describe('gates', () => {
      step(
        '001-support-reading-the-tier-list-is-refused',
        get(`${ROUTE}/tiers`),
        {
          as: { role: 'support' },
        },
      );
      step(
        '002-approver-saving-a-tier-is-refused-before-its-body-is-read',
        post(`${ROUTE}/tiers`, { name: 123 }),
        { as: { role: 'approver' } },
      );
      step(
        '003-viewer-reading-the-member-list-is-refused',
        get(`${ROUTE}/users`),
        { as: { role: 'viewer' } },
      );
      step(
        '004-stats-with-no-admin-identity-is-refused-before-any-read',
        get(`${ROUTE}/stats`),
        { as: { sub: undefined } },
      );
      step(
        '005-summary-with-no-admin-identity-is-refused-before-any-read',
        get(`${ROUTE}/users/summary`),
        { as: { sub: undefined } },
      );
      step(
        '006-creating-a-tier-with-no-admin-identity-is-refused-before-any-write',
        post(`${ROUTE}/tiers`, { name: 'Synthetic Tier Created' }),
        { as: { sub: undefined } },
      );
      step(
        '007-saving-a-tier-with-no-admin-identity-is-refused-before-any-write',
        put(`${ROUTE}/tiers/${hex(tierId(1))}`, { name: 'Synthetic Renamed' }),
        { as: { sub: undefined } },
      );
      step(
        '008-deleting-a-tier-with-no-admin-identity-is-refused-before-any-write',
        del(`${ROUTE}/tiers/${hex(tierId(4))}`),
        { as: { sub: undefined } },
      );
      step(
        '009-changing-a-members-tier-with-no-admin-identity-is-refused',
        put(`${ROUTE}/users/${hex(memberId(1))}/tier`, {
          tierId: hex(tierId(1)),
        }),
        { as: { sub: undefined } },
      );
      step(
        '010-cancelling-a-membership-with-no-admin-identity-is-refused',
        put(`${ROUTE}/users/${hex(memberId(1))}/cancel`, { reason: 'Test' }),
        { as: { sub: undefined } },
      );
    });

    // -----------------------------------------------------------------------
    // GET stats
    // -----------------------------------------------------------------------

    describe('stats', () => {
      // Build the boundary row when the step seeds under its frozen clock.
      const addStatsMembership = (offsetMs: number) => (w: World) =>
        addRows({
          users: [member(9, 'TH')],
          memberships: [
            membership(9, 9, 1, {
              createdAt: new Date(localMonthStart().getTime() + offsetMs),
            }),
          ],
        })(w);

      step(
        '101-stats-head-office-counts-every-active-membership',
        get(`${ROUTE}/stats`),
      );
      step(
        '102-stats-thailand-team-counts-its-members-and-those-with-no-market',
        get(`${ROUTE}/stats`),
        {
          as: THAILAND,
        },
      );
      step(
        '103-stats-singapore-team-counts-only-its-member',
        get(`${ROUTE}/stats`),
        {
          as: SINGAPORE,
        },
      );
      step(
        '104-stats-vietnam-team-counts-its-one-active-member',
        get(`${ROUTE}/stats`),
        {
          as: VIETNAM,
        },
      );
      step(
        '105-stats-region-counts-the-members-of-its-countries',
        get(`${ROUTE}/stats`),
        {
          as: REGION,
        },
      );
      step(
        '106-stats-region-with-no-country-counts-nothing-and-reads-nothing',
        get(`${ROUTE}/stats`),
        {
          as: NO_REGION,
        },
      );
      step(
        '107-stats-country-team-with-no-country-counts-nothing-and-reads-nothing',
        get(`${ROUTE}/stats`),
        {
          as: NO_COUNTRY,
        },
      );
      // The first instant of the month in the server's zone counts as new:
      // the row's time is the same instant the stats compare with, in every
      // zone this replays in.
      step(
        '108-stats-counts-a-membership-created-at-the-very-start-of-the-month',
        get(`${ROUTE}/stats`),
        { edit: addStatsMembership(0) },
      );
      step(
        '109-stats-does-not-count-a-membership-created-an-hour-before-the-month',
        get(`${ROUTE}/stats`),
        { edit: addStatsMembership(-3_600_000) },
      );
      step('110-stats-member-read-fails-answers-500', get(`${ROUTE}/stats`), {
        as: THAILAND,
        around: failAdapter(
          PostgresMembershipAdapter.prototype,
          'memberIdsInMarkets',
        ),
      });
      step('111-stats-first-count-fails-answers-500', get(`${ROUTE}/stats`), {
        around: failAdapter(
          PostgresMembershipAdapter.prototype,
          'countDocuments',
          1,
        ),
      });
      step('112-stats-second-count-fails-answers-500', get(`${ROUTE}/stats`), {
        around: failAdapter(
          PostgresMembershipAdapter.prototype,
          'countDocuments',
          2,
        ),
      });
    });

    // -----------------------------------------------------------------------
    // GET tiers
    // -----------------------------------------------------------------------

    describe('tier list', () => {
      step('201-tiers-lists-every-tier-by-sort-order', get(`${ROUTE}/tiers`));
      step('202-tiers-with-none-answers-an-empty-list', get(`${ROUTE}/tiers`), {
        edit: only({ tiers: [], memberships: [] }),
      });
      step('203-tier-list-read-fails-answers-500', get(`${ROUTE}/tiers`), {
        around: failAdapter(
          PostgresMembershipAdapter.prototype,
          'listTiersInOrder',
        ),
      });
    });

    // -----------------------------------------------------------------------
    // POST tiers
    // -----------------------------------------------------------------------

    describe('create tier', () => {
      const created = 'Synthetic Tier Created';
      const create = (body: unknown) => post(`${ROUTE}/tiers`, body);

      step(
        '211-create-a-tier-with-every-field',
        create({
          name: created,
          price: 59,
          currency: 'USD',
          benefits: ['Synthetic perk A', 'Synthetic perk B'],
          cashback_bonus_percent: 2.5,
          is_active: false,
          sort_order: 7,
        }),
      );
      step(
        '212-create-a-tier-with-only-a-name-takes-every-default',
        create({ name: created }),
      );
      step(
        '213-create-a-tier-with-is-active-text-true-reads-as-true',
        create({ name: created, is_active: 'true' }),
      );
      step(
        '214-create-a-tier-with-is-active-text-false-reads-as-false',
        create({ name: created, is_active: 'false' }),
      );
      step('215-create-a-tier-with-no-name-is-refused', create({ price: 10 }));
      step(
        '216-create-a-tier-with-a-negative-price-is-refused',
        create({ name: created, price: -1 }),
      );
      step(
        '217-create-a-tier-with-benefits-that-are-not-a-list-is-refused',
        create({ name: created, benefits: 'perk' }),
      );
      step(
        '218-create-a-tier-with-a-negative-bonus-is-refused',
        create({ name: created, cashback_bonus_percent: -0.5 }),
      );
      step(
        '219-create-a-tier-with-an-unknown-field-is-refused',
        create({ name: created, colour: 'red' }),
      );
      step(
        '220-create-a-tier-thailand-team-is-allowed',
        create({ name: created }),
        { as: THAILAND },
      );
      step(
        '221-create-a-tier-singapore-team-is-refused-the-thai-list',
        create({ name: created }),
        { as: SINGAPORE },
      );
      step(
        '222-create-a-tier-region-with-thailand-is-allowed',
        create({ name: created }),
        { as: REGION },
      );
      step(
        '223-create-a-tier-region-with-no-country-is-refused',
        create({ name: created }),
        { as: NO_REGION },
      );
      step(
        '224-create-a-tier-country-team-with-no-country-is-refused',
        create({ name: created }),
        { as: NO_COUNTRY },
      );
      step(
        '225-create-a-tier-the-store-refuses-the-tier-and-nothing-is-written',
        create({ name: created }),
        {
          around: refuseTableWrites('membership_tiers'),
        },
      );
      step(
        '226-create-a-tier-the-store-refuses-the-audit-row-and-the-tier-is-rolled-back',
        create({ name: created }),
        {
          around: refuseTableWrites('admin_activity_events'),
        },
      );
      step(
        '227-create-a-tier-the-transaction-cannot-start-and-nothing-is-written',
        create({ name: created }),
        { around: failAdapter(DirectPgTransactionAdapter.prototype, 'run') },
      );
    });

    // -----------------------------------------------------------------------
    // PUT tiers/:id
    // -----------------------------------------------------------------------

    describe('update tier', () => {
      const tierPath = (id: number | string) =>
        `${ROUTE}/tiers/${typeof id === 'number' ? hex(tierId(id)) : id}`;
      const update = (id: number | string, body: unknown) =>
        put(tierPath(id), body);
      const renamed = 'Synthetic Renamed By Test';

      step(
        '251-update-the-name',
        update(2, { name: 'Synthetic Tier Renamed' }),
      );
      step('252-update-the-price', update(2, { price: 25 }));
      step('253-update-the-price-to-zero', update(2, { price: 0 }));
      step('254-update-the-currency', update(2, { currency: 'USD' }));
      step(
        '255-update-the-benefits',
        update(2, { benefits: ['Synthetic perk X'] }),
      );
      step(
        '256-update-the-benefits-to-an-empty-list',
        update(2, { benefits: [] }),
      );
      step(
        '257-update-the-cashback-bonus',
        update(2, { cashback_bonus_percent: 4 }),
      );
      step(
        '258-update-the-cashback-bonus-to-zero',
        update(2, { cashback_bonus_percent: 0 }),
      );
      step('259-update-is-active-to-false', update(2, { is_active: false }));
      step(
        '260-update-is-active-text-false-reads-as-false',
        update(2, { is_active: 'false' }),
      );
      step(
        '261-update-is-active-text-maybe-reads-as-false',
        update(2, { is_active: 'maybe' }),
      );
      step('262-update-is-active-to-true', update(4, { is_active: true }));
      step('263-update-the-sort-order', update(2, { sort_order: 9 }));
      step('264-update-the-sort-order-to-zero', update(2, { sort_order: 0 }));
      step(
        '265-update-the-name-to-an-empty-text-is-saved',
        update(2, { name: '' }),
      );
      step(
        '266-update-every-field-at-once',
        update(2, {
          name: 'Synthetic Tier Renamed',
          price: 25,
          currency: 'USD',
          benefits: ['Synthetic perk X'],
          cashback_bonus_percent: 4,
          is_active: false,
          sort_order: 9,
        }),
      );
      step(
        '267-update-with-the-stored-values-writes-no-audit-row',
        update(2, { name: 'Synthetic Tier Plus', price: 200 }),
      );
      step('268-update-with-an-empty-body-writes-no-audit-row', update(2, {}));
      step(
        '269-update-an-unknown-tier-answers-404',
        update(hex(tierId(60)), { name: 'Synthetic Renamed' }),
      );
      step(
        '270-update-with-a-bad-id-is-refused-before-any-read',
        update('not-an-id', { name: 'Synthetic Renamed' }),
      );
      step(
        '271-update-the-revenuecat-tier-to-inactive-is-refused-with-its-code',
        update(REVENUECAT_TIER, { is_active: false }),
      );
      step(
        '272-update-the-revenuecat-tier-name-is-allowed',
        update(REVENUECAT_TIER, { name: 'Synthetic Tier Gold Renamed' }),
      );
      step(
        '273-update-the-revenuecat-tier-to-active-is-allowed',
        update(REVENUECAT_TIER, { is_active: true }),
        {
          edit: (w) => ({
            ...w,
            tiers: w.tiers.map((row) =>
              hex(row._id as ReturnType<typeof tierId>) ===
              hex(tierId(REVENUECAT_TIER))
                ? { ...row, is_active: false }
                : row,
            ),
          }),
        },
      );
      step(
        '274-update-an-absent-revenuecat-tier-to-inactive-answers-404-before-the-revenuecat-check',
        update(REVENUECAT_TIER, { is_active: false }),
        { edit: without('tiers', [REVENUECAT_TIER]) },
      );
      step(
        '275-update-with-a-negative-price-is-refused',
        update(2, { price: -1 }),
      );
      step(
        '276-update-with-an-unknown-field-is-refused',
        update(2, { colour: 'red' }),
      );
      step(
        '277-update-with-a-name-that-is-not-text-is-refused',
        update(2, { name: 123 }),
      );
      step('278-update-thailand-team-is-allowed', update(2, { price: 25 }), {
        as: THAILAND,
      });
      step(
        '279-update-singapore-team-is-refused-the-thai-list',
        update(2, { price: 25 }),
        { as: SINGAPORE },
      );
      step(
        '280-update-region-with-thailand-is-allowed',
        update(2, { price: 25 }),
        {
          as: REGION,
        },
      );
      step(
        '281-update-region-with-no-country-is-refused',
        update(2, { price: 25 }),
        { as: NO_REGION },
      );
      step(
        '282-update-the-read-of-the-tier-fails-and-nothing-is-written',
        update(2, { price: 25 }),
        {
          around: failAdapter(
            PostgresMembershipAdapter.prototype,
            'findTierById',
          ),
        },
      );
      step(
        '283-update-the-store-refuses-the-save-and-the-transaction-is-aborted',
        update(2, { name: renamed }),
        {
          around: refuseTableWrites('membership_tiers'),
        },
      );
      step(
        '284-update-the-store-refuses-the-audit-row-and-the-save-is-rolled-back',
        update(2, { price: 25 }),
        {
          around: refuseTableWrites('admin_activity_events'),
        },
      );
      step(
        '285-update-the-save-answering-no-tier-is-a-404-stand-in-answers-null',
        update(2, { price: 25 }),
        {
          around: answerAdapterOnce(
            PostgresMembershipAdapter.prototype,
            'findByIdAndUpdate',
            null,
          ),
        },
      );
      step(
        '286-update-the-currency-to-an-empty-text-is-saved',
        update(2, { currency: '' }),
      );
      step(
        '287-update-a-tier-changed-after-the-read-is-read-again-so-the-audit-row-names-the-new-old-price',
        update(2, { price: 25 }),
        {
          around: beforeAdapter(
            PostgresMembershipAdapter.prototype,
            'findByIdAndUpdate',
            () =>
              pool.query(
                `UPDATE "${schema}".membership_tiers SET price = '777' WHERE id = $1`,
                [hex(tierId(2))],
              ),
          ),
        },
      );
    });

    // -----------------------------------------------------------------------
    // DELETE tiers/:id
    // -----------------------------------------------------------------------

    describe('delete tier', () => {
      const tierPath = (id: number | string) =>
        `${ROUTE}/tiers/${typeof id === 'number' ? hex(tierId(id)) : id}`;
      const remove = (id: number | string) => del(tierPath(id));
      // Tier 5 has a cancelled and an expired member and nothing else.
      const tierFive = addRows({
        users: [member(9, 'TH'), member(10, 'TH')],
        tiers: [tier(5, 'Synthetic Tier Retired', { sort_order: 5 })],
        memberships: [
          membership(9, 9, 5, {
            status: 'cancelled',
            cancelled_at: at('2026-11-02T05:00:00.000Z'),
          }),
          membership(10, 10, 5, { status: 'expired' }),
        ],
      });

      step('301-delete-a-tier-with-no-member', remove(4));
      step(
        '302-delete-a-tier-whose-members-are-cancelled-or-expired-and-others-are-active-elsewhere',
        remove(5),
        { edit: tierFive },
      );
      step(
        '303-delete-a-tier-with-active-members-is-refused-and-names-the-count',
        remove(2),
      );
      step(
        '304-delete-a-tier-with-one-active-member-is-refused-and-names-one',
        remove(1),
      );
      step(
        '305-delete-the-revenuecat-tier-with-no-member-is-refused-with-its-code',
        remove(REVENUECAT_TIER),
        {
          edit: (w) => ({
            ...w,
            memberships: w.memberships.filter(
              (row) =>
                hex(row.tier_id as ReturnType<typeof tierId>) !==
                hex(tierId(REVENUECAT_TIER)),
            ),
          }),
        },
      );
      step(
        '306-delete-the-revenuecat-tier-with-members-is-refused-before-they-are-counted',
        remove(REVENUECAT_TIER),
      );
      step('307-delete-an-unknown-tier-answers-404', remove(hex(tierId(60))));
      step(
        '308-delete-with-a-bad-id-is-refused-before-any-read',
        remove('not-an-id'),
      );
      step('309-delete-thailand-team-is-allowed', remove(4), { as: THAILAND });
      step('310-delete-singapore-team-is-refused-the-thai-list', remove(4), {
        as: SINGAPORE,
      });
      step('311-delete-region-with-thailand-is-allowed', remove(4), {
        as: REGION,
      });
      step('312-delete-region-with-no-country-is-refused', remove(4), {
        as: NO_REGION,
      });
      step(
        '313-delete-the-read-of-the-tier-fails-and-nothing-is-written',
        remove(4),
        {
          around: failAdapter(
            PostgresMembershipAdapter.prototype,
            'findTierById',
          ),
        },
      );
      step(
        '314-delete-the-count-of-active-members-fails-and-the-transaction-is-aborted',
        remove(4),
        {
          around: failAdapter(
            PostgresMembershipAdapter.prototype,
            'countDocuments',
          ),
        },
      );
      step(
        '315-delete-the-delete-fails-and-the-transaction-is-aborted',
        remove(4),
        {
          around: failAdapter(
            PostgresMembershipAdapter.prototype,
            'deleteTierById',
          ),
        },
      );
      step(
        '316-delete-the-store-refuses-the-audit-row-and-the-tier-is-kept',
        remove(4),
        {
          around: refuseTableWrites('admin_activity_events'),
        },
      );
      step(
        '317-delete-that-matches-no-tier-is-a-404-stand-in-answers-zero-deleted',
        remove(4),
        {
          around: answerAdapterOnce(
            PostgresMembershipAdapter.prototype,
            'deleteTierById',
            0,
          ),
        },
      );
      step(
        '318-delete-an-absent-revenuecat-tier-answers-404-before-the-revenuecat-check',
        remove(REVENUECAT_TIER),
        { edit: without('tiers', [REVENUECAT_TIER]) },
      );
      // An admin assignment commits after the delete counted: it adds an
      // active member and writes the tier row (the fence), so the delete
      // loses, runs again and counts the new member.
      step(
        '319-delete-a-tier-that-gains-a-member-after-its-count-is-run-again-and-refused-with-the-new-count',
        remove(4),
        {
          around: beforeAdapter(
            PostgresMembershipAdapter.prototype,
            'deleteTierById',
            async () => {
              const row = membership(41, 11, 4);
              await pool.query(
                `INSERT INTO "${schema}".memberships (
                   id, user_id, tier_id, tier_assignment_started_at, status,
                   start_date, end_date, cancelled_at, cancellation_reason, source,
                   created_at, updated_at
                 ) VALUES ($1, $2, $3, $4::timestamptz, $5, $6::timestamptz, $7::timestamptz, $8::timestamptz, $9, $10, $11::timestamptz, $12::timestamptz)`,
                [
                  hex(row._id as { toHexString(): string }),
                  hex(row.user_id as { toHexString(): string }),
                  hex(row.tier_id as { toHexString(): string }),
                  (row.tier_assignment_started_at as Date).toISOString(),
                  row.status,
                  (row.start_date as Date).toISOString(),
                  (row.end_date as Date).toISOString(),
                  null,
                  null,
                  row.source,
                  (row.createdAt as Date).toISOString(),
                  (row.updatedAt as Date).toISOString(),
                ],
              );
              await pool.query(
                `UPDATE "${schema}".membership_tiers
                 SET assignment_fence = COALESCE(assignment_fence, 0) + 1
                 WHERE id = $1`,
                [hex(tierId(4))],
              );
              throw Object.assign(
                new Error(
                  'could not serialize access due to concurrent update',
                ),
                { code: '40001' },
              );
            },
          ),
        },
      );
    });

    // -----------------------------------------------------------------------
    // GET users (the member list)
    // -----------------------------------------------------------------------

    describe('member list', () => {
      const list = (query = '') => get(`${ROUTE}/users${query}`);
      // A member whose username only matches a search typed without escaping
      // its dot and plus.
      const lookalike = addRows({
        users: [member(9, 'TH', { username: 'syntheticXsix' })],
        memberships: [
          membership(9, 9, 2, { createdAt: at('2026-11-11T05:00:00.000Z') }),
        ],
      });

      step(
        '401-list-every-membership-newest-first-with-its-member-and-tier',
        list(),
      );
      step('402-list-with-no-membership-answers-an-empty-page', list(), {
        edit: only({ memberships: [] }),
      });
      step('403-list-page-2-of-limit-2', list('?page=2&limit=2'));
      step(
        '404-list-limit-1-keeps-one-row-and-counts-them-all',
        list('?limit=1'),
      );
      step('405-list-limit-over-100-reads-as-100', list('?limit=500'));
      step('406-list-limit-0-reads-as-the-default-20', list('?limit=0'));
      step('407-list-page-0-reads-as-page-1', list('?page=0'));
      step('408-list-a-negative-limit-reads-as-1', list('?limit=-5'));
      step(
        '409-list-a-limit-that-is-not-a-number-is-refused',
        list('?limit=abc'),
      );
      step(
        '410-list-a-page-that-is-not-a-number-is-refused',
        list('?page=abc'),
      );
      step('411-list-status-active', list('?status=active'));
      step('412-list-status-cancelled', list('?status=cancelled'));
      step('413-list-status-expired', list('?status=expired'));
      step(
        '414-list-a-status-outside-the-list-is-refused',
        list('?status=frozen'),
      );
      step('415-list-auto-renew-true', list('?autoRenew=true'));
      step(
        '416-list-auto-renew-false-includes-rows-with-no-renewal-flag',
        list('?autoRenew=false'),
      );
      step(
        '417-list-auto-renew-that-is-not-true-or-false-is-refused',
        list('?autoRenew=maybe'),
      );
      step('418-list-one-tier', list(`?${tierQuery(2)}`));
      step(
        '419-list-a-tier-id-that-is-not-an-id-is-refused',
        list('?tierId=not-an-id'),
      );
      step('420-list-search-matches-an-email-only', list('?search=member.1'));
      step(
        '421-list-search-matches-a-username-only',
        list('?search=synthetic_two'),
      );
      step('422-list-search-ignores-case', list('?search=SYNTHETIC_TWO'));
      step(
        '423-list-search-trims-the-text',
        list('?search=%20%20member.3%20%20'),
      );
      step(
        '424-list-search-reads-a-dot-and-a-plus-literally-and-skips-a-lookalike',
        list('?search=synthetic.six%2B'),
        { edit: lookalike },
      );
      step(
        '425-list-search-with-no-match-is-empty',
        list('?search=nothing-matches'),
      );
      step(
        '426-list-search-status-and-tier-together',
        list(`?search=synthetic&status=active&${tierQuery(2)}&autoRenew=true`),
      );
      step(
        '427-list-thailand-team-sees-its-members-and-those-with-no-market',
        list(),
        {
          as: THAILAND,
        },
      );
      step('428-list-singapore-team-sees-only-its-member', list(), {
        as: SINGAPORE,
      });
      step('429-list-vietnam-team-sees-its-members', list(), { as: VIETNAM });
      step('430-list-region-sees-the-members-of-its-countries', list(), {
        as: REGION,
      });
      step(
        '431-list-region-with-no-country-lists-nothing-and-reads-nothing',
        list(),
        {
          as: NO_REGION,
        },
      );
      step(
        '432-list-country-team-with-no-country-lists-nothing-and-reads-nothing',
        list(),
        {
          as: NO_COUNTRY,
        },
      );
      step(
        '433-list-thailand-team-search-keeps-the-market-and-the-text',
        list('?search=member'),
        { as: THAILAND },
      );
      step(
        '434-list-thailand-team-search-for-a-member-of-another-market-is-empty',
        list('?search=synthetic_four'),
        { as: THAILAND },
      );
      step(
        '435-list-singapore-team-search-for-a-member-with-no-market-is-empty',
        list('?search=synthetic_three'),
        { as: SINGAPORE },
      );
      step(
        '436-list-thailand-team-with-status-and-tier',
        list(`?status=active&${tierQuery(2)}`),
        { as: THAILAND },
      );
      step('437-list-member-read-fails-answers-500', list('?search=member'), {
        around: failAdapter(
          PostgresMembershipAdapter.prototype,
          'listNewestFirst',
        ),
      });
      step('438-list-membership-read-fails-answers-500', list(), {
        around: failAdapter(
          PostgresMembershipAdapter.prototype,
          'listNewestFirst',
        ),
      });
      step('439-list-membership-count-fails-answers-500', list(), {
        around: failAdapter(
          PostgresMembershipAdapter.prototype,
          'countDocuments',
        ),
      });
      step('440-list-a-negative-page-reads-as-page-1', list('?page=-5'));
      step(
        '441-list-region-with-no-country-answers-the-empty-list-before-it-reads-the-filters',
        list('?status=frozen'),
        { as: NO_REGION },
      );
    });

    // -----------------------------------------------------------------------
    // GET users/summary
    // -----------------------------------------------------------------------

    describe('member summary', () => {
      const summary = (query = '') => get(`${ROUTE}/users/summary${query}`);
      const BKK_MONTH_START = '2026-10-31T17:00:00.000Z';
      const BKK_NEXT_MONTH_START = '2026-11-30T17:00:00.000Z';
      const withoutLedgerIndex: Around = async (go) => {
        const spy = jest
          .spyOn(
            PostgresMembershipSummaryAdapter.prototype,
            'listLedgerIndexes',
          )
          .mockResolvedValueOnce([]);
        try {
          await go();
        } finally {
          spy.mockRestore();
        }
      };
      const withoutLedger: Around = async (go) => {
        const spy = jest
          .spyOn(
            PostgresMembershipSummaryAdapter.prototype,
            'listLedgerIndexes',
          )
          .mockResolvedValueOnce('missing');
        try {
          await go();
        } finally {
          spy.mockRestore();
        }
      };
      const indexListingFails =
        (error: () => unknown): Around =>
        async (go) => {
          const spy = jest
            .spyOn(
              PostgresMembershipSummaryAdapter.prototype,
              'listLedgerIndexes',
            )
            .mockRejectedValueOnce(error());
          try {
            await go();
          } finally {
            spy.mockRestore();
          }
        };

      // The ledger as ONE charge by the wanted member (1) and ONE row that
      // differs from it in one clause alone, for member 2.
      const pair = (decoy: Row) =>
        only({ ledger: [charge(1, 1), charge(2, 2, decoy)] });
      // Members 9 and 10 each add a membership for one left-frame near miss.
      const near = (row: Row) =>
        addRows({
          users: [member(9, 'TH')],
          memberships: [membership(9, 9, 2, row)],
        });

      // --- the switch and the readiness of the ledger
      step(
        '501-summary-ledger-off-counts-the-left-and-reports-no-paid-count',
        summary(),
      );
      step('502-summary-ledger-switch-text-true-is-not-on', summary(), {
        around: withEnv('GOGOPASS_BILLING_LEDGER_ENABLED', 'true'),
      });
      step(
        '503-summary-ledger-on-counts-the-members-charged-in-the-month',
        summary(),
        {
          edit: only({
            ledger: [
              charge(1, 1, { event_type: 'initial' }),
              charge(2, 2),
              charge(3, 3, { event_type: 'refund' }),
              charge(4, 4, { event_type: 'initial', price_minor: 0 }),
              charge(5, 5, { environment: 'sandbox' }),
              charge(6, 6, {
                purchased_at: at('2026-10-10T05:00:00.000Z'),
                observed_at: at('2026-10-10T05:00:00.000Z'),
              }),
            ],
          }),
          around: ledgerOn,
        },
      );
      step(
        '504-summary-ledger-on-with-an-index-missing-reports-no-paid-count',
        summary(),
        {
          around: both(ledgerOn, withoutLedgerIndex),
        },
      );
      step(
        '505-summary-ledger-on-with-no-ledger-collection-reports-no-paid-count',
        summary(),
        {
          around: both(ledgerOn, withoutLedger),
        },
      );
      step(
        '506-summary-ledger-on-listing-fails-with-code-26-reports-no-paid-count',
        summary(),
        {
          around: both(ledgerOn, withoutLedger),
        },
      );
      step(
        '507-summary-ledger-on-listing-fails-with-the-namespace-name-reports-no-paid-count',
        summary(),
        {
          around: both(ledgerOn, withoutLedger),
        },
      );
      step(
        '508-summary-ledger-on-listing-fails-with-another-error-answers-500',
        summary(),
        {
          around: both(
            ledgerOn,
            indexListingFails(() =>
              Object.assign(new Error('mongo down'), { code: 13 }),
            ),
          ),
        },
      );

      // --- the left frame: near misses, one clause each (ledger off)
      step(
        '510-summary-left-counts-an-expired-membership-ending-at-the-start-of-the-month',
        summary(),
        {
          edit: near({ status: 'expired', end_date: at(BKK_MONTH_START) }),
        },
      );
      step(
        '511-summary-left-skips-an-expired-membership-ending-just-before-the-month',
        summary(),
        {
          edit: near({
            status: 'expired',
            end_date: at('2026-10-31T16:59:59.999Z'),
          }),
        },
      );
      step(
        '512-summary-left-skips-an-expired-membership-ending-at-the-start-of-the-next-month',
        summary(),
        {
          edit: near({ status: 'expired', end_date: at(BKK_NEXT_MONTH_START) }),
        },
      );
      step(
        '513-summary-left-counts-a-cancelled-membership-cancelled-at-the-start-of-the-month',
        summary(),
        {
          edit: near({
            status: 'cancelled',
            cancelled_at: at(BKK_MONTH_START),
          }),
        },
      );
      step(
        '514-summary-left-skips-a-cancelled-membership-cancelled-just-before-the-month',
        summary(),
        {
          edit: near({
            status: 'cancelled',
            cancelled_at: at('2026-10-31T16:59:59.999Z'),
          }),
        },
      );
      step(
        '515-summary-left-skips-a-cancelled-membership-cancelled-at-the-start-of-the-next-month',
        summary(),
        {
          edit: near({
            status: 'cancelled',
            cancelled_at: at(BKK_NEXT_MONTH_START),
          }),
        },
      );
      step(
        '516-summary-left-skips-a-cancelled-membership-that-only-ends-in-the-month',
        summary(),
        {
          edit: near({
            status: 'cancelled',
            cancelled_at: at('2026-12-05T05:00:00.000Z'),
            end_date: at('2026-11-20T05:00:00.000Z'),
          }),
        },
      );
      step(
        '517-summary-left-skips-an-expired-membership-that-was-only-cancelled-in-the-month',
        summary(),
        {
          edit: near({
            status: 'expired',
            end_date: at('2026-12-05T05:00:00.000Z'),
            cancelled_at: at('2026-11-20T05:00:00.000Z'),
          }),
        },
      );
      step(
        '518-summary-left-skips-an-active-membership-ending-in-the-month',
        summary(),
        {
          edit: near({
            status: 'active',
            end_date: at('2026-11-20T05:00:00.000Z'),
          }),
        },
      );

      // --- the paid frame: one clause each (ledger on)
      step('530-summary-paid-counts-a-first-payment-and-a-renewal', summary(), {
        edit: only({
          ledger: [charge(1, 1, { event_type: 'initial' }), charge(2, 2)],
        }),
        around: ledgerOn,
      });
      step('531-summary-paid-skips-a-refund', summary(), {
        edit: pair({ event_type: 'refund' }),
        around: ledgerOn,
      });
      step('532-summary-paid-skips-a-charge-of-zero', summary(), {
        edit: pair({ price_minor: 0 }),
        around: ledgerOn,
      });
      step('533-summary-paid-counts-a-charge-of-one-minor-unit', summary(), {
        edit: pair({ price_minor: 1 }),
        around: ledgerOn,
      });
      step('534-summary-paid-skips-a-sandbox-charge', summary(), {
        edit: pair({ environment: 'sandbox' }),
        around: ledgerOn,
      });
      step(
        '535-summary-paid-counts-a-purchase-in-the-month-observed-outside-it',
        summary(),
        {
          edit: pair({ observed_at: at('2026-10-10T05:00:00.000Z') }),
          around: ledgerOn,
        },
      );
      step(
        '536-summary-paid-counts-a-charge-with-no-purchase-time-observed-in-the-month',
        summary(),
        {
          edit: pair({ purchased_at: null }),
          around: ledgerOn,
        },
      );
      step(
        '537-summary-paid-skips-a-purchase-before-the-month-observed-inside-it',
        summary(),
        {
          edit: pair({ purchased_at: at('2026-10-10T05:00:00.000Z') }),
          around: ledgerOn,
        },
      );
      step(
        '538-summary-paid-counts-a-purchase-at-the-start-of-the-month',
        summary(),
        {
          edit: pair({
            purchased_at: at(BKK_MONTH_START),
            observed_at: at('2026-10-01T05:00:00.000Z'),
          }),
          around: ledgerOn,
        },
      );
      step(
        '539-summary-paid-skips-a-purchase-just-before-the-month',
        summary(),
        {
          edit: pair({
            purchased_at: at('2026-10-31T16:59:59.999Z'),
            observed_at: at('2026-11-12T05:00:00.000Z'),
          }),
          around: ledgerOn,
        },
      );
      step(
        '540-summary-paid-skips-a-purchase-at-the-start-of-the-next-month',
        summary(),
        {
          edit: pair({
            purchased_at: at(BKK_NEXT_MONTH_START),
            observed_at: at('2026-11-12T05:00:00.000Z'),
          }),
          around: ledgerOn,
        },
      );
      step(
        '541-summary-paid-counts-an-unstamped-charge-observed-at-the-start-of-the-month',
        summary(),
        {
          edit: pair({ purchased_at: null, observed_at: at(BKK_MONTH_START) }),
          around: ledgerOn,
        },
      );
      step(
        '542-summary-paid-skips-an-unstamped-charge-observed-just-before-the-month',
        summary(),
        {
          edit: pair({
            purchased_at: null,
            observed_at: at('2026-10-31T16:59:59.999Z'),
          }),
          around: ledgerOn,
        },
      );
      step(
        '543-summary-paid-skips-an-unstamped-charge-observed-at-the-start-of-the-next-month',
        summary(),
        {
          edit: pair({
            purchased_at: null,
            observed_at: at(BKK_NEXT_MONTH_START),
          }),
          around: ledgerOn,
        },
      );
      step('544-summary-paid-counts-a-member-once-for-two-charges', summary(), {
        edit: only({
          ledger: [
            charge(1, 1),
            charge(2, 1, { event_type: 'initial' }),
            charge(3, 2),
          ],
        }),
        around: ledgerOn,
      });
      step(
        '545-summary-paid-counts-a-charge-with-no-member-link-for-nobody',
        summary(),
        {
          edit: (w) => ({
            ...w,
            ledger: [charge(1, null)],
            memberships: [
              ...w.memberships,
              // A broken row with no member, which a charge with no link would
              // match if its missing member were let through.
              { ...membership(9, 9, 1), user_id: null },
            ],
          }),
          around: ledgerOn,
        },
      );
      step(
        '546-summary-paid-counts-a-charged-member-with-no-membership-for-nobody',
        summary(),
        {
          edit: only({ ledger: [charge(1, 6)], memberships: [] }),
          around: ledgerOn,
        },
      );
      step(
        '547-summary-paid-with-no-charge-counts-zero-and-counts-no-membership',
        summary(),
        {
          edit: only({ ledger: [] }),
          around: ledgerOn,
        },
      );

      // --- the list's own query narrows both frames
      const queryLedger = [
        charge(1, 1),
        charge(2, 2),
        charge(3, 3),
        charge(4, 4),
        charge(6, 6),
      ];
      step(
        '550-summary-tier-narrows-both-frames',
        summary(`?${tierQuery(2)}`),
        {
          edit: only({ ledger: queryLedger }),
          around: ledgerOn,
        },
      );
      step(
        '551-summary-auto-renew-true-narrows-both-frames',
        summary('?autoRenew=true'),
        {
          edit: only({ ledger: [charge(1, 1), charge(2, 2), charge(8, 8)] }),
          around: ledgerOn,
        },
      );
      step(
        '552-summary-auto-renew-false-narrows-both-frames',
        summary('?autoRenew=false'),
        {
          edit: only({ ledger: [charge(1, 1), charge(2, 2), charge(4, 4)] }),
          around: ledgerOn,
        },
      );
      step(
        '553-summary-status-narrows-the-paid-frame-and-not-the-left-frame',
        summary('?status=active'),
        {
          edit: only({ ledger: [charge(1, 1), charge(6, 6)] }),
          around: ledgerOn,
        },
      );
      step(
        '554-summary-search-narrows-both-frames',
        summary('?search=synthetic_t'),
        {
          edit: only({ ledger: queryLedger }),
          around: ledgerOn,
        },
      );
      step('555-summary-thailand-team-counts-its-members-only', summary(), {
        as: THAILAND,
        edit: only({ ledger: queryLedger }),
        around: ledgerOn,
      });
      step(
        '556-summary-thailand-team-search-keeps-the-market-and-the-text',
        summary('?search=member'),
        {
          as: THAILAND,
          edit: only({ ledger: queryLedger }),
          around: ledgerOn,
        },
      );
      step(
        '557-summary-region-with-no-country-counts-zero-and-reads-no-member',
        summary(),
        {
          as: NO_REGION,
          edit: only({ ledger: queryLedger }),
          around: ledgerOn,
        },
      );
      step(
        '558-summary-region-with-no-country-and-ledger-off-reports-no-paid-count',
        summary(),
        {
          as: NO_REGION,
        },
      );
      step(
        '559-summary-a-status-outside-the-list-is-refused',
        summary('?status=frozen'),
        {
          around: ledgerOn,
        },
      );
      step(
        '560-summary-a-tier-id-that-is-not-an-id-is-refused',
        summary('?tierId=not-an-id'),
      );
      step(
        '561-summary-member-read-fails-answers-500',
        summary('?search=member'),
        {
          around: failAdapter(
            PostgresMembershipSummaryAdapter.prototype,
            'countLeftInMonth',
          ),
        },
      );
      step('562-summary-left-count-fails-answers-500', summary(), {
        around: failAdapter(
          PostgresMembershipSummaryAdapter.prototype,
          'countLeftInMonth',
        ),
      });
      step('563-summary-ledger-read-fails-answers-500', summary(), {
        edit: only({ ledger: [charge(1, 1)] }),
        around: both(
          ledgerOn,
          failAdapter(
            PostgresMembershipSummaryAdapter.prototype,
            'listChargedMemberIds',
          ),
        ),
      });
      step('564-summary-paid-count-fails-answers-500', summary(), {
        edit: only({ ledger: [charge(1, 1)] }),
        around: both(
          ledgerOn,
          failAdapter(
            PostgresMembershipSummaryAdapter.prototype,
            'countChargedMembers',
          ),
        ),
      });
      step(
        '565-summary-status-expired-narrows-the-paid-frame-and-not-the-left-frame',
        summary('?status=expired'),
        {
          edit: only({ ledger: [charge(1, 1), charge(5, 5)] }),
          around: ledgerOn,
        },
      );
      step(
        '566-summary-region-with-no-country-answers-zero-before-it-reads-the-filters',
        summary('?status=frozen'),
        { as: NO_REGION },
      );
    });

    // -----------------------------------------------------------------------
    // PUT users/:userId/tier
    // -----------------------------------------------------------------------

    describe('change tier', () => {
      const change = (
        user: number | string,
        tierRef: number | string | undefined,
      ) =>
        put(
          `${ROUTE}/users/${typeof user === 'number' ? hex(memberId(user)) : user}/tier`,
          tierRef === undefined
            ? {}
            : {
                tierId:
                  typeof tierRef === 'number' ? hex(tierId(tierRef)) : tierRef,
              },
        );

      step(
        '601-change-moves-a-member-to-another-tier-and-stamps-the-server-clock',
        change(1, 3),
      );
      step(
        '602-change-to-the-tier-the-member-already-has-keeps-the-start-time',
        change(1, 2),
      );
      step('603-change-moves-a-legacy-membership-with-no-source', change(3, 2));
      step(
        '604-change-refuses-a-membership-managed-by-revenuecat',
        change(2, 1),
      );
      step(
        '605-change-for-a-member-with-no-membership-answers-404',
        change(9, 1),
        {
          edit: addRows({ users: [member(9, 'TH')] }),
        },
      );
      step(
        '606-change-for-a-member-with-no-row-and-no-membership-answers-404-for-head-office',
        change(hex(memberId(71)), 1),
      );
      step(
        '607-change-to-an-unknown-tier-answers-404-and-writes-nothing',
        change(1, hex(tierId(60))),
      );
      step(
        '608-change-with-a-bad-member-id-is-refused-before-any-read',
        change('not-an-id', 1),
      );
      step(
        '609-change-with-a-bad-tier-id-is-refused-before-any-read',
        change(1, 'not-an-id'),
      );
      step('610-change-with-no-tier-id-is-refused', change(1, undefined));
      step('611-change-thailand-team-moves-a-thai-member', change(1, 1), {
        as: THAILAND,
      });
      step(
        '612-change-thailand-team-moves-a-member-with-no-market',
        change(3, 2),
        {
          as: THAILAND,
        },
      );
      step(
        '613-change-thailand-team-is-refused-a-singapore-member',
        change(4, 1),
        {
          as: THAILAND,
        },
      );
      step(
        '614-change-thailand-team-is-refused-a-member-that-does-not-exist',
        change(hex(memberId(70)), 1),
        {
          as: THAILAND,
        },
      );
      step(
        '615-change-singapore-team-is-refused-a-member-with-no-market',
        change(3, 2),
        {
          as: SINGAPORE,
        },
      );
      step('616-change-region-moves-a-member-of-its-countries', change(5, 1), {
        as: REGION,
      });
      step('617-change-region-with-no-country-is-refused', change(1, 1), {
        as: NO_REGION,
      });
      step('618-change-country-team-with-no-country-is-refused', change(1, 1), {
        as: NO_COUNTRY,
      });
      step(
        '619-change-the-scope-read-fails-and-nothing-is-written',
        change(1, 1),
        {
          as: THAILAND,
          around: failAdapter(
            PostgresMembershipAdapter.prototype,
            'memberInMarkets',
          ),
        },
      );
      step(
        '620-change-the-transaction-cannot-start-and-nothing-is-written',
        change(1, 1),
        {
          around: failAdapter(DirectPgTransactionAdapter.prototype, 'run'),
        },
      );
      step(
        '621-change-the-store-refuses-the-fence-and-the-transaction-is-aborted',
        change(1, 1),
        {
          around: refuseTableWrites('membership_tiers'),
        },
      );
      step(
        '622-change-the-store-refuses-the-membership-write-and-the-fence-is-rolled-back',
        change(1, 1),
        {
          around: refuseTableWrites('memberships'),
        },
      );
      step(
        '623-change-the-read-of-the-tier-for-the-answer-fails-and-the-transaction-is-aborted',
        change(1, 1),
        {
          around: failAdapter(
            PostgresMembershipAdapter.prototype,
            'assignTier',
          ),
        },
      );
      step(
        '624-change-the-check-for-a-managed-membership-fails-answers-500',
        change(2, 1),
        {
          around: failAdapter(
            PostgresMembershipAdapter.prototype,
            'hasMembership',
          ),
        },
      );
      step(
        '625-change-moves-the-membership-of-a-member-whose-row-is-gone-for-head-office',
        change(hex(memberId(70)), 1),
      );
      step(
        '626-change-moves-an-expired-membership-too-there-is-no-status-clause',
        change(5, 3),
      );
      step(
        '627-change-moves-a-cancelled-membership-too-there-is-no-status-clause',
        change(6, 3),
      );
    });

    // -----------------------------------------------------------------------
    // PUT users/:userId/cancel
    // -----------------------------------------------------------------------

    describe('cancel membership', () => {
      const cancel = (user: number | string, reason: unknown) =>
        put(
          `${ROUTE}/users/${typeof user === 'number' ? hex(memberId(user)) : user}/cancel`,
          reason === undefined ? {} : { reason },
        );

      step(
        '701-cancel-an-admin-membership-stores-the-time-and-the-reason',
        cancel(1, 'Synthetic reason one'),
      );
      step(
        '702-cancel-a-legacy-membership-with-no-source',
        cancel(3, 'Synthetic reason three'),
      );
      step(
        '703-cancel-a-cancelled-membership-again-rewrites-the-time-and-the-reason',
        cancel(6, 'Synthetic reason again'),
      );
      step(
        '704-cancel-refuses-a-membership-managed-by-revenuecat',
        cancel(2, 'Synthetic reason two'),
      );
      step(
        '705-cancel-for-a-member-with-no-membership-answers-404',
        cancel(9, 'Synthetic reason'),
        {
          edit: addRows({ users: [member(9, 'TH')] }),
        },
      );
      step('706-cancel-with-an-empty-reason-is-saved', cancel(1, ''));
      step('707-cancel-with-no-reason-is-refused', cancel(1, undefined));
      step(
        '708-cancel-with-a-bad-member-id-is-refused-before-any-read',
        cancel('not-an-id', 'Synthetic reason'),
      );
      step(
        '709-cancel-thailand-team-cancels-a-thai-member',
        cancel(1, 'Synthetic reason one'),
        {
          as: THAILAND,
        },
      );
      step(
        '710-cancel-thailand-team-cancels-a-member-with-no-market',
        cancel(3, 'Synthetic reason three'),
        {
          as: THAILAND,
        },
      );
      step(
        '711-cancel-thailand-team-is-refused-a-singapore-member',
        cancel(4, 'Synthetic reason four'),
        {
          as: THAILAND,
        },
      );
      step(
        '712-cancel-region-with-no-country-is-refused',
        cancel(1, 'Synthetic reason one'),
        {
          as: NO_REGION,
        },
      );
      step(
        '713-cancel-the-scope-read-fails-and-nothing-is-written',
        cancel(1, 'Synthetic reason one'),
        {
          as: THAILAND,
          around: failAdapter(
            PostgresMembershipAdapter.prototype,
            'memberInMarkets',
          ),
        },
      );
      step(
        '714-cancel-the-store-refuses-the-write-answers-500',
        cancel(1, 'Synthetic reason one'),
        {
          around: refuseTableWrites('memberships'),
        },
      );
      step(
        '715-cancel-the-check-for-a-managed-membership-fails-answers-500',
        cancel(2, 'Synthetic reason two'),
        {
          around: failAdapter(
            PostgresMembershipAdapter.prototype,
            'hasMembership',
          ),
        },
      );
    });
  },
);
