import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  POSTGRES_ALERT_CATALOG,
  PostgresAlertMonitor,
  attachPostgresPoolMonitor,
  sanitizeAlertMessage,
  type PostgresAlertCode,
  type PostgresAlertEvent,
} from './postgres-monitor';

const ALL_ALERT_CODES: readonly PostgresAlertCode[] = [
  'pg.connection_errors',
  'pg.pool_exhausted',
  'pg.slow_statement',
  'pg.serialization_retries',
  'pg.compute_restart',
  'pg.storage_or_cost_budget',
  'pg.scheduler_lock_owner',
];

function extractMarkdownAnchors(markdown: string): Map<string, string> {
  const sections = new Map<string, string>();
  const lines = markdown.split(/\r?\n/);
  let currentAnchor: string | null = null;
  let buffer: string[] = [];

  for (const line of lines) {
    const match = /^#{1,6}\s+(.+?)\s*$/.exec(line);
    if (match) {
      if (currentAnchor !== null) {
        sections.set(currentAnchor, buffer.join('\n'));
      }
      currentAnchor = match[1]
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, '')
        .trim()
        .replace(/\s+/g, '-');
      buffer = [line];
    } else if (currentAnchor !== null) {
      buffer.push(line);
    }
  }
  if (currentAnchor !== null) {
    sections.set(currentAnchor, buffer.join('\n'));
  }
  return sections;
}

const SENSITIVE_PATTERNS: readonly RegExp[] = [
  /postgres(?:ql)?:\/\//i,
  /mongodb(?:\+srv)?:\/\//i,
  /https?:\/\//i,
  /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i,
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
  /\b[0-9a-f]{24}\b/i,
  /\?[^\s]*=[^\s]*/,
  /\b(?:SELECT|INSERT|UPDATE|DELETE|WHERE|VALUES|RETURNING)\b/i,
  /neon\.tech|railway\.app|db\.internal/i,
  /\b\d{1,3}(?:\.\d{1,3}){3}\b/,
  /\+66[\s-]*\d+/,
  /alice|secret-pass|supersecret/i,
];

function assertAlertTextIsClean(events: readonly PostgresAlertEvent[]): void {
  expect(events.length).toBeGreaterThan(0);
  for (const event of events) {
    for (const pattern of SENSITIVE_PATTERNS) {
      expect(event.message).not.toMatch(pattern);
    }
  }
}

class MockPgPool extends EventEmitter {
  totalCount = 1;
  idleCount = 1;
  waitingCount = 0;
  options = { max: 10 };
  queryImpl: (...args: unknown[]) => Promise<unknown> = async () => ({
    rows: [],
  });

  query(...args: unknown[]): Promise<unknown> {
    return this.queryImpl(...args);
  }
}

