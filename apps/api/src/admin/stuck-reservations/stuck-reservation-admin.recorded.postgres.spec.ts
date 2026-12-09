import { createHash } from 'node:crypto';
import path from 'node:path';

import { Module } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { STUCK_RESERVATION_GRACE_MS } from 'src/ops-alert/stuck-mint-reservation-alert.service';
import { checkEveryStepReplayed } from 'src/test-support/recorded-boot';
import {
  RECORDED_HQ_ADMIN,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import {
  bootPgAdminApp,
  describePgAdminF5Recorded,
  insertPgDeeplink,
  insertPgReservation,
  pgAdminRecordedHttp,
  withRefusedPgWrites,
} from '../admin-f5-pg-recording-kit';
import { StuckReservationAdminController } from './stuck-reservation-admin.controller';
import { StuckReservationAdminService } from './stuck-reservation-admin.service';
import { STUCK_RESERVATIONS_PORT_PROVIDER } from './stuck-reservations.mongo.adapter';
import { PostgresStuckReservationsAdapter } from './stuck-reservations.postgres.adapter';

@Module({
  imports: [AdminScopeModule, AdminGuardAccountsModule],
  controllers: [StuckReservationAdminController],
  providers: [
    StuckReservationAdminService,
    STUCK_RESERVATIONS_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
  ],
})
class StuckReservationPgRecordedModule {}

const LIST = '/admin/affiliate/stuck-reservations';
const CLEAR = `${LIST}/clear`;
const RESERVATIONS = 'affiliate_mint_reservations';
const ACTIVITY = 'admin_activity_events';
const DEEPLINKS = 'deeplinks';
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const UNIQUE_IDENTITY = 'affiliate_destination_identity_unique_v1';

const sha256 = (text: string) =>
  createHash('sha256').update(text, 'utf8').digest('hex');
const destinationHash = (destination: string) =>
  sha256(destination || 'gogocash:affiliate:general-destination:v1');

const member = (n: number) =>
  new Types.ObjectId(`66a31000000000000000${String(n).padStart(4, '0')}`);
const dest = (n: number) => `https://example.invalid/deal-${n}`;
const trusted = (n: number) => `https://invol.co/synthetic-${n}`;
const reservationId = (n: number) =>
  `fake-reservation-${String(n).padStart(4, '0')}`;

type Reservation = Record<string, unknown>;

function reservation(
  n: number,
  now: number,
  over: Reservation = {},
): Reservation {
  const destination = (over.destination_url as string | undefined) ?? dest(n);
  return {
    _id: reservationId(n),
    source: 'involve',
    user_id: member(n),
    offer_id: 5000 + n,
    merchant_id: n,
    destination_url: destination,
    destination_hash: destinationHash(destination),
    status: 'provider_started',
    owner_token: `owner-${n}`,
    attempt_token: `attempt-${n}`,
    lease_expires_at: new Date(now - 3 * HOUR),
    provider_started_at: new Date(now - 4 * HOUR),
    created_at: new Date(now - 5 * HOUR),
    updated_at: new Date(now - 4 * HOUR),
    ...over,
  };
}

function reservationsAt(now: number): Reservation[] {
  const cutoff = now - STUCK_RESERVATION_GRACE_MS;
  const alerted = { ops_alerted_at: new Date(now - HOUR) };
  return [
    reservation(1, now, {
      lease_expires_at: new Date(now - 2 * HOUR - 5 * 60_000),
      ...alerted,
    }),
    reservation(2, now, { lease_expires_at: new Date(cutoff), ...alerted }),
    reservation(3, now, { lease_expires_at: new Date(cutoff + 1) }),
    reservation(4, now, { status: 'provider_succeeded' }),
    reservation(5, now, { provider_status_code: 503 }),
    reservation(6, now, { tracked_deeplink: trusted(6) }),
    reservation(7, now),
    reservation(8, now),
    reservation(9, now, { destination_url: 'https://example.invalid' }),
    reservation(10, now, { ...alerted }),
    reservation(11, now, { destination_url: '', ...alerted }),
    reservation(12, now, { destination_hash: sha256('synthetic-other-12') }),
    reservation(13, now, { destination_url: 'https://127.0.0.1/deal-13' }),
    reservation(14, now, { provider_status_code: null }),
  ];
}

function deeplinksAt(): Reservation[] {
  const link = (
    n: number,
    deeplink: string,
    over: Reservation = {},
  ): Reservation => ({
    _id: new Types.ObjectId(
      `66a32000000000000000${String(n).padStart(4, '0')}`,
    ),
    source: 'involve',
    user_id: member(n),
    offer_id: 5000 + n,
    merchant_id: n,
    destination_url: dest(n),
    destination_hash: destinationHash(dest(n)),
    deeplink,
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
    ...over,
  });
  const nearMiss = (serial: number, over: Reservation) =>
    link(1, trusted(100 + serial), { _id: undefined, ...over });
  const withId = (serial: number, row: Reservation): Reservation => ({
    ...row,
    _id: new Types.ObjectId(
      `66a33000000000000000${String(serial).padStart(4, '0')}`,
    ),
  });
  return [
    link(7, trusted(7)),
    link(8, 'https://untrusted.example.invalid/synthetic-8'),
    link(12, trusted(12), { destination_hash: sha256('synthetic-other-12') }),
    withId(1, nearMiss(1, { source: 'optimise' })),
    withId(2, nearMiss(2, { user_id: member(21) })),
    withId(3, nearMiss(3, { offer_id: 5999 })),
    withId(4, nearMiss(4, { merchant_id: 99 })),
    withId(
      5,
      nearMiss(5, { destination_hash: destinationHash('synthetic-other-1') }),
    ),
  ];
}

const caller: Record<string, unknown> = structuredClone(RECORDED_HQ_ADMIN);
const resetCaller = () => {
  for (const key of Object.keys(caller)) delete caller[key];
  Object.assign(caller, structuredClone(RECORDED_HQ_ADMIN));
};

const get = (p: string): RecordedRequest => ({ method: 'GET', path: p });
const clear = (body: unknown): RecordedRequest => ({
  method: 'POST',
  path: CLEAR,
  body,
});
const clearIds = (...ns: number[]) =>
  clear({ reservation_ids: ns.map(reservationId) });

describePgAdminF5Recorded(
  'admin stuck reservations, PG19 recorded parity (#6402 Part 29)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let closeApp: () => Promise<void>;
    let pool: Pool;
    let replay: (name: string, req: RecordedRequest) => Promise<void>;
    let unreplayed: (() => string[]) | undefined;
    let clockStep = 0;

    beforeAll(async () => {
      const booted = await bootPgAdminApp({
        modules: [StuckReservationPgRecordedModule],
        guards: [AuthAdminGuard],
        user: caller,
        schema,
      });
      jest.useFakeTimers({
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
      for (const row of deeplinksAt()) {
        await insertPgDeeplink(pool, schema, row);
      }
      const runner = pgAdminRecordedHttp(
        () => booted.app.getHttpServer(),
        path.join(
          __dirname,
          '../../test-support/recorded/admin-stuck-reservations',
        ),
        {
          pool: () => pool,
          schema,
          tables: [
            { effectKey: 'reservations', table: RESERVATIONS },
            { effectKey: 'activity', table: ACTIVITY },
          ],
        },
      );
      replay = runner;
      unreplayed = runner.unreplayed;
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        if (unreplayed) {
          checkEveryStepReplayed(
            unreplayed(),
            'admin-stuck-reservations',
            undefined,
          );
        }
      } finally {
        if (closeApp) await closeApp();
      }
    });

    beforeEach(() => {
      clockStep += 1;
      jest.setSystemTime(new Date(RECORDED_AT.getTime() + clockStep * 60_000));
    });

    afterEach(() => {
      jest.restoreAllMocks();
      resetCaller();
    });

    const seed = async (rows: Reservation[] = reservationsAt(Date.now())) => {
      await pool.query(`DELETE FROM "${schema}"."${ACTIVITY}"`);
      await pool.query(`DELETE FROM "${schema}"."${RESERVATIONS}"`);
      for (const row of rows) {
        await insertPgReservation(pool, schema, row);
      }
    };

    const failAdapter = async (
      method:
        | 'listStartedLeasedBy'
        | 'findCachedDeeplinks'
        | 'findReservation'
        | 'findUnchanged'
        | 'releaseAsRejected',
      answer: () => Promise<unknown>,
      run: () => Promise<void>,
      nth = 1,
    ) => {
      const proto =
        PostgresStuckReservationsAdapter.prototype as unknown as Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        >;
      const original = proto[method];
      let calls = 0;
      const spy = jest.spyOn(proto, method).mockImplementation(function (
        this: unknown,
        ...args: unknown[]
      ) {
        calls += 1;
        return calls === nth ? answer() : original.apply(this, args);
      });
      try {
        await run();
      } finally {
        spy.mockRestore();
      }
    };

    const step = (
      name: string,
      req: RecordedRequest,
      as: Record<string, unknown> = {},
    ) =>
      it(name, async () => {
        await seed();
        Object.assign(caller, as);
        await replay(name, req);
      });

    it('01-list-with-no-reservations', async () => {
      await seed([]);
      await replay('01-list-with-no-reservations', get(LIST));
    });
    step('02-list-every-kind-of-row', get(LIST));

    it('03-list-two-cached-links-for-one-row', async () => {
      await seed();
      await pool.query(`DROP INDEX IF EXISTS "${schema}"."${UNIQUE_IDENTITY}"`);
      const secondId = new Types.ObjectId(member(7));
      const second = { ...deeplinksAt()[0], _id: secondId };
      await insertPgDeeplink(pool, schema, second);
      try {
        await replay('03-list-two-cached-links-for-one-row', get(LIST));
      } finally {
        await pool.query(
          `DELETE FROM "${schema}"."${DEEPLINKS}" WHERE id = $1`,
          [secondId.toHexString()],
        );
        await pool.query(
          `CREATE UNIQUE INDEX "${UNIQUE_IDENTITY}" ON "${schema}"."${DEEPLINKS}" (source, user_id, offer_id, merchant_id, destination_hash) NULLS NOT DISTINCT WHERE (destination_hash IS NOT NULL AND source IS NOT NULL)`,
        );
      }
    });

    step('04-list-viewer-refused', get(LIST), { role: 'viewer' });

    it('05-list-reservation-read-fails', async () => {
      await seed();
      await failAdapter(
        'listStartedLeasedBy',
        () => Promise.reject(new Error('pg down')),
        () => replay('05-list-reservation-read-fails', get(LIST)),
      );
    });

    it('06-list-link-read-fails', async () => {
      await seed();
      await failAdapter(
        'findCachedDeeplinks',
        () => Promise.reject(new Error('pg down')),
        () => replay('06-list-link-read-fails', get(LIST)),
      );
    });

    step('07-clear-without-ids', clear({}));
    step('08-clear-empty-ids', clear({ reservation_ids: [] }));
    step(
      '09-clear-201-ids-refused',
      clear({
        reservation_ids: Array.from({ length: 201 }, (_, i) => `fake-${i}`),
      }),
    );
    step(
      '10-clear-id-as-operator-refused',
      clear({ reservation_ids: [{ $gt: '' }] }),
    );
    step(
      '11-clear-unknown-id',
      clear({ reservation_ids: ['fake-reservation-9999'] }),
    );
    step('12-clear-not-stuck-by-status', clearIds(4));
    step('13-clear-not-stuck-by-lease', clearIds(3));
    step('14-clear-answer-code-on-row', clearIds(5));
    step('15-clear-tracked-link-on-row', clearIds(6));
    step('16-clear-trusted-link-exists', clearIds(7));
    step('17-clear-untrusted-link-exists', clearIds(8));
    step('18-clear-unreadable-destination', clearIds(9));
    step('19-clear-one-stuck-row', clearIds(1));
    step('20-clear-general-destination', clearIds(11));
    step('21-clear-lease-at-cutoff', clearIds(2));
    step(
      '22-clear-mixed-batch',
      clear({
        reservation_ids: [
          reservationId(10),
          'fake-reservation-9999',
          reservationId(4),
          reservationId(1),
          reservationId(7),
        ],
      }),
    );
    step('23-clear-hash-of-another-url', clearIds(12));
    step('24-clear-same-id-twice', clearIds(1, 1));

    it('25-clear-row-changed-before-the-write', async () => {
      await seed();
      const proto =
        PostgresStuckReservationsAdapter.prototype as unknown as Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        >;
      const original = proto.findReservation;
      const spy = jest
        .spyOn(proto, 'findReservation')
        .mockImplementation(async function (this: unknown, ...args: unknown[]) {
          const found = await original.apply(this, args);
          await pool.query(
            `UPDATE "${schema}"."${RESERVATIONS}" SET status = 'provider_succeeded' WHERE id = $1`,
            [reservationId(1)],
          );
          return found;
        });
      try {
        await replay('25-clear-row-changed-before-the-write', clearIds(1));
      } finally {
        spy.mockRestore();
      }
    });

    it('26-clear-write-matches-nothing', async () => {
      await seed();
      await failAdapter(
        'releaseAsRejected',
        () => Promise.resolve(false),
        () => replay('26-clear-write-matches-nothing', clearIds(1)),
      );
    });

    it('27-clear-audit-refused-rolls-back', async () => {
      await seed();
      await withRefusedPgWrites(pool, schema, ACTIVITY, null, () =>
        replay('27-clear-audit-refused-rolls-back', clearIds(1)),
      );
    });

    it('28-clear-reservation-write-refused', async () => {
      await seed();
      await withRefusedPgWrites(pool, schema, RESERVATIONS, null, () =>
        replay('28-clear-reservation-write-refused', clearIds(1)),
      );
    });

    step('29-clear-without-identity', clearIds(1), {
      sub: undefined,
      username: undefined,
    });
    step('30-clear-viewer-refused', clearIds(1), { role: 'viewer' });

    it('31-clear-first-read-fails', async () => {
      await seed();
      await failAdapter(
        'findReservation',
        () => Promise.reject(new Error('pg down')),
        () => replay('31-clear-first-read-fails', clearIds(1)),
      );
    });

    it('32-clear-read-in-transaction-fails', async () => {
      await seed();
      await failAdapter(
        'findUnchanged',
        () => Promise.reject(new Error('pg down')),
        () => replay('32-clear-read-in-transaction-fails', clearIds(1)),
      );
    });

    it('33-clear-link-read-fails', async () => {
      await seed();
      await failAdapter(
        'findCachedDeeplinks',
        () => Promise.reject(new Error('pg down')),
        () => replay('33-clear-link-read-fails', clearIds(1)),
      );
    });

    step('34-clear-answer-code-stored-as-null', clearIds(14));
    step('35-clear-admin-with-only-an-id', clearIds(10), {
      username: undefined,
    });
    step('36-clear-admin-with-a-blank-name', clearIds(10), {
      username: '   ',
    });
  },
);
