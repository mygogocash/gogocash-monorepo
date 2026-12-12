import { readFileSync } from 'node:fs';
import tls from 'node:tls';

import type pg from 'pg';

import type {
  OpsAlertInput,
  OpsAlertResult,
  OpsAlertService,
} from 'src/ops-alert/ops-alert.service';
import { PostgresAlertDeliveryService } from 'src/ops-alert/postgres-alert-delivery.service';

import {
  postgresTestBin,
  postgresTestSkipReason,
  startLocalServer,
  type LocalServer,
} from '../../test-support/local-postgres';
import {
  PostgresAlertMonitor,
  attachPostgresPoolMonitor,
  type PostgresAlertEvent,
} from './postgres-monitor';
import { createPostgresPool } from './postgres-pool';

/**
 * #6431: the Postgres monitor on the pool this API builds for production
 * (`createPostgresPool`: pg-pool, the guarded client class, TLS with a checked
 * certificate), against a throwaway PostgreSQL 19. The other specs use fake
 * clients, or a socket that refuses. Only a server shows that:
 *
 * - a statement on a checked-out client, which is how every transaction runs,
 *   and a `pool.query` statement are both timed;
 * - a backend the server ends while a statement is running (the shape of a
 *   compute restart) reaches the monitor with its SQLSTATE `57P01` still on it,
 *   after the pool's error redaction, and raises both the restart alert and the
 *   connection alert;
 * - both alerts clear once the pool has opened new connections;
 * - on a pool of one connection (`POSTGRES_POOL_SIZE=1` is allowed), where the
 *   statements of an alert's own delivery raise and clear the alert they are
 *   delivering, each occurrence is still delivered once and the traffic stops.
 *
 * TLS matches the production-pool contract spec: the server's certificate is
 * trusted by wrapping `tls.connect` for this file.
 */

/**
 * Why this file cannot run: it ends backends on a throwaway server of its own,
 * so it needs the local binaries even while `POSTGRES_TEST_URL` names a server.
 */
function localServerSkipReason(): string | null {
  const reason = postgresTestSkipReason();
  if (reason !== null) return reason;
  try {
    postgresTestBin();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const skipReason = localServerSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[postgres monitor live] skipped: ${skipReason}`);
}

/** Long enough that no statement here is cut by the server. */
const STATEMENT_TIMEOUT_MS = '20000';
/**
 * A statement this slow or slower raises the slow statement alert. Both
 * thresholds are set: the critical one only applies to a statement that is
 * already slow (`slowStatementMs`).
 */
const SLOW_STATEMENT_MS = 300;
const LOCKED_TABLE = 'monitor_live_lock_6431';

function postgresUrl(fields: {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}): string {
  const url = new URL('postgres://localhost/db');
  url.hostname = fields.host;
  url.port = String(fields.port);
  url.username = fields.user;
  url.password = fields.password;
  url.pathname = `/${fields.database}`;
  url.searchParams.set('sslmode', 'verify-full');
  return url.href;
}

/** The pool `createPostgresPool` builds for production, from env only. */
function openProductionPool(url: string, poolSize: string): pg.Pool {
  const pool = createPostgresPool({
    DATA_STORE: 'postgres',
    POSTGRES_URL: url,
    POSTGRES_POOL_SIZE: poolSize,
    POSTGRES_STATEMENT_TIMEOUT_MS: STATEMENT_TIMEOUT_MS,
    NODE_ENV: 'test',
  });
  if (pool === null) throw new Error('DATA_STORE=postgres built no pool');
  return pool;
}

function trustCertificate(ca: Buffer): () => void {
  const tlsModule = tls as unknown as {
    connect: (...args: unknown[]) => unknown;
  };
  const original = tlsModule.connect;
  tlsModule.connect = (options: unknown, ...rest: unknown[]) => {
    if (
      typeof options === 'object' &&
      options !== null &&
      !Array.isArray(options)
    ) {
      (options as { ca?: Buffer }).ca = ca;
    }
    return original(options, ...rest);
  };
  return () => {
    tlsModule.connect = original;
  };
}

/** `promise`, or a rejection once `ms` pass: a hang fails the test. */
async function within<T>(
  promise: Promise<T>,
  ms: number,
  what: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${what}: no answer within ${ms} ms`)),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The error a statement rejected with; a statement that answers fails. */