describe('PostgresAlertMonitor (#6431)', () => {
  it('catalog covers all 7 #6431 alerts with named owners and valid anchors in docs/runbooks/postgres-alerts.md', () => {
    expect(Object.keys(POSTGRES_ALERT_CATALOG).sort()).toEqual(
      [...ALL_ALERT_CODES].sort(),
    );

    const runbookPath = resolve(
      __dirname,
      '../../../../../docs/runbooks/postgres-alerts.md',
    );
    const runbook = readFileSync(runbookPath, 'utf8');
    const sections = extractMarkdownAnchors(runbook);

    for (const code of ALL_ALERT_CODES) {
      const def = POSTGRES_ALERT_CATALOG[code];
      expect(def.owner.trim().length).toBeGreaterThan(0);
      expect(['warning', 'critical']).toContain(def.severity);
      expect(
        def.runbookSection.startsWith('docs/runbooks/postgres-alerts.md#'),
      ).toBe(true);
      const anchor = def.runbookSection.split('#')[1];
      const sectionBody = sections.get(anchor);
      expect(sectionBody).toBeDefined();
      expect(sectionBody).toContain(code);
      expect(sectionBody).toContain(def.owner);
    }
  });

  it('1) pg.connection_errors: fires on repeated errors and resolves on connection recovery', () => {
    const events: PostgresAlertEvent[] = [];
    const monitor = new PostgresAlertMonitor({
      connectionErrorThreshold: 2,
      onAlert: (e) => events.push(e),
    });

    expect(
      monitor.recordConnectionError(
        new Error(
          'connect postgres://admin:secret-pass@ep-x.neon.tech:5432/app?sslmode=verify-full',
        ),
      ),
    ).toBeNull();
    expect(monitor.getState('pg.connection_errors')).toBe('ok');

    const fired = monitor.recordConnectionError(
      Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
    );
    expect(fired).toMatchObject({
      code: 'pg.connection_errors',
      state: 'firing',
      owner: 'backend-platform',
    });
    expect(monitor.getState('pg.connection_errors')).toBe('firing');

    // Duplicate error while already firing does not emit duplicate firing events.
    expect(
      monitor.recordConnectionError(new Error('still failing')),
    ).toBeNull();

    const recovered = monitor.recordConnectionSuccess();
    expect(recovered).toHaveLength(1);
    expect(recovered[0]).toMatchObject({
      code: 'pg.connection_errors',
      state: 'resolved',
    });
    expect(monitor.getState('pg.connection_errors')).toBe('ok');
    assertAlertTextIsClean(events);
  });

  it('2) pg.pool_exhausted: fires when waiting or utilization saturates and resolves when drained', () => {
    const events: PostgresAlertEvent[] = [];
    const monitor = new PostgresAlertMonitor({
      poolWaitingThreshold: 1,
      poolUtilizationThreshold: 0.9,
      poolUtilizationRecoveryThreshold: 0.75,
      onAlert: (e) => events.push(e),
    });

    const fired = monitor.recordPoolStats({
      totalCount: 10,
      idleCount: 0,
      waitingCount: 2,
      max: 10,
    });
    expect(fired).toMatchObject({
      code: 'pg.pool_exhausted',
      state: 'firing',
      severity: 'critical',
    });
    expect(monitor.getState('pg.pool_exhausted')).toBe('firing');

    // Waiting dropped to 0 but utilization still 80% (> 75% recovery threshold) -> stays firing.
    expect(
      monitor.recordPoolStats({
        totalCount: 10,
        idleCount: 2,
        waitingCount: 0,
        max: 10,
      }),
    ).toBeNull();
    expect(monitor.getState('pg.pool_exhausted')).toBe('firing');

    const resolved = monitor.recordPoolStats({
      totalCount: 10,
      idleCount: 4,
      waitingCount: 0,
      max: 10,
    });
    expect(resolved).toMatchObject({
      code: 'pg.pool_exhausted',
      state: 'resolved',
    });
    expect(monitor.getState('pg.pool_exhausted')).toBe('ok');
    assertAlertTextIsClean(events);
  });

  it('3) pg.slow_statement: fires when statements exceed threshold and resolves on healthy statements', () => {
    const events: PostgresAlertEvent[] = [];
    const monitor = new PostgresAlertMonitor({
      slowStatementMs: 500,
      slowStatementCountThreshold: 2,
      slowStatementRecoveryCount: 2,
      onAlert: (e) => events.push(e),
    });

    expect(monitor.recordStatement(700)).toEqual([]);
    const second = monitor.recordStatement(800);
    expect(second).toContainEqual(
      expect.objectContaining({
        code: 'pg.slow_statement',
        state: 'firing',
      }),
    );
    expect(monitor.getState('pg.slow_statement')).toBe('firing');

    expect(monitor.recordStatement(20)).toEqual([]);
    const resolved = monitor.recordStatement(15);
    expect(resolved).toContainEqual(
      expect.objectContaining({
        code: 'pg.slow_statement',
        state: 'resolved',
      }),
    );
    expect(monitor.getState('pg.slow_statement')).toBe('ok');
    assertAlertTextIsClean(events);
  });

  it('4) pg.serialization_retries: fires on 40001/40P01 retries or exhaustion and resolves on clean commits', () => {
    const events: PostgresAlertEvent[] = [];
    const monitor = new PostgresAlertMonitor({
      serializationRetryThreshold: 2,
      serializationRecoveryCount: 2,
      onAlert: (e) => events.push(e),
    });

    expect(monitor.recordSerializationRetry({ sqlState: '40001' })).toBeNull();
    const fired = monitor.recordSerializationRetry({
      error: Object.assign(
        new Error('deadlock on user 507f1f77bcf86cd799439011'),
        {
          code: '40P01',
        },
      ),
    });
    expect(fired).toMatchObject({
      code: 'pg.serialization_retries',
      state: 'firing',
    });
    expect(monitor.getState('pg.serialization_retries')).toBe('firing');

    expect(monitor.recordTransactionCommit()).toBeNull();
    const resolved = monitor.recordTransactionCommit();
    expect(resolved).toMatchObject({
      code: 'pg.serialization_retries',
      state: 'resolved',
    });
    expect(monitor.getState('pg.serialization_retries')).toBe('ok');
    assertAlertTextIsClean(events);
  });

  it('5) pg.compute_restart: fires on restart signal and resolves after healthy connections', () => {
    const events: PostgresAlertEvent[] = [];
    const monitor = new PostgresAlertMonitor({
      computeRestartRecoveryCount: 2,
      onAlert: (e) => events.push(e),
    });

    const fired = monitor.recordComputeRestart({ reason: '57P01' });
    expect(fired).toMatchObject({
      code: 'pg.compute_restart',
      state: 'firing',
      owner: 'infra-oncall',
    });
    expect(monitor.getState('pg.compute_restart')).toBe('firing');

    expect(monitor.recordConnectionSuccess()).toEqual([]);
    const resolved = monitor.recordConnectionSuccess();
    expect(resolved).toContainEqual(
      expect.objectContaining({
        code: 'pg.compute_restart',
        state: 'resolved',
      }),
    );
    expect(monitor.getState('pg.compute_restart')).toBe('ok');
    assertAlertTextIsClean(events);
  });

  it('6) pg.storage_or_cost_budget: fires on Neon cost budget or storage threshold and resolves below hysteresis', () => {
    const events: PostgresAlertEvent[] = [];
    const monitor = new PostgresAlertMonitor({
      storageBudgetPercentThreshold: 80,
      costBudgetPercentThreshold: 80,
      budgetRecoveryPercentThreshold: 75,
      onAlert: (e) => events.push(e),
    });

    const firedCost = monitor.recordBudgetStatus({
      storagePercent: 40,
      costUsd: 85,
      costBudgetUsd: 100,
    });
    expect(firedCost).toMatchObject({
      code: 'pg.storage_or_cost_budget',
      state: 'firing',
      owner: 'infra-billing',
    });
    expect(monitor.getState('pg.storage_or_cost_budget')).toBe('firing');

    // Hysteresis: 78% stays firing (> 75%).
    expect(
      monitor.recordBudgetStatus({
        storagePercent: 40,
        costUsd: 78,
        costBudgetUsd: 100,
      }),
    ).toBeNull();

    const resolved = monitor.recordBudgetStatus({
      storagePercent: 40,
      costUsd: 70,
      costBudgetUsd: 100,
    });
    expect(resolved).toMatchObject({
      code: 'pg.storage_or_cost_budget',
      state: 'resolved',
    });
    expect(monitor.getState('pg.storage_or_cost_budget')).toBe('ok');

    // Storage breach also raises the budget alert.
    const firedStorage = monitor.recordBudgetStatus({
      storageUsedBytes: 900,
      storageQuotaBytes: 1000,
      costBudgetPercent: 30,
    });
    expect(firedStorage).toMatchObject({
      code: 'pg.storage_or_cost_budget',
      state: 'firing',
    });

    // Dropping storage to 70% while cost is 30% resolves cleanly.
    expect(
      monitor.recordBudgetStatus({
        storageUsedBytes: 700,
        storageQuotaBytes: 1000,
        costBudgetPercent: 30,
      }),
    ).toMatchObject({
      code: 'pg.storage_or_cost_budget',
      state: 'resolved',
    });
    assertAlertTextIsClean(events);
  });

  it('7) pg.scheduler_lock_owner: fires on missing/expired/wrong owner and resolves when expected owner holds valid lease', () => {
    const events: PostgresAlertEvent[] = [];
    // One look is enough for this test. The wait for a second look has its own
    // tests in the part B block at the end of the file.
    const monitor = new PostgresAlertMonitor({
      schedulerLockAnomalyThreshold: 1,
      onAlert: (e) => events.push(e),
    });

    const fired = monitor.recordSchedulerLockStatus({
      expectedOwner: 'worker-550e8400-e29b-41d4-a716-446655440000',
      actualOwner: 'rogue-507f1f77bcf86cd799439011',
      expired: false,
    });
    expect(fired).toMatchObject({
      code: 'pg.scheduler_lock_owner',
      state: 'firing',
      owner: 'ops-oncall',
    });
    expect(monitor.getState('pg.scheduler_lock_owner')).toBe('firing');

    const resolved = monitor.recordSchedulerLockStatus({
      expectedOwner: 'worker-550e8400-e29b-41d4-a716-446655440000',
      actualOwner: 'worker-550e8400-e29b-41d4-a716-446655440000',
      expired: false,
    });
    expect(resolved).toMatchObject({
      code: 'pg.scheduler_lock_owner',
      state: 'resolved',
    });
    expect(monitor.getState('pg.scheduler_lock_owner')).toBe('ok');

    // Missing or expired lock lease also fires without leaking owner tokens.
    expect(
      monitor.recordSchedulerLockStatus({
        expectedOwner: 'worker-550e8400-e29b-41d4-a716-446655440000',
        actualOwner: null,
        expired: false,
      }),
    ).toMatchObject({ code: 'pg.scheduler_lock_owner', state: 'firing' });

    expect(
      monitor.recordSchedulerLockStatus({
        expectedOwner: 'worker-550e8400-e29b-41d4-a716-446655440000',
        actualOwner: 'worker-550e8400-e29b-41d4-a716-446655440000',
        expired: false,
      }),
    ).toMatchObject({ code: 'pg.scheduler_lock_owner', state: 'resolved' });

    expect(
      monitor.recordSchedulerLockStatus({
        expectedOwner: 'worker-550e8400-e29b-41d4-a716-446655440000',
        actualOwner: 'worker-550e8400-e29b-41d4-a716-446655440000',
        expired: true,
      }),
    ).toMatchObject({ code: 'pg.scheduler_lock_owner', state: 'firing' });
    assertAlertTextIsClean(events);
  });

  it('4b) pg.serialization_retries fires immediately when retry batch is exhausted', () => {
    const monitor = new PostgresAlertMonitor({
      serializationRetryThreshold: 5,
    });
    const fired = monitor.recordSerializationRetry({
      sqlState: '40001',
      exhausted: true,
    });
    expect(fired).toMatchObject({
      code: 'pg.serialization_retries',
      state: 'firing',
    });
    expect(monitor.getMetrics().serializationRetryCount).toBe(1);
    assertAlertTextIsClean(monitor.getEvents());
  });

  it('sanitizeAlertMessage strips URIs, query params, SQL literals, hostnames, emails, phones, UUIDs, and ObjectIds', () => {
    const dirty = [
      'postgres://gogocash:secret-pass@ep-abc.ap-southeast-1.aws.neon.tech:5432/neondb?sslmode=verify-full&token=abc',
      "SELECT * FROM users WHERE email = 'alice@example.com' AND phone = '+66812345678'",
      'id=507f1f77bcf86cd799439011 uuid=550e8400-e29b-41d4-a716-446655440000 ip=10.20.30.40:5432',
    ].join(' | ');

    const cleaned = sanitizeAlertMessage(dirty);
    expect(cleaned.length).toBeGreaterThan(0);
    for (const pattern of SENSITIVE_PATTERNS) {
      expect(cleaned).not.toMatch(pattern);
    }
  });

  it('attachPostgresPoolMonitor observes pool errors, slow queries, and detaches cleanly', async () => {
    let nowMs = 1_000;
    const monitor = new PostgresAlertMonitor({
      connectionErrorThreshold: 1,
      slowStatementMs: 100,
      slowStatementCountThreshold: 1,
      poolWaitingThreshold: 1,
      now: () => new Date(nowMs),
    });
    const pool = new MockPgPool();
    const detach = attachPostgresPoolMonitor(pool, monitor);

    pool.emit('error', Object.assign(new Error('down'), { code: '57P01' }));
    expect(monitor.getState('pg.connection_errors')).toBe('firing');
    expect(monitor.getState('pg.compute_restart')).toBe('firing');

    pool.waitingCount = 2;
    pool.totalCount = 10;
    pool.idleCount = 0;
    pool.emit('acquire');
    expect(monitor.getState('pg.pool_exhausted')).toBe('firing');

    pool.queryImpl = async () => {
      nowMs += 250;
      return { rows: [] };
    };
    await pool.query("SELECT * FROM users WHERE email = 'alice@example.com'", [
      'alice@example.com',
    ]);
    expect(monitor.getState('pg.slow_statement')).toBe('firing');

    // Throwing 40001 from pool.query triggers serialization_retries and preserves rejection.
    const serPool = new MockPgPool();
    const serializationMonitor = new PostgresAlertMonitor({
      serializationRetryThreshold: 1,
    });
    const detachSer = attachPostgresPoolMonitor(serPool, serializationMonitor);
    serPool.queryImpl = async () => {
      throw Object.assign(new Error('could not serialize access'), {
        code: '40001',
      });
    };
    await expect(
      serPool.query('UPDATE accounts SET balance = 1'),
    ).rejects.toThrow('could not serialize access');
    expect(serializationMonitor.getState('pg.serialization_retries')).toBe(
      'firing',
    );
    detachSer();

    assertAlertTextIsClean(monitor.getEvents());

    const countBeforeDetach = monitor.getEvents().length;
    detach();
    expect(pool.listenerCount('error')).toBe(0);
    pool.queryImpl = async () => {
      nowMs += 500;
      return { rows: [] };
    };
    await pool.query('SELECT 1');
    expect(monitor.getEvents()).toHaveLength(countBeforeDetach);
  });
});

