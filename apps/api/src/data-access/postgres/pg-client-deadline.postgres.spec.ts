import { readFileSync } from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';

import pg from 'pg';

import {
  postgresTestBin,
  postgresTestSkipReason,
  startLocalServer,
  type LocalServer,
} from '../../test-support/local-postgres';
import type { TransactionToken } from '../transaction.port';
import {
  DirectPgTransactionAdapter,
  pgDirectExecutorOf,
  pgSql,
  wrapPgPool,
} from './pg-sql';
import { createPostgresPool } from './postgres-pool';
import { sqlStateOf } from './transaction-retry';

/**
 * #9046 review: a database connection that stops answering must not keep
 * its pool slot. The production pool (`createPostgresPool`, one slot, a
 * 300 ms statement timeout) reaches the throwaway PostgreSQL 19 through a
 * TCP proxy that can stall every connection open at that moment: it drops
 * what either side sends, so the server's own statement timeout never
 * arrives, and it still passes a close through. A run on a stalled
 * connection must give up at its statement timeout plus the default 5 s
 * grace, destroy the connection, and hand the slot to the caller waiting
 * for it.
 *
 * TLS matches the production-pool contract spec: the server's certificate
 * is trusted by wrapping `tls.connect` for this file. Errors are matched by
 * name, so this file also runs against code without the deadline.
 */
/**
 * Why this file cannot run: it stalls a throwaway server of its own, so it
 * needs the local binaries even while `POSTGRES_TEST_URL` names a server,
 * and a run on that server alone skips it.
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
  console.warn(`[postgres client deadline] skipped: ${skipReason}`);
}

const STATEMENT_TIMEOUT_MS = 300;
/** The default grace past the statement timeout, in pg-sql.ts. */
const GRACE_MS = 5_000;
/** Time to destroy the stalled connection and open the next one. */
const SLACK_MS = 3_000;

interface ProxyLink {
  readonly down: net.Socket;
  readonly up: net.Socket;
  stalled: boolean;
}

/** A TCP proxy to the server whose open connections can stop answering. */
class StallingProxy {
  private constructor(
    private readonly server: net.Server,
    private readonly links: Set<ProxyLink>,
    readonly port: number,
  ) {}