function failureOf(run: Promise<unknown>): Promise<unknown> {
  return run.then(
    () => {
      throw new Error('the statement answered');
    },
    (error: unknown) => error,
  );
}

/** Waits until `count` backends are blocked on a lock in this database. */
async function waitForLockWaiters(
  admin: pg.Pool,
  count: number,
): Promise<void> {
  const until = Date.now() + 10_000;
  for (;;) {
    const { rows } = await admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database()
          AND wait_event_type = 'Lock'
          AND pid <> pg_backend_pid()`,
    );
    const waiting = rows[0]?.n ?? 0;
    if (waiting >= count) return;
    if (Date.now() > until) {
      throw new Error(`${waiting} of ${count} statements are waiting`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * Resolves once `read` has returned the same number for `quietMs`, and rejects
 * if it is still changing after `ms`: a loop that never ends fails the test.
 */
async function untilQuiet(
  read: () => number,
  quietMs: number,
  ms: number,
): Promise<void> {
  const giveUpAt = Date.now() + ms;
  let last = read();
  let since = Date.now();
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    const now = read();
    if (now !== last) {
      last = now;
      since = Date.now();
    } else if (Date.now() - since >= quietMs) {
      return;
    }
    if (Date.now() > giveUpAt) {
      throw new Error(`still changing after ${ms} ms (now ${now})`);
    }
  }
}

const shape = (events: readonly PostgresAlertEvent[]) =>
  events.map((event) => [event.code, event.state]);

describeLive(
  'PostgresAlertMonitor on the production pool and a real PostgreSQL (#6431)',
  () => {
    jest.setTimeout(60_000);
    let server: LocalServer | undefined;
    let restoreTrust: (() => void) | undefined;
    let admin: pg.Pool | undefined;
    let appUrl = '';
    let password = '';
    let pool: pg.Pool | undefined;
    let detach: (() => void) | undefined;
    let events: PostgresAlertEvent[] = [];

    const livePool = (): pg.Pool => {
      if (pool === undefined) throw new Error('no pool');
      return pool;
    };
    const liveAdmin = (): pg.Pool => {
      if (admin === undefined) throw new Error('no admin pool');
      return admin;
    };

    beforeAll(async () => {
      server = await startLocalServer(postgresTestBin());
      const parsed = new URL(server.url);
      const certificatePath = parsed.searchParams.get('sslrootcert');
      if (certificatePath === null) {
        throw new Error('the throwaway server has no certificate');
      }
      restoreTrust = trustCertificate(readFileSync(certificatePath));
      password = decodeURIComponent(parsed.password);
      const url = postgresUrl({
        host: '127.0.0.1',
        port: Number(parsed.port),
        user: decodeURIComponent(parsed.username),
        password,
        database: decodeURIComponent(parsed.pathname.slice(1)),
      });
      appUrl = url;
      // The admin pool has no monitor: it holds the lock and ends backends.
      admin = openProductionPool(url, '3');
      await admin.query(`CREATE TABLE ${LOCKED_TABLE} (id integer)`);
    }, 60_000);

    beforeEach(() => {
      events = [];
      pool = openProductionPool(appUrl, '5');
      detach = attachPostgresPoolMonitor(
        pool,
        new PostgresAlertMonitor({
          slowStatementMs: SLOW_STATEMENT_MS,
          slowStatementCriticalMs: SLOW_STATEMENT_MS,
          onAlert: (event) => events.push(event),
        }),
      );
    });

    afterEach(async () => {
      const ending = pool;
      const stop = detach;
      pool = undefined;
      detach = undefined;
      stop?.();
      if (ending !== undefined) {
        await within(ending.end(), 10_000, 'pool end');
      }
    });

    afterAll(async () => {
      try {
        await admin?.end();
      } finally {
        restoreTrust?.();
        await server?.stop();
      }
    }, 30_000);

    it('times a statement sent with pool.query', async () => {
      await livePool().query('SELECT pg_sleep(0.6)');

      expect(shape(events)).toEqual([['pg.slow_statement', 'firing']]);
    });

    it('times a statement inside a transaction on a checked-out client', async () => {
      const client = await livePool().connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_sleep(0.6)');
        await client.query('COMMIT');
      } finally {
        client.release();
      }

      expect(shape(events)).toEqual([['pg.slow_statement', 'firing']]);
    });

    it('raises the pool alert when every connection is busy and a caller waits, and clears it when they finish', async () => {
      // The pool holds five connections: five statements run, the sixth waits.
      await Promise.all(
        [1, 2, 3, 4, 5, 6].map(() => livePool().query('SELECT pg_sleep(0.4)')),
      );

      expect(
        shape(events).filter(([code]) => code === 'pg.pool_exhausted'),
      ).toEqual([
        ['pg.pool_exhausted', 'firing'],
        ['pg.pool_exhausted', 'resolved'],
      ]);
    });

    it('raises the restart and connection alerts when the server ends busy backends, with the code intact, and clears them when the pool reconnects', async () => {
      const holder = await liveAdmin().connect();
      let failures: unknown[];
      try {
        await holder.query('BEGIN');
        await holder.query(
          `LOCK TABLE ${LOCKED_TABLE} IN ACCESS EXCLUSIVE MODE`,
        );
        // Three statements, three connections, all waiting on the lock.
        const blocked = [1, 2, 3].map(() =>
          failureOf(livePool().query(`SELECT count(*) FROM ${LOCKED_TABLE}`)),
        );
        await waitForLockWaiters(liveAdmin(), 3);
        await liveAdmin().query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
            WHERE datname = current_database()
              AND wait_event_type = 'Lock'
              AND pid <> pg_backend_pid()`,
        );
        failures = await within(
          Promise.all(blocked),
          10_000,
          'the blocked statements',
        );
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
      }

      // The pool redacts driver errors; the SQLSTATE the monitor reads stays.
      expect(failures.map((f) => (f as { code?: unknown }).code)).toEqual([
        '57P01',
        '57P01',
        '57P01',
      ]);
      for (const failure of failures) {
        expect((failure as Error).message).not.toContain(password);
      }
      expect(shape(events)).toContainEqual(['pg.compute_restart', 'firing']);
      expect(shape(events)).toContainEqual(['pg.connection_errors', 'firing']);

      // Three new connections: more than the two the restart alert needs.
      await Promise.all([1, 2, 3].map(() => livePool().query('SELECT 1')));
      expect(shape(events)).toContainEqual(['pg.compute_restart', 'resolved']);
      expect(shape(events)).toContainEqual([
        'pg.connection_errors',
        'resolved',
      ]);
    });

    it('delivers each occurrence once when the alert delivery runs on a pool of one connection', async () => {
      // The ledger's statements run on the pool the monitor watches. On a pool
      // of one connection every statement fills the pool, so the claim and the
      // sent mark of an alert raise and clear the alert they are delivering, and
      // each change is a new event with a new delivery of its own.
      const single = openProductionPool(appUrl, '1');
      const seen: PostgresAlertEvent[] = [];
      const monitor = new PostgresAlertMonitor({
        // One reading of the clock keeps every event in one ten minute window.
        now: () => new Date('2026-12-12T10:01:00.000Z'),
        onAlert: (event) => seen.push(event),
      });
      const delivered: string[] = [];
      const opsAlerts = {
        dispatch: async (input: OpsAlertInput): Promise<OpsAlertResult> => {
          await single.query('SELECT 1'); // the ledger claim
          delivered.push(`${input.event} ${input.occurrenceId}`);
          await single.query('SELECT 1'); // the sent mark
          return { status: 'sent' };
        },
      } as unknown as OpsAlertService;
      const delivery = new PostgresAlertDeliveryService(opsAlerts, monitor);
      const stopWatching = attachPostgresPoolMonitor(single, monitor);
      delivery.onModuleInit();
      try {
        await single.query('SELECT 1');
        await untilQuiet(() => seen.length + delivered.length, 600, 8_000);

        // The firing and the resolved occurrence of the window, once each:
        // the alert that fired is told about, and so is the one it ended on.
        expect(delivered).toEqual([
          'pg.pool_exhausted firing:2026-12-12T10:00Z',
          'pg.pool_exhausted resolved:2026-12-12T10:00Z',
        ]);
        // The deliveries' own statements moved the alert more often than they
        // delivered it: the feedback this test is about really happened.
        expect(seen.length).toBeGreaterThan(delivered.length + 2);
        expect(seen.every((event) => event.code === 'pg.pool_exhausted')).toBe(
          true,
        );
      } finally {
        delivery.onModuleDestroy();
        stopWatching();
        await within(single.end(), 10_000, 'pool of one end');
      }
    });
  },
);