/**
 * pg-pool hands out a client from `connect()`, and `pool.query` itself runs
 * `connect()` and then `client.query()`. Every transaction in this API runs on
 * a client from `pool.connect()`, so a monitor that only patches `pool.query`
 * never sees one (#6431 design check).
 */
class FakeClient extends EventEmitter {
  queryImpl: (...args: unknown[]) => Promise<unknown> = async () => ({
    rows: [],
  });

  query(...args: unknown[]): unknown {
    const last = args[args.length - 1];
    if (typeof last === 'function') {
      const callback = last as (error: unknown, result?: unknown) => void;
      this.queryImpl(...args.slice(0, -1)).then(
        (result) => callback(null, result),
        (error: unknown) => callback(error),
      );
      return undefined;
    }
    return this.queryImpl(...args);
  }
}

class FakeRealPool extends MockPgPool {
  ending = false;
  readonly client = new FakeClient();
  connectError: unknown = null;

  connect(
    callback?: (error: unknown, client?: FakeClient) => void,
  ): Promise<FakeClient> | undefined {
    if (typeof callback === 'function') {
      if (this.connectError) callback(this.connectError);
      else callback(null, this.client);
      return undefined;
    }
    return this.connectError
      ? Promise.reject(this.connectError)
      : Promise.resolve(this.client);
  }

