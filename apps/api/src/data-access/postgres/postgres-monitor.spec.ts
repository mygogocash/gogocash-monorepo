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
    const monitor = new PostgresAlertMonitor({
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
