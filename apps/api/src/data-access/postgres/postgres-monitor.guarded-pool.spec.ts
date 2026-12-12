import net from 'node:net';

import { createPostgresPool } from './postgres-pool';
import {
  PostgresAlertMonitor,
  attachPostgresPoolMonitor,
  type PostgresAlertEvent,
} from './postgres-monitor';

/**
 * The monitor against the pool this API really builds: pg-pool, the guarded
 * client class and the redacting `connect`. No server is involved. The socket
 * is made to refuse, which is what the pool sees while the database is down.
 */
const SECRET_USER = 'neon_secret_user_91a7';
const SECRET_PASS = 'Sup3rS3cretPgP4ss_4f8b';
const SECRET_HOST = 'ep-secret-pooler-7c2d.us-east-2.aws.neon.tech';
const DATABASE = 'zz_db_name_rt44';
const GOOD_URL = `postgres://${SECRET_USER}:${SECRET_PASS}@${SECRET_HOST}:5432/${DATABASE}?sslmode=verify-full`;
const SECRETS = [SECRET_USER, SECRET_PASS, SECRET_HOST, DATABASE, GOOD_URL];

function refuseEverySocket(): void {
  jest.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (
    this: net.Socket,
  ) {
    process.nextTick(() => {
      this.emit(
        'error',
        Object.assign(new Error(`connect ECONNREFUSED ${SECRET_HOST}:5432`), {
          code: 'ECONNREFUSED',
        }),
      );
    });
    return this;
  });
}

describe('PostgresAlertMonitor on the guarded pool (#6431)', () => {
  function realPool() {
    const created = createPostgresPool({
      DATA_STORE: 'postgres',
      POSTGRES_URL: GOOD_URL,
    });
    if (created === null) throw new Error('expected a pool');
    return created;
  }

  beforeEach(refuseEverySocket);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('counts refused connects on the real pool, keeps the error redacted and restores connect on detach', async () => {
    const pool = realPool();
    const connectBefore = pool.connect;
    const events: PostgresAlertEvent[] = [];
    const monitor = new PostgresAlertMonitor({
      onAlert: (e) => events.push(e),
    });
    const detach = attachPostgresPoolMonitor(pool, monitor);
    try {
      expect(pool.connect).not.toBe(connectBefore);

      for (let attempt = 0; attempt < 3; attempt += 1) {
        const failure = await pool.connect().then(
          () => null,
          (error: unknown) => error as Error & { code?: string },
        );
        expect(failure).not.toBeNull();
        expect(failure?.code).toBe('ECONNREFUSED');
        for (const secret of SECRETS) {
          expect(failure?.message).not.toContain(secret);
        }
      }

      expect(events.map((e) => [e.code, e.state])).toEqual([
        ['pg.connection_errors', 'firing'],
      ]);
      for (const secret of SECRETS) {
        expect(events[0].message).not.toContain(secret);
      }
      expect(events[0].message).not.toContain('postgres://');
    } finally {
      detach();
      expect(pool.connect).toBe(connectBefore);
      await pool.end();
    }
  });

  it('does not count connects refused because the pool is shutting down', async () => {
    const pool = realPool();
    const events: PostgresAlertEvent[] = [];
    const monitor = new PostgresAlertMonitor({
      onAlert: (e) => events.push(e),
    });
    const detach = attachPostgresPoolMonitor(pool, monitor);
    try {
      await pool.end();
      expect(pool.ending).toBe(true);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        // The pool's own text ("Cannot use a pool after calling end") never
        // gets out: the guarded pool redacts it, which is also what the monitor sees.
        await expect(pool.connect()).rejects.toThrow(
          /^connecting to the database failed/,
        );
      }
      expect(events).toEqual([]);
    } finally {
      detach();
    }
  });
});