  override query(...args: unknown[]): Promise<unknown> {
    return (this.connect() as Promise<FakeClient>).then((client) =>
      client.query(...args),
    ) as Promise<unknown>;
  }
}

describe('PostgresAlertMonitor on a real pool: the client path (#6431)', () => {
  function setup(
    options: ConstructorParameters<typeof PostgresAlertMonitor>[0] = {},
  ) {
    let nowMs = 1_000;
    const monitor = new PostgresAlertMonitor({
      now: () => new Date(nowMs),
      ...options,
    });
    const pool = new FakeRealPool();
    const detach = attachPostgresPoolMonitor(pool, monitor);
    return {
      monitor,
      pool,
      detach,
      advance: (ms: number) => {
        nowMs += ms;
      },
    };
  }

  const serializationFailure = () =>
    Object.assign(new Error('could not serialize access'), { code: '40001' });

  it('times a statement on a checked-out client, the path every transaction takes', async () => {
    const { monitor, pool, advance } = setup({
      slowStatementMs: 100,
      slowStatementCountThreshold: 1,
    });
    pool.emit('connect', pool.client);
    pool.client.queryImpl = async () => {
      advance(250);
      return { rows: [] };
    };

    await pool.client.query('BEGIN');

    expect(monitor.getState('pg.slow_statement')).toBe('firing');
  });

  it('times a callback-form statement and hands the result to its own callback', async () => {
    const { monitor, pool, advance } = setup({
      slowStatementMs: 100,
      slowStatementCountThreshold: 1,
    });
    pool.emit('connect', pool.client);
    pool.client.queryImpl = async () => {
      advance(250);
      return { rows: [{ ok: true }] };
    };

    const seen = await new Promise<unknown>((resolve) => {
      pool.client.query('SELECT 1', (_error: unknown, result: unknown) =>
        resolve(result),
      );
    });

    expect(seen).toEqual({ rows: [{ ok: true }] });
    expect(monitor.getState('pg.slow_statement')).toBe('firing');
  });

  it('counts a pool.query statement once: it runs on a client, so the client is the one place it is timed', async () => {
    const { monitor, pool, advance } = setup({
      slowStatementMs: 100,
      slowStatementCountThreshold: 2,
    });
    pool.emit('connect', pool.client);
    pool.client.queryImpl = async () => {
      advance(250);
      return { rows: [] };
    };

    await pool.query('SELECT 1');

    // One slow statement. Timing it on the pool as well would make it two
    // and reach the threshold of 2.
    expect(monitor.getMetrics().slowStatementStreak).toBe(1);
    expect(monitor.getState('pg.slow_statement')).toBe('ok');
  });

  it('instruments a client once, however often the pool announces it', async () => {
    const { monitor, pool, advance } = setup({
      slowStatementMs: 100,
      slowStatementCountThreshold: 2,
    });
    pool.emit('connect', pool.client);
    pool.emit('connect', pool.client);
    pool.client.queryImpl = async () => {
      advance(250);
      return { rows: [] };
    };

    await pool.client.query('SELECT 1');

    expect(monitor.getMetrics().slowStatementStreak).toBe(1);
  });

  it('counts a connect that is refused as a connection error, in both call forms, and clears on the next connect', async () => {
    const { monitor, pool } = setup({ connectionErrorThreshold: 2 });
    const refused = Object.assign(new Error('refused'), { code: 'ETIMEDOUT' });
    pool.connectError = refused;

    await expect(pool.connect()).rejects.toBe(refused);
    expect(monitor.getState('pg.connection_errors')).toBe('ok');
    await new Promise<void>((resolve) => {
      // The callback form hands its result to the callback, not to a promise.
      void pool.connect((error) => {
        expect(error).toBe(refused);
        resolve();
      });
    });
    expect(monitor.getState('pg.connection_errors')).toBe('firing');

    pool.connectError = null;
    pool.emit('connect', pool.client);
    expect(monitor.getState('pg.connection_errors')).toBe('ok');
  });

  it('does not count a connect refused because the pool is ending: that is shutdown, not an outage', async () => {
    const { monitor, pool } = setup({ connectionErrorThreshold: 1 });
    pool.ending = true;
    pool.connectError = new Error('pool is ending');

    await expect(pool.connect()).rejects.toThrow('pool is ending');

    expect(monitor.getState('pg.connection_errors')).toBe('ok');
  });

  it('keeps pg.compute_restart open while one reused client serves every checkout, and clears it on the next new connection', async () => {
    const { monitor, pool } = setup({ computeRestartRecoveryCount: 2 });
    monitor.recordComputeRestart({ reason: '57P01' });
    expect(monitor.getState('pg.compute_restart')).toBe('firing');

    // After the restart the pool opens one connection, then hands that same idle
    // client to every checkout: no further `connect` event. Checkouts and
    // statements on a connection that is already open are not evidence that the
    // server restarted cleanly, so they do not clear the alert (this is the
    // documented rule: it needs `computeRestartRecoveryCount` new connections).
    pool.emit('connect', pool.client);
    for (let checkout = 0; checkout < 5; checkout += 1) {
      const client = await pool.connect();
      await client.query('SELECT 1');
    }
    expect(monitor.getState('pg.compute_restart')).toBe('firing');

    // The second new connection completes the count.
    pool.emit('connect', new FakeClient());
    expect(monitor.getState('pg.compute_restart')).toBe('ok');
  });

  it('treats a COMMIT that succeeds as a clean transaction, so pg.serialization_retries can clear', async () => {
    const { monitor, pool } = setup({
      serializationRetryThreshold: 1,
      serializationRecoveryCount: 2,
    });
    pool.emit('connect', pool.client);
    pool.client.queryImpl = async () => {
      throw serializationFailure();
    };
    await expect(pool.client.query('UPDATE t SET a = 1')).rejects.toMatchObject(
      { code: '40001' },
    );
    expect(monitor.getState('pg.serialization_retries')).toBe('firing');

    pool.client.queryImpl = async () => ({ rows: [] });
    await pool.client.query('COMMIT');
    expect(monitor.getState('pg.serialization_retries')).toBe('firing');
    await pool.client.query({ text: ' commit ; ' });
    expect(monitor.getState('pg.serialization_retries')).toBe('ok');
  });

  it('does not count a COMMIT that fails, or a statement that only mentions commit', async () => {
    const { monitor, pool } = setup({
      serializationRetryThreshold: 1,
      serializationRecoveryCount: 1,
    });
    pool.emit('connect', pool.client);
    pool.client.queryImpl = async () => {
      throw serializationFailure();
    };
    await expect(pool.client.query('COMMIT')).rejects.toMatchObject({
      code: '40001',
    });
    expect(monitor.getState('pg.serialization_retries')).toBe('firing');

    pool.client.queryImpl = async () => ({ rows: [] });
    await pool.client.query("SELECT 'commit'");
    await pool.client.query('SELECT 1 -- COMMIT');
    expect(monitor.getState('pg.serialization_retries')).toBe('firing');
  });

  it('counts a connection-level failure on a checked-out client as a connection error and a restart signal', async () => {
    const { monitor, pool } = setup({ connectionErrorThreshold: 1 });
    pool.emit('connect', pool.client);
    pool.client.queryImpl = async () => {
      throw Object.assign(new Error('reset'), { code: 'ECONNRESET' });
    };

    await expect(pool.client.query('SELECT 1')).rejects.toThrow('reset');

    expect(monitor.getState('pg.connection_errors')).toBe('firing');
    expect(monitor.getState('pg.compute_restart')).toBe('firing');
  });

  it('does not count an ordinary server error, such as a unique violation, as a connection error', async () => {
    const { monitor, pool } = setup({ connectionErrorThreshold: 1 });
    pool.emit('connect', pool.client);
    pool.client.queryImpl = async () => {
      throw Object.assign(new Error('duplicate'), { code: '23505' });
    };

    await expect(pool.client.query('INSERT INTO t VALUES (1)')).rejects.toThrow(
      'duplicate',
    );

    expect(monitor.getState('pg.connection_errors')).toBe('ok');
  });

  it('detach restores client.query and pool.connect and stops observing', async () => {
    const { monitor, pool, detach, advance } = setup({
      slowStatementMs: 100,
      slowStatementCountThreshold: 1,
    });
    pool.emit('connect', pool.client);
    expect(Object.prototype.hasOwnProperty.call(pool.client, 'query')).toBe(
      true,
    );
    expect(Object.prototype.hasOwnProperty.call(pool, 'connect')).toBe(true);

    detach();

    expect(Object.prototype.hasOwnProperty.call(pool.client, 'query')).toBe(
      false,
    );
    expect(Object.prototype.hasOwnProperty.call(pool, 'connect')).toBe(false);
    pool.client.queryImpl = async () => {
      advance(500);
      return { rows: [] };
    };
    await pool.client.query('SELECT 1');
    expect(monitor.getState('pg.slow_statement')).toBe('ok');
  });

  it('never lets a failing alert hook fail the statement it was reported from', async () => {
    const { pool, advance } = setup({
      slowStatementMs: 100,
      slowStatementCountThreshold: 1,
      onAlert: () => {
        throw new Error('mail is down');
      },
    });
    pool.emit('connect', pool.client);
    pool.client.queryImpl = async () => {
      advance(250);
      return { rows: [{ n: 1 }] };
    };

    await expect(pool.client.query('SELECT 1')).resolves.toEqual({
      rows: [{ n: 1 }],
    });
  });
});