  static async start(targetPort: number): Promise<StallingProxy> {
    const links = new Set<ProxyLink>();
    const server = net.createServer((down) => {
      const up = net.connect(targetPort, '127.0.0.1');
      const link: ProxyLink = { down, up, stalled: false };
      links.add(link);
      down.on('data', (chunk: Buffer) => {
        if (!link.stalled) up.write(chunk);
      });
      up.on('data', (chunk: Buffer) => {
        if (!link.stalled) down.write(chunk);
      });
      const close = () => {
        links.delete(link);
        down.destroy();
        up.destroy();
      };
      for (const socket of [down, up]) {
        socket.on('error', close);
        socket.on('end', close);
        socket.on('close', close);
      }
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    return new StallingProxy(
      server,
      links,
      (server.address() as net.AddressInfo).port,
    );
  }

  /** Every connection open now stops answering, both ways; new ones work. */
  stallOpen(): number {
    for (const link of this.links) link.stalled = true;
    return this.links.size;
  }

  /** Connections open through the proxy now, stalled ones included. */
  get open(): number {
    return this.links.size;
  }

  /** Close stalled connections, so a run that never gave up ends too. */
  dropStalled(): void {
    for (const link of this.links) {
      if (!link.stalled) continue;
      link.down.destroy();
      link.up.destroy();
    }
  }

  async stop(): Promise<void> {
    for (const link of this.links) {
      link.down.destroy();
      link.up.destroy();
    }
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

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
    POSTGRES_STATEMENT_TIMEOUT_MS: String(STATEMENT_TIMEOUT_MS),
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

/**
 * `promise`, or a rejection once `ms` pass: a run that never answers fails
 * the test instead of hanging it.
 */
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

/** The error a run rejected with; a run that answers fails the test. */
function failureOf(run: Promise<unknown>): Promise<unknown> {
  return run.then(
    () => {
      throw new Error('the run answered');
    },
    (error: unknown) => error,
  );
}

/**
 * Runs every cleanup step, even after one fails, then throws what failed. A
 * pool that does not end, which is what a connection never given back looks
 * like, fails the run instead of passing quietly, and the server still stops.
 */
async function runTeardown(steps: ReadonlyArray<() => unknown>): Promise<void> {
  const failures: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) {
    throw new AggregateError(failures, 'The cleanup failed.');
  }
}

describeLive(
  'a pooled Postgres run on a connection that stops answering (#9046 review)',
  () => {
    jest.setTimeout(60_000);
    let server: LocalServer | undefined;
    let restoreTrust: (() => void) | undefined;
    let proxy: StallingProxy | undefined;
    let admin: pg.Pool | undefined;
    let pool: pg.Pool | undefined;
    let proxiedUrl = '';

    const liveProxy = (): StallingProxy => {
      if (proxy === undefined) throw new Error('no proxy');
      return proxy;
    };
    const livePool = (): pg.Pool => {
      if (pool === undefined) throw new Error('no pool');
      return pool;
    };

    /** The server ended the stalled connection's backend (and so rolled back its transaction). */
    async function expectBackendGone(pid: number | undefined): Promise<void> {
      expect(pid).toEqual(expect.any(Number));
      if (admin === undefined) throw new Error('no admin pool');
      const until = Date.now() + 5_000;
      for (;;) {
        const { rows } = await admin.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid = $1',
          [pid],
        );
        if (rows[0]?.n === 0) return;
        if (Date.now() > until) {
          throw new Error('the stalled connection is still open on the server');
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }

    beforeAll(async () => {
      server = await startLocalServer(postgresTestBin());
      const parsed = new URL(server.url);
      const certificatePath = parsed.searchParams.get('sslrootcert');
      if (certificatePath === null) {
        throw new Error('the throwaway server has no certificate');
      }
      restoreTrust = trustCertificate(readFileSync(certificatePath));
      proxy = await StallingProxy.start(Number(parsed.port));
      const login = {
        host: '127.0.0.1',
        user: decodeURIComponent(parsed.username),
        password: decodeURIComponent(parsed.password),
        database: decodeURIComponent(parsed.pathname.slice(1)),
      };
      proxiedUrl = postgresUrl({ ...login, port: proxy.port });
      admin = openProductionPool(
        postgresUrl({ ...login, port: Number(parsed.port) }),
        '2',
      );
    }, 60_000);

    beforeEach(() => {
      pool = openProductionPool(proxiedUrl, '1');
    });

    afterEach(async () => {
      const ending = pool;
      pool = undefined;
      await runTeardown([
        () => proxy?.dropStalled(),
        async () => {
          if (ending !== undefined) {
            await within(ending.end(), 10_000, 'pool end');
          }
        },
      ]);
    });

    afterAll(
      () =>
        runTeardown([
          () => admin?.end(),
          () => proxy?.stop(),
          () => restoreTrust?.(),
          () => server?.stop(),
        ]),
      30_000,
    );

    it('gives up on a stalled transaction at the statement timeout plus the grace, and hands its only slot to the caller waiting for it', async () => {
      const adapter = new DirectPgTransactionAdapter(livePool());
      const stalled: { pid?: number; links?: number; at?: number } = {};
      let markStalled: () => void = () => undefined;
      const inside = new Promise<void>((resolve) => {
        markStalled = resolve;
      });

      const run = adapter.run(async (tx) => {
        const row = await pgDirectExecutorOf(tx).queryOne<{ pid: number }>(
          pgSql`SELECT pg_backend_pid() AS pid`,
        );
        stalled.pid = row?.pid;
        stalled.links = liveProxy().stallOpen();
        stalled.at = Date.now();
        markStalled();
        return pgDirectExecutorOf(tx).query(pgSql`SELECT 1 AS one`);
      });
      await inside;
      // The pool's only slot is taken: this caller waits for it.
      const next = adapter.run(async (tx) =>
        pgDirectExecutorOf(tx).queryOne<{ one: number }>(
          pgSql`SELECT 1 AS one`,
        ),
      );

      const failure = await within(
        failureOf(run),
        STATEMENT_TIMEOUT_MS + GRACE_MS + SLACK_MS,
        'the stalled run',
      );
      const gaveUpAfterMs = Date.now() - (stalled.at ?? 0);
      expect(stalled.links).toBe(1);
      expect(failure).toMatchObject({ name: 'PgClientDeadlineError' });
      expect(gaveUpAfterMs).toBeGreaterThanOrEqual(GRACE_MS);
      await expect(
        within(next, SLACK_MS, 'the waiting caller'),
      ).resolves.toEqual({ one: 1 });
      expect(livePool().totalCount).toBe(1);
      expect(liveProxy().open).toBe(1);
      await expectBackendGone(stalled.pid);
    });

    it('does the same for a run with its own statement timeout', async () => {
      const executor = wrapPgPool(livePool());
      const timeout = String(STATEMENT_TIMEOUT_MS);
      const stalled: { pid?: number; links?: number; at?: number } = {};
      let markStalled: () => void = () => undefined;
      const inside = new Promise<void>((resolve) => {
        markStalled = resolve;
      });

      const run = executor.runWithStatementTimeout(timeout, async (tx) => {
        const row = await tx.queryOne<{ pid: number }>(
          pgSql`SELECT pg_backend_pid() AS pid`,
        );
        stalled.pid = row?.pid;
        stalled.links = liveProxy().stallOpen();
        stalled.at = Date.now();
        markStalled();
        return tx.query(pgSql`SELECT 1 AS one`);
      });
      await inside;
      const next = executor.runWithStatementTimeout(timeout, (tx) =>
        tx.queryOne<{ one: number }>(pgSql`SELECT 1 AS one`),
      );

      const failure = await within(
        failureOf(run),
        STATEMENT_TIMEOUT_MS + GRACE_MS + SLACK_MS,
        'the stalled run',
      );
      const gaveUpAfterMs = Date.now() - (stalled.at ?? 0);
      expect(stalled.links).toBe(1);
      expect(failure).toMatchObject({ name: 'PgClientDeadlineError' });
      expect(gaveUpAfterMs).toBeGreaterThanOrEqual(GRACE_MS);
      await expect(
        within(next, SLACK_MS, 'the waiting caller'),
      ).resolves.toEqual({ one: 1 });
      expect(livePool().totalCount).toBe(1);
      expect(liveProxy().open).toBe(1);
      await expectBackendGone(stalled.pid);
    });

    it('leaves a statement the server times out to the server: its error arrives, and the connection stays in the pool', async () => {
      const adapter = new DirectPgTransactionAdapter(livePool());
      const pidOf = async (tx: TransactionToken) =>
        (
          await pgDirectExecutorOf(tx).queryOne<{ pid: number }>(
            pgSql`SELECT pg_backend_pid() AS pid`,
          )
        )?.pid;
      let first: number | undefined;

      const failure = await within(
        failureOf(
          adapter.run(async (tx) => {
            first = await pidOf(tx);
            return pgDirectExecutorOf(tx).query(pgSql`SELECT pg_sleep(2)`);
          }),
        ),
        GRACE_MS,
        'the timed-out statement',
      );
      expect(sqlStateOf(failure)).toBe('57014');
      await expect(adapter.run(pidOf)).resolves.toBe(first);
      expect(first).toEqual(expect.any(Number));
      expect(livePool().totalCount).toBe(1);
      expect(liveProxy().open).toBe(1);
    });
  },
);