describe('PostgresAlertMonitor delivery hooks (#6431)', () => {
  it('subscribe delivers each event to every listener until it is unsubscribed', () => {
    const first: PostgresAlertEvent[] = [];
    const second: PostgresAlertEvent[] = [];
    const monitor = new PostgresAlertMonitor();
    const unsubscribeFirst = monitor.subscribe((event) => first.push(event));
    monitor.subscribe((event) => second.push(event));

    monitor.recordComputeRestart({ reason: '57P01' });
    unsubscribeFirst();
    monitor.recordConnectionSuccess();
    monitor.recordConnectionSuccess();

    expect(first.map((event) => event.state)).toEqual(['firing']);
    expect(second.map((event) => event.state)).toEqual(['firing', 'resolved']);
  });

  it('keeps notifying later listeners, and the caller, when one listener throws', () => {
    const delivered: PostgresAlertEvent[] = [];
    const monitor = new PostgresAlertMonitor({
      onAlert: () => {
        throw new Error('hook failed');
      },
    });
    monitor.subscribe(() => {
      throw new Error('listener failed');
    });
    monitor.subscribe((event) => delivered.push(event));

    expect(() =>
      monitor.recordComputeRestart({ reason: '57P01' }),
    ).not.toThrow();
    expect(delivered).toHaveLength(1);
    expect(monitor.getState('pg.compute_restart')).toBe('firing');
  });

  it('keeps the 200 most recent events, not every event since boot', () => {
    const monitor = new PostgresAlertMonitor({
      computeRestartRecoveryCount: 1,
    });
    for (let round = 0; round < 150; round += 1) {
      monitor.recordComputeRestart();
      monitor.recordConnectionSuccess();
    }

    const events = monitor.getEvents();
    expect(events).toHaveLength(200);
    expect(events[events.length - 1]?.state).toBe('resolved');
  });
});

describe('PostgresAlertMonitor scheduler lock and budget feeds (#6431, part B)', () => {
  const MINE = 'owner-of-this-process';
  const OTHER = 'owner-of-another-process';

  const unexpectedOwner = {
    expectedOwner: MINE,
    actualOwner: OTHER,
    expired: false,
  };
  const expiredLease = {
    expectedOwner: MINE,
    actualOwner: MINE,
    expired: true,
  };
  const healthy = {
    expectedOwner: MINE,
    actualOwner: MINE,
    expired: false,
  };

  describe('the scheduler lock waits for a second bad look', () => {
    it('does not fire on the first anomalous look, and fires on the second in a row', () => {
      const events: PostgresAlertEvent[] = [];
      const monitor = new PostgresAlertMonitor({
        onAlert: (e) => events.push(e),
      });

      expect(monitor.recordSchedulerLockStatus(unexpectedOwner)).toBeNull();
      expect(monitor.getState('pg.scheduler_lock_owner')).toBe('ok');
      // The metric follows the latest look; only the alert waits.
      expect(monitor.getMetrics().schedulerLockHealthy).toBe(0);

      const fired = monitor.recordSchedulerLockStatus(unexpectedOwner);
      expect(fired).toMatchObject({
        code: 'pg.scheduler_lock_owner',
        state: 'firing',
        message: 'Scheduler lock anomaly detected: unexpected owner.',
      });
      expect(events).toHaveLength(1);
    });

    it('counts only looks in a row: a healthy look in between starts the count again', () => {
      const monitor = new PostgresAlertMonitor();

      monitor.recordSchedulerLockStatus(unexpectedOwner);
      monitor.recordSchedulerLockStatus(healthy);
      expect(monitor.recordSchedulerLockStatus(unexpectedOwner)).toBeNull();
      expect(monitor.getState('pg.scheduler_lock_owner')).toBe('ok');

      expect(monitor.recordSchedulerLockStatus(unexpectedOwner)).toMatchObject({
        state: 'firing',
      });
    });

    it('counts two different anomalies in a row, and names the latest one', () => {
      const monitor = new PostgresAlertMonitor();

      monitor.recordSchedulerLockStatus(expiredLease);
      const fired = monitor.recordSchedulerLockStatus(unexpectedOwner);

      expect(fired).toMatchObject({
        state: 'firing',
        message: 'Scheduler lock anomaly detected: unexpected owner.',
      });
    });

    it('resolves on the first healthy look: only raising waits', () => {
      const monitor = new PostgresAlertMonitor();
      monitor.recordSchedulerLockStatus(expiredLease);
      monitor.recordSchedulerLockStatus(expiredLease);
      expect(monitor.getState('pg.scheduler_lock_owner')).toBe('firing');

      const resolved = monitor.recordSchedulerLockStatus(healthy);

      expect(resolved).toMatchObject({
        code: 'pg.scheduler_lock_owner',
        state: 'resolved',
      });
      expect(monitor.getMetrics().schedulerLockHealthy).toBe(1);
    });

    it('keeps one firing event while the anomaly lasts, however many looks see it', () => {
      const events: PostgresAlertEvent[] = [];
      const monitor = new PostgresAlertMonitor({
        onAlert: (e) => events.push(e),
      });

      for (let look = 0; look < 6; look += 1) {
        monitor.recordSchedulerLockStatus(expiredLease);
      }

      expect(events.map((event) => event.state)).toEqual(['firing']);
    });

    it('fires on the first look when the threshold is 1', () => {
      const monitor = new PostgresAlertMonitor({
        schedulerLockAnomalyThreshold: 1,
      });

      expect(monitor.recordSchedulerLockStatus(expiredLease)).toMatchObject({
        state: 'firing',
      });
    });

    it('needs as many looks in a row as the threshold says', () => {
      const monitor = new PostgresAlertMonitor({
        schedulerLockAnomalyThreshold: 3,
      });

      expect(monitor.recordSchedulerLockStatus(expiredLease)).toBeNull();
      expect(monitor.recordSchedulerLockStatus(expiredLease)).toBeNull();
      expect(monitor.recordSchedulerLockStatus(expiredLease)).toMatchObject({
        state: 'firing',
      });
    });
  });

  describe('the budget text names only what was fed', () => {
    it('says storage and its limit when only storage is fed, and gives no cost figure', () => {
      const events: PostgresAlertEvent[] = [];
      const monitor = new PostgresAlertMonitor({
        onAlert: (e) => events.push(e),
      });

      monitor.recordBudgetStatus({
        storageUsedBytes: 850,
        storageQuotaBytes: 1000,
      });
      monitor.recordBudgetStatus({
        storageUsedBytes: 700,
        storageQuotaBytes: 1000,
      });

      expect(events.map((event) => event.message)).toEqual([
        'Database budget threshold exceeded (storage 85% of its limit).',
        'Database storage (70%) back within budget.',
      ]);
    });

    it('says cost and its budget when only cost is fed, and gives no storage figure', () => {
      const events: PostgresAlertEvent[] = [];
      const monitor = new PostgresAlertMonitor({
        onAlert: (e) => events.push(e),
      });

      monitor.recordBudgetStatus({ costUsd: 85, costBudgetUsd: 100 });
      monitor.recordBudgetStatus({ costUsd: 30, costBudgetUsd: 100 });

      expect(events.map((event) => event.message)).toEqual([
        'Database budget threshold exceeded (cost 85% of its budget).',
        'Database cost (30%) back within budget.',
      ]);
    });

    it('names both when both are fed', () => {
      const events: PostgresAlertEvent[] = [];
      const monitor = new PostgresAlertMonitor({
        onAlert: (e) => events.push(e),
      });

      monitor.recordBudgetStatus({ storagePercent: 90, costBudgetPercent: 95 });
      monitor.recordBudgetStatus({ storagePercent: 40, costBudgetPercent: 30 });

      expect(events.map((event) => event.message)).toEqual([
        'Database budget threshold exceeded (storage 90% of its limit, cost 95% of its budget).',
        'Database storage (40%) and cost (30%) back within budget.',
      ]);
    });

    it('keeps a figure it was given earlier when a later call feeds only the other input', () => {
      const events: PostgresAlertEvent[] = [];
      const monitor = new PostgresAlertMonitor({
        onAlert: (e) => events.push(e),
      });

      monitor.recordBudgetStatus({ storagePercent: 90 });
      monitor.recordBudgetStatus({ costBudgetPercent: 10 });
      monitor.recordBudgetStatus({ storagePercent: 20 });

      expect(events.map((event) => event.message)).toEqual([
        'Database budget threshold exceeded (storage 90% of its limit).',
        'Database storage (20%) and cost (10%) back within budget.',
      ]);
    });

    it('never calls the database a Neon one: the figures come from the database itself', () => {
      const events: PostgresAlertEvent[] = [];
      const monitor = new PostgresAlertMonitor({
        onAlert: (e) => events.push(e),
      });

      monitor.recordBudgetStatus({ storagePercent: 90 });
      monitor.recordBudgetStatus({ storagePercent: 10 });

      expect(events).toHaveLength(2);
      for (const event of events) expect(event.message).not.toMatch(/neon/i);
    });
  });
});
