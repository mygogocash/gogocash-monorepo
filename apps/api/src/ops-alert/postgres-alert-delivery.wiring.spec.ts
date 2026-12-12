import { EventEmitter } from 'node:events';

import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Pool } from 'pg';

import { POSTGRES_ALERT_MONITOR } from 'src/data-access/data-access.module';
import {
  PostgresAlertMonitor,
  attachPostgresPoolMonitor,
  type PostgresAlertCode,
} from 'src/data-access/postgres/postgres-monitor';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { EmailService } from 'src/email/email.service';

import {
  AlertLedgerPort,
  type AlertLedgerClaim,
  type AlertLedgerClaimResult,
} from './alert-ledger.port';
import { OpsAlertRecipientsService } from './ops-alert-recipients.service';
import { OpsAlertService, type OpsAlertResult } from './ops-alert.service';
import { PostgresAlertDeliveryService } from './postgres-alert-delivery.service';

/**
 * #6431: the Postgres monitor's alerts reach the ops mailbox through the real
 * `OpsAlertService`, its ledger and its renderer. Only the three outside edges
 * are fakes: the ledger rows, the mail transport and the admin lookup.
 */

const OPS_MAILBOX = 'ops@example.com';
const TEN_MINUTES_MS = 10 * 60 * 1000;

class MemoryLedger extends AlertLedgerPort {
  readonly rows = new Map<string, string>();
  claimCalls = 0;
  /** Every claim asked for, in order, with the clock when it was asked. */
  readonly claimLog: { readonly key: string; readonly atMs: number }[] = [];
  /** The next N claims throw, as they do while the database is unreachable. */
  failClaims = 0;
  private gate: Promise<void> | null = null;
  private sentGate: Promise<void> | null = null;
  private failedGate: Promise<void> | null = null;

  /**
   * A slow database: the next claim is taken at once, but its answer is held
   * until the returned function is called.
   */
  holdNextClaim(): () => void {
    let open!: () => void;
    this.gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    return open;
  }

  /** The same for the write that records a send: held until called. */
  holdNextSentMark(): () => void {
    let open!: () => void;
    this.sentGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    return open;
  }

  /** The same for the write that records a refused send. */
  holdNextFailedMark(): () => void {
    let open!: () => void;
    this.failedGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    return open;
  }

  claim(row: AlertLedgerClaim): Promise<AlertLedgerClaimResult> {
    this.claimCalls += 1;
    this.claimLog.push({ key: row.idempotency_key, atMs: Date.now() });
    const answer = this.take(row);
    const gate = this.gate;
    this.gate = null;
    return gate ? gate.then(() => answer) : answer;
  }

  private take(row: AlertLedgerClaim): Promise<AlertLedgerClaimResult> {
    if (this.failClaims > 0) {
      this.failClaims -= 1;
      return Promise.reject(new Error('the database is unreachable'));
    }
    if (this.rows.has(row.idempotency_key)) return Promise.resolve('duplicate');
    this.rows.set(row.idempotency_key, 'claimed');
    return Promise.resolve('claimed');
  }

  markFailed(idempotencyKey: string, kind: string): Promise<void> {
    const gate = this.failedGate;
    this.failedGate = null;
    const write = (): Promise<void> => {
      this.rows.set(idempotencyKey, `failed:${kind}`);
      return Promise.resolve();
    };
    return gate ? gate.then(write) : write();
  }

  markSent(idempotencyKey: string): Promise<void> {
    const gate = this.sentGate;
    this.sentGate = null;
    const write = (): Promise<void> => {
      this.rows.set(idempotencyKey, 'sent');
      return Promise.resolve();
    };
    return gate ? gate.then(write) : write();
  }
}

/**
 * The next send to the mail transport is accepted only once the returned
 * function is called, as it is while the provider is slow to answer.
 */
function holdNextSend(sendEmail: jest.Mock): () => void {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  sendEmail.mockImplementationOnce(() =>
    gate.then(() => ({ providerMessageId: 'msg-late' })),
  );
  return open;
}

/**
 * A pool of one connection that reports to the monitor as pg-pool does: it
 * emits `release` before the client is back on its idle list, and the monitor
 * samples one microtask later. A statement takes a macrotask, as a round trip
 * to the database does, so a loop that never ends cannot starve the test.
 */
class OneConnectionPool extends EventEmitter {
  readonly options = { max: 1 };
  totalCount = 0;
  idleCount = 0;
  waitingCount = 0;

  async use(): Promise<void> {
    this.totalCount = 1;
    this.idleCount = 0;
    this.emit('acquire');
    await new Promise((resolve) => setImmediate(resolve));
    this.emit('release');
    this.idleCount = 1;
  }
}

/**
 * The ledger as production has it: every statement runs on the pool the monitor
 * watches, so the alert's own claim and sent mark are statements on that pool.
 */
class PooledLedger extends MemoryLedger {
  constructor(private readonly pool: OneConnectionPool) {
    super();
  }

  override async claim(row: AlertLedgerClaim): Promise<AlertLedgerClaimResult> {
    await this.pool.use();
    return super.claim(row);
  }

  override async markSent(idempotencyKey: string): Promise<void> {
    await this.pool.use();
    return super.markSent(idempotencyKey);
  }
}

interface Alert {
  readonly code: PostgresAlertCode;
  readonly severity: 'critical' | 'warning';
  readonly owner: string;
  readonly raise: (monitor: PostgresAlertMonitor) => void;
  readonly clear: (monitor: PostgresAlertMonitor) => void;
}

const ALERTS: readonly Alert[] = [
  {
    code: 'pg.connection_errors',
    severity: 'critical',
    owner: 'backend-platform',
    raise: (m) => {
      m.recordConnectionError();
      m.recordConnectionError();
      m.recordConnectionError();
    },
    clear: (m) => {
      m.recordConnectionSuccess();
    },
  },
  {
    code: 'pg.pool_exhausted',
    severity: 'critical',
    owner: 'backend-platform',
    raise: (m) => {
      m.recordPoolStats({
        totalCount: 10,
        idleCount: 0,
        waitingCount: 3,
        max: 10,
      });
    },
    clear: (m) => {
      m.recordPoolStats({
        totalCount: 10,
        idleCount: 9,
        waitingCount: 0,
        max: 10,
      });
    },
  },
  {
    code: 'pg.slow_statement',
    severity: 'warning',
    owner: 'backend-platform',
    raise: (m) => {
      m.recordStatement(6_000);
    },
    clear: (m) => {
      m.recordStatement(5);
      m.recordStatement(5);
      m.recordStatement(5);
    },
  },
  {
    code: 'pg.serialization_retries',
    severity: 'warning',
    owner: 'backend-platform',
    raise: (m) => {
      m.recordSerializationRetry({ sqlState: '40001', exhausted: true });
    },
    clear: (m) => {
      for (let commit = 0; commit < 5; commit += 1) m.recordTransactionCommit();
    },
  },
  {
    code: 'pg.compute_restart',
    severity: 'critical',
    owner: 'infra-oncall',
    raise: (m) => {
      m.recordComputeRestart({ reason: '57P01' });
    },
    clear: (m) => {
      m.recordConnectionSuccess();
      m.recordConnectionSuccess();
    },
  },
  {
    code: 'pg.storage_or_cost_budget',
    severity: 'warning',
    owner: 'infra-billing',
    raise: (m) => {
      m.recordBudgetStatus({ storagePercent: 92 });
    },
    clear: (m) => {
      m.recordBudgetStatus({ storagePercent: 40 });
    },
  },
  {
    code: 'pg.scheduler_lock_owner',
    severity: 'critical',
    owner: 'ops-oncall',
    raise: (m) => {
      // Two looks in a row: the monitor waits for a second one (part B).
      for (let look = 0; look < 2; look += 1) {
        m.recordSchedulerLockStatus({
          expectedOwner: 'this-machine',
          actualOwner: null,
          expired: false,
        });
      }
    },
    clear: (m) => {
      m.recordSchedulerLockStatus({
        expectedOwner: 'this-machine',
        actualOwner: 'this-machine',
        expired: false,
      });
    },
  },
];

/** Polls until `done`, giving the fire-and-forget delivery time to finish. */
async function until(done: () => boolean): Promise<void> {
  for (let turn = 0; turn < 400 && !done(); turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  expect(done()).toBe(true);
}

/** Lets whatever is still in flight, and anything it sends, show itself. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

interface Harness {
  readonly moduleRef: TestingModule;
  readonly monitor: PostgresAlertMonitor;
  readonly delivery: PostgresAlertDeliveryService;
  readonly opsAlerts: OpsAlertService;
  readonly ledger: MemoryLedger;
  readonly sendEmail: jest.Mock;
  readonly clock: { nowMs: number };
}

async function buildHarness(
  ledger: MemoryLedger = new MemoryLedger(),
): Promise<Harness> {
  const clock = { nowMs: Date.parse('2026-12-12T10:01:00.000Z') };
  const monitor = new PostgresAlertMonitor({
    now: () => new Date(clock.nowMs),
  });
  const sendEmail = jest.fn().mockResolvedValue({ providerMessageId: 'msg-1' });
  const moduleRef = await Test.createTestingModule({
    providers: [
      OpsAlertService,
      PostgresAlertDeliveryService,
      { provide: AlertLedgerPort, useValue: ledger },
      { provide: EmailService, useValue: { sendEmail } },
      {
        provide: BrandedEmailRenderer,
        useValue: new BrandedEmailRenderer({
          get: () => 'https://logo.test/gogocash-logo.png',
        } as never),
      },
      {
        provide: OpsAlertRecipientsService,
        useValue: new OpsAlertRecipientsService({
          adminsWithRoles: () => Promise.resolve([]),
        } as never),
      },
      {
        provide: ConfigService,
        useValue: {
          get: (key: string) =>
            key === 'env.OPS_ALERT_EMAIL' ? OPS_MAILBOX : undefined,
        },
      },
      { provide: POSTGRES_ALERT_MONITOR, useValue: monitor },
    ],
  }).compile();
  await moduleRef.init();
  return {
    moduleRef,
    monitor,
    delivery: moduleRef.get(PostgresAlertDeliveryService),
    opsAlerts: moduleRef.get(OpsAlertService),
    ledger,
    sendEmail,
    clock,
  };
}

describe('Postgres monitor alerts through OpsAlertService (#6431)', () => {
  let harness: Harness;

  afterEach(async () => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    await harness?.moduleRef.close();
  });

  it.each(ALERTS)(
    '$code: raising it emails the ops mailbox and clearing it emails again',
    async ({ code, severity, owner, raise, clear }) => {
      harness = await buildHarness();

      raise(harness.monitor);
      await until(() => harness.sendEmail.mock.calls.length === 1);

      const firing = harness.sendEmail.mock.calls[0][0] as {
        to: string[];
        subject: string;
        text: string;
        tags: Record<string, string>;
      };
      expect(firing.to).toEqual([OPS_MAILBOX]);
      expect(firing.tags).toEqual({ event: code, category: 'ops' });
      expect(firing.subject).toContain(`Database alert (${severity})`);
      expect(firing.text).toContain(`Owner : ${owner}`);
      expect(firing.text).toContain(
        `docs/runbooks/postgres-alerts.md#${code.replace('.', '-').replace(/_/g, '-')}`,
      );

      clear(harness.monitor);
      await until(() => harness.sendEmail.mock.calls.length === 2);

      const resolved = harness.sendEmail.mock.calls[1][0] as {
        subject: string;
        tags: Record<string, string>;
      };
      expect(resolved.tags).toEqual({ event: code, category: 'ops' });
      expect(resolved.subject).toContain('Database recovered');
      expect(resolved.subject).not.toContain('Database alert');
    },
  );

  it('carries nothing a member or a query could leak: no address, host, statement or id', async () => {
    harness = await buildHarness();

    // The third error is the one that fires the alert, so it is the one whose
    // text the monitor has to keep out of the message.
    harness.monitor.recordConnectionError();
    harness.monitor.recordConnectionError();
    harness.monitor.recordConnectionError(
      Object.assign(
        new Error(
          'connect postgres://app:secret@ep-x.neon.test/db?sslmode=verify-full for alice@example.org',
        ),
        { code: 'ETIMEDOUT' },
      ),
    );
    await until(() => harness.sendEmail.mock.calls.length === 1);

    const { text, subject } = harness.sendEmail.mock.calls[0][0] as {
      text: string;
      subject: string;
    };
    for (const body of [text, subject]) {
      expect(body).not.toMatch(/postgres(ql)?:\/\//i);
      expect(body).not.toMatch(/neon\.test/i);
      expect(body).not.toMatch(/alice@/i);
      expect(body).not.toMatch(/secret/i);
      expect(body).not.toMatch(/\b(SELECT|INSERT|UPDATE|DELETE)\b/);
    }
  });

  it('sends one firing email per code and bucket, so a flapping alert cannot flood the mailbox', async () => {
    harness = await buildHarness();
    const alert = ALERTS[4]; // pg.compute_restart

    // Each change comes from a different pool callback, so each is delivered on
    // its own.
    alert.raise(harness.monitor);
    await until(() => harness.sendEmail.mock.calls.length === 1);
    alert.clear(harness.monitor);
    await until(() => harness.sendEmail.mock.calls.length === 2);
    // The same two changes again inside the same 10 minutes. This process has
    // seen both occurrences through, so neither reaches the ledger again.
    alert.raise(harness.monitor);
    await settle();
    alert.clear(harness.monitor);
    // Give a third send, if there were one, time to show before counting.
    await settle();

    // firing and resolved, once each.
    expect(harness.sendEmail).toHaveBeenCalledTimes(2);
    expect(harness.ledger.claimCalls).toBe(2);
    expect(harness.ledger.rows.size).toBe(2);

    // The next bucket opens the gate again.
    harness.clock.nowMs += TEN_MINUTES_MS;
    alert.raise(harness.monitor);
    await until(() => harness.sendEmail.mock.calls.length === 3);
  });

  it('sends a shared occurrence once when the API and the worker both observe it', async () => {
    harness = await buildHarness();
    // The worker process: its own monitor and service, the same ledger.
    const workerMonitor = new PostgresAlertMonitor({
      now: () => new Date(harness.clock.nowMs),
    });
    const worker = new PostgresAlertDeliveryService(
      harness.opsAlerts,
      workerMonitor,
    );
    worker.onModuleInit();

    harness.monitor.recordComputeRestart({ reason: '57P01' });
    workerMonitor.recordComputeRestart({ reason: '57P01' });
    await until(() => harness.ledger.claimCalls === 2);
    await until(() => harness.sendEmail.mock.calls.length === 1);

    expect(harness.sendEmail).toHaveBeenCalledTimes(1);
    worker.onModuleDestroy();
  });

  it('tells the mailbox about an alert that fired before it started listening, and only the ones still firing', async () => {
    harness = await buildHarness();
    // The pool is used while the app boots, before this module's hook runs.
    const bootMonitor = new PostgresAlertMonitor({
      now: () => new Date(harness.clock.nowMs),
    });
    bootMonitor.recordComputeRestart({ reason: '57P01' });
    bootMonitor.recordStatement(6_000);
    for (let fast = 0; fast < 3; fast += 1) bootMonitor.recordStatement(5);
    expect(bootMonitor.getState('pg.compute_restart')).toBe('firing');
    expect(bootMonitor.getState('pg.slow_statement')).toBe('ok');

    const late = new PostgresAlertDeliveryService(
      harness.opsAlerts,
      bootMonitor,
    );
    late.onModuleInit();
    await until(() => harness.sendEmail.mock.calls.length === 1);
    for (let turn = 0; turn < 20; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }

    expect(harness.sendEmail).toHaveBeenCalledTimes(1);
    expect(
      (harness.sendEmail.mock.calls[0][0] as { tags: Record<string, string> })
        .tags.event,
    ).toBe('pg.compute_restart');
    late.onModuleDestroy();
  });

  describe('when the ledger is unreachable, as it is during a database outage', () => {
    beforeEach(() => {
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    });

    it('retries the same occurrence and delivers once the database answers', async () => {
      harness = await buildHarness();
      harness.ledger.failClaims = 2;

      harness.monitor.recordComputeRestart({ reason: '57P01' });
      await until(() => harness.ledger.claimCalls === 1);
      expect(harness.sendEmail).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(20_000);
      await until(() => harness.ledger.claimCalls === 2);
      expect(harness.sendEmail).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(90_000);
      await until(() => harness.sendEmail.mock.calls.length === 1);
      expect(harness.ledger.claimCalls).toBe(3);

      // Sent: nothing is left to retry, and a late timer sends nothing more.
      await jest.advanceTimersByTimeAsync(600_000);
      expect(harness.sendEmail).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('gives up after three retries rather than sending a stale alert an hour later', async () => {
      harness = await buildHarness();
      harness.ledger.failClaims = 99;

      harness.monitor.recordComputeRestart({ reason: '57P01' });
      await until(() => harness.ledger.claimCalls === 1);
      await jest.advanceTimersByTimeAsync(20_000);
      await until(() => harness.ledger.claimCalls === 2);
      await jest.advanceTimersByTimeAsync(90_000);
      await until(() => harness.ledger.claimCalls === 3);
      await jest.advanceTimersByTimeAsync(300_000);
      await until(() => harness.ledger.claimCalls === 4);

      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(harness.ledger.claimCalls).toBe(4);
      expect(harness.sendEmail).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
    });

    it('keeps delivering an alert after one of its deliveries fails in a way nobody planned for', async () => {
      harness = await buildHarness();
      // Giving up on an alert ends in a log line that sits outside the try
      // block of `deliver`: make that line throw, as nothing there is meant to.
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation((message: unknown) => {
          if (String(message).includes('was not delivered after')) {
            throw new Error('the logger broke');
          }
        });
      harness.ledger.failClaims = 99;

      harness.monitor.recordComputeRestart({ reason: '57P01' });
      await until(() => harness.ledger.claimCalls === 1);
      await jest.advanceTimersByTimeAsync(20_000);
      await until(() => harness.ledger.claimCalls === 2);
      await jest.advanceTimersByTimeAsync(90_000);
      await until(() => harness.ledger.claimCalls === 3);
      await jest.advanceTimersByTimeAsync(300_000);
      await until(() => harness.ledger.claimCalls === 4);
      await until(() =>
        error.mock.calls.some((call) =>
          String(call[0]).includes('delivery failed unexpectedly'),
        ),
      );

      // The ledger answers again and the alert recovers: that email goes out.
      harness.ledger.failClaims = 0;
      harness.monitor.recordConnectionSuccess();
      harness.monitor.recordConnectionSuccess();
      await until(() => harness.sendEmail.mock.calls.length === 1);

      expect(
        (harness.sendEmail.mock.calls[0][0] as { subject: string }).subject,
      ).toContain('Database recovered');
      expect(jest.getTimerCount()).toBe(0);
    });

    it('stops retrying when the module is destroyed, and leaves no timer behind', async () => {
      harness = await buildHarness();
      harness.ledger.failClaims = 99;

      harness.monitor.recordComputeRestart({ reason: '57P01' });
      await until(() => harness.ledger.claimCalls === 1);
      // The failed claim has scheduled its retry: that is the one timer left.
      await until(() => jest.getTimerCount() === 1);
      harness.delivery.onModuleDestroy();
      expect(jest.getTimerCount()).toBe(0);

      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(harness.ledger.claimCalls).toBe(1);
    });

    it('schedules no retry for a delivery that fails after the module was destroyed', async () => {
      harness = await buildHarness();
      let fail!: (error: Error) => void;
      const dispatch = jest
        .spyOn(harness.opsAlerts, 'dispatch')
        .mockImplementationOnce(
          () =>
            new Promise<OpsAlertResult>((_resolve, reject) => {
              fail = reject;
            }),
        );

      harness.monitor.recordComputeRestart({ reason: '57P01' });
      await until(() => dispatch.mock.calls.length === 1);
      harness.delivery.onModuleDestroy();
      fail(new Error('the database went away with the module'));
      await settle();

      expect(jest.getTimerCount()).toBe(0);
      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(dispatch).toHaveBeenCalledTimes(1);
    });
  });

  describe('which outcomes are worth another try', () => {
    beforeEach(() => {
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    });

    it('does not retry an alert that another process has already sent, and does not warn about it', async () => {
      harness = await buildHarness();
      // Two processes seeing one alert is normal: the second claim coming back
      // `duplicate` on a first attempt is not a problem worth a log line.
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const workerMonitor = new PostgresAlertMonitor({
        now: () => new Date(harness.clock.nowMs),
      });
      const worker = new PostgresAlertDeliveryService(
        harness.opsAlerts,
        workerMonitor,
      );
      worker.onModuleInit();

      harness.monitor.recordComputeRestart({ reason: '57P01' });
      workerMonitor.recordComputeRestart({ reason: '57P01' });
      await until(() => harness.ledger.claimCalls === 2);
      await until(() => harness.sendEmail.mock.calls.length === 1);

      // The second claim came back `duplicate`: the mail is already out.
      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(harness.ledger.claimCalls).toBe(2);
      expect(harness.sendEmail).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(0);
      expect(warn).not.toHaveBeenCalled();
      worker.onModuleDestroy();
    });

    it('retries when dispatch itself rejects, so an unexpected error does not lose the alert', async () => {
      harness = await buildHarness();
      const dispatch = jest
        .spyOn(harness.opsAlerts, 'dispatch')
        .mockRejectedValueOnce(new Error('unexpected'));

      harness.monitor.recordComputeRestart({ reason: '57P01' });
      await until(() => dispatch.mock.calls.length === 1);
      await jest.advanceTimersByTimeAsync(20_000);
      await until(() => harness.sendEmail.mock.calls.length === 1);

      expect(dispatch).toHaveBeenCalledTimes(2);
    });

    it('drops the retry of a firing alert that recovered while it waited, so no stale alert follows the recovery', async () => {
      harness = await buildHarness();
      harness.ledger.failClaims = 1;

      harness.monitor.recordComputeRestart({ reason: '57P01' });
      await until(() => harness.ledger.claimCalls === 1);
      expect(harness.sendEmail).not.toHaveBeenCalled();

      // The database is back and the alert clears before the 20 second retry.
      harness.monitor.recordConnectionSuccess();
      harness.monitor.recordConnectionSuccess();
      await until(() => harness.sendEmail.mock.calls.length === 1);
      expect(
        (harness.sendEmail.mock.calls[0][0] as { subject: string }).subject,
      ).toContain('Database recovered');

      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(harness.sendEmail).toHaveBeenCalledTimes(1);
      // The firing claim that failed, and the recovery claim. The retry never ran.
      expect(harness.ledger.claimCalls).toBe(2);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('drops the retry of a recovery notice when the alert fires again before it goes out', async () => {
      harness = await buildHarness();
      harness.monitor.recordComputeRestart({ reason: '57P01' });
      await until(() => harness.sendEmail.mock.calls.length === 1);

      // The recovery cannot be claimed: the database is unreachable again.
      harness.ledger.failClaims = 1;
      harness.monitor.recordConnectionSuccess();
      harness.monitor.recordConnectionSuccess();
      await until(() => harness.ledger.claimCalls === 2);

      // It fires again, in a later 10 minute window so the ledger lets it through.
      harness.clock.nowMs += TEN_MINUTES_MS;
      harness.monitor.recordComputeRestart({ reason: '57P01' });
      await until(() => harness.sendEmail.mock.calls.length === 2);

      await jest.advanceTimersByTimeAsync(3_600_000);
      const subjects = harness.sendEmail.mock.calls.map(
        (call) => (call[0] as { subject: string }).subject,
      );
      expect(subjects).toHaveLength(2);
      for (const subject of subjects) {
        expect(subject).toContain('Database alert');
      }
      expect(jest.getTimerCount()).toBe(0);
    });

    it('says so, and sends nothing more, when a retry finds the claim an earlier try took before it failed', async () => {
      harness = await buildHarness();
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      jest.spyOn(Logger.prototype, 'error').mockImplementation();
      // The claim is taken, then the mail transport rejects: the ledger keeps the
      // claim on purpose, so the same occurrence cannot be claimed again.
      harness.sendEmail.mockRejectedValueOnce(new Error('transport down'));

      harness.monitor.recordComputeRestart({ reason: '57P01' });
      await until(() => harness.sendEmail.mock.calls.length === 1);
      expect([...harness.ledger.rows.values()]).toEqual([
        expect.stringMatching(/^failed:/),
      ]);
      expect(warn).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(20_000);
      await until(() => harness.ledger.claimCalls === 2);
      await until(() => warn.mock.calls.length === 1);
      expect(String(warn.mock.calls[0][0])).toContain(
        'was already claimed when retried',
      );
      expect(String(warn.mock.calls[0][0])).toContain('pg.compute_restart');

      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(harness.sendEmail).toHaveBeenCalledTimes(1);
      expect(harness.ledger.claimCalls).toBe(2);
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  describe('when one delivery is slow, as the ledger is during a database stall', () => {
    const alert = ALERTS[4]; // pg.compute_restart

    const subjectsSent = (): string[] =>
      harness.sendEmail.mock.calls.map(
        (call) => (call[0] as { subject: string }).subject,
      );

    it('sends a firing email before the recovered email that came after it', async () => {
      harness = await buildHarness();
      const answer = harness.ledger.holdNextClaim();

      alert.raise(harness.monitor);
      await until(() => harness.ledger.claimCalls === 1);
      // The alert clears while the firing email still waits on the ledger.
      alert.clear(harness.monitor);
      await settle();
      answer();
      await until(() => harness.sendEmail.mock.calls.length === 2);

      expect(subjectsSent()).toEqual([
        expect.stringContaining('Database alert'),
        expect.stringContaining('Database recovered'),
      ]);
    });

    it('does not hold up another alert behind a slow one', async () => {
      harness = await buildHarness();
      const other = ALERTS[2]; // pg.slow_statement
      const answer = harness.ledger.holdNextClaim();

      alert.raise(harness.monitor);
      await until(() => harness.ledger.claimCalls === 1);
      other.raise(harness.monitor);
      await until(() => harness.sendEmail.mock.calls.length === 1);

      expect(
        (harness.sendEmail.mock.calls[0][0] as { tags: Record<string, string> })
          .tags.event,
      ).toBe(other.code);

      answer();
      await until(() => harness.sendEmail.mock.calls.length === 2);
    });

    it('sends no recovered email once the alert has fired again behind it', async () => {
      harness = await buildHarness();
      const answer = harness.ledger.holdNextClaim();

      alert.raise(harness.monitor);
      await until(() => harness.ledger.claimCalls === 1);
      // It clears and fires again inside the same ten minutes, so the mailbox
      // is told it is firing, once, and nothing says it recovered.
      alert.clear(harness.monitor);
      alert.raise(harness.monitor);
      await settle();
      answer();
      await until(() => harness.sendEmail.mock.calls.length >= 1);
      await settle();

      expect(subjectsSent()).toEqual([
        expect.stringContaining('Database alert'),
      ]);
    });

    it('starts no delivery that was still queued when the module was destroyed', async () => {
      harness = await buildHarness();
      const answer = harness.ledger.holdNextClaim();

      alert.raise(harness.monitor);
      await until(() => harness.ledger.claimCalls === 1);
      // The recovery queues behind the firing email, which waits on the ledger.
      alert.clear(harness.monitor);
      await settle();
      harness.delivery.onModuleDestroy();
      answer();
      await settle();

      // The delivery already under way finishes; the queued one never starts.
      expect(harness.ledger.claimCalls).toBe(1);
      expect(subjectsSent()).toEqual([
        expect.stringContaining('Database alert'),
      ]);
    });
  });

  describe('when a database call never answers', () => {
    const alert = ALERTS[4]; // pg.compute_restart
    /** The ledger rows of the one ten minute window these tests run in. */
    const WINDOW = '2026-12-12T10:00Z';
    const FIRING = `pg.compute_restart:email:firing:${WINDOW}`;
    const RESOLVED = `pg.compute_restart:email:resolved:${WINDOW}`;

    beforeEach(() => {
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    });

    const subjectsSent = (): string[] =>
      harness.sendEmail.mock.calls.map(
        (call) => (call[0] as { subject: string }).subject,
      );

    it('lets the next delivery go ahead after three minutes, and the one it overtook sends nothing', async () => {
      harness = await buildHarness();
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const answer = harness.ledger.holdNextClaim();

      alert.raise(harness.monitor);
      await until(() => harness.ledger.claimCalls === 1);
      // It clears while the firing claim still waits for an answer, so the
      // recovered email is queued behind a delivery that may never finish.
      alert.clear(harness.monitor);
      await settle();
      expect(harness.sendEmail).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(180_000);
      await until(() => harness.sendEmail.mock.calls.length === 1);
      expect(subjectsSent()).toEqual([
        expect.stringContaining('Database recovered'),
      ]);
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('did not finish within 180 seconds'),
      );

      // The stalled claim answers at last. Its firing email would land after
      // the recovered one, so it is dropped, and its claim stays.
      answer();
      await until(() =>
        warn.mock.calls.some((call) =>
          String(call[0]).includes('marked stale'),
        ),
      );
      await settle();
      expect(harness.sendEmail).toHaveBeenCalledTimes(1);
      expect([...harness.ledger.rows.values()].sort()).toEqual([
        'claimed',
        'sent',
      ]);

      // The retry of the firing alert finds that the alert has moved on.
      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(harness.ledger.claimCalls).toBe(2);
      expect(harness.sendEmail).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('sends nothing from an abandoned delivery that wakes up late, and its retry sends the alert once under a new ledger row', async () => {
      harness = await buildHarness();
      jest.spyOn(Logger.prototype, 'error').mockImplementation();
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const answer = harness.ledger.holdNextClaim();

      alert.raise(harness.monitor);
      await until(() => harness.ledger.claimCalls === 1);
      await jest.advanceTimersByTimeAsync(180_000);
      expect(harness.sendEmail).not.toHaveBeenCalled();

      // Given up on, the stalled delivery is finished, even though nothing
      // newer exists for this alert: it is the retry that sends, so there is
      // never a second delivery that could send the same notice.
      answer();
      await until(() =>
        warn.mock.calls.some((call) =>
          String(call[0]).includes('marked stale'),
        ),
      );
      await settle();
      expect(harness.sendEmail).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(20_000);
      await until(() => harness.sendEmail.mock.calls.length === 1);
      expect(subjectsSent()).toEqual([
        expect.stringContaining('Database alert'),
      ]);
      expect(
        (harness.sendEmail.mock.calls[0][0] as { idempotencyKey: string })
          .idempotencyKey,
      ).toBe(`${FIRING}:retry1`);
      expect(Object.fromEntries(harness.ledger.rows)).toEqual({
        [FIRING]: 'claimed',
        [`${FIRING}:retry1`]: 'sent',
      });

      // Nothing more follows: the occurrence is settled.
      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(harness.sendEmail).toHaveBeenCalledTimes(1);
      expect(harness.ledger.claimCalls).toBe(2);
      expect(jest.getTimerCount()).toBe(0);
    });

    it.each(['before', 'after'] as const)(
      'still sends the firing notice when the alert fires again in the same ten minutes, whether the stalled claim answers %s the second firing',
      async (answersWhen) => {
        harness = await buildHarness();
        jest.spyOn(Logger.prototype, 'error').mockImplementation();
        const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
        const answer = harness.ledger.holdNextClaim();
        const wasDropped = (): boolean =>
          warn.mock.calls.some((call) =>
            String(call[0]).includes('marked stale'),
          );

        alert.raise(harness.monitor);
        await until(() => harness.ledger.claimCalls === 1);
        alert.clear(harness.monitor);
        await settle();
        // The firing claim is given up on, and the recovered email goes ahead.
        await jest.advanceTimersByTimeAsync(180_000);
        await until(() => harness.sendEmail.mock.calls.length === 1);
        expect(subjectsSent()).toEqual([
          expect.stringContaining('Database recovered'),
        ]);

        if (answersWhen === 'before') {
          answer();
          await until(wasDropped);
        }
        // The alert fires again inside the same ten minutes: the same
        // occurrence as the one that was given up on, and the mailbox's last
        // word so far is that it recovered.
        alert.raise(harness.monitor);
        await settle();
        if (answersWhen === 'after') {
          answer();
          await until(wasDropped);
        }

        // The retry of the firing notice. The row the stalled claim may have
        // taken must not turn it into a duplicate that sends nothing.
        await jest.advanceTimersByTimeAsync(20_000);
        await until(() => harness.sendEmail.mock.calls.length === 2);
        expect(subjectsSent()).toEqual([
          expect.stringContaining('Database recovered'),
          expect.stringContaining('Database alert'),
        ]);
        expect(Object.fromEntries(harness.ledger.rows)).toEqual({
          [FIRING]: 'claimed',
          [RESOLVED]: 'sent',
          [`${FIRING}:retry1`]: 'sent',
        });

        await jest.advanceTimersByTimeAsync(3_600_000);
        expect(harness.sendEmail).toHaveBeenCalledTimes(2);
        expect(jest.getTimerCount()).toBe(0);
      },
    );

    it('keeps the next delivery behind a firing email that is still with the mail transport at three minutes', async () => {
      harness = await buildHarness();
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const accept = holdNextSend(harness.sendEmail);
      const markSent = harness.ledger.holdNextSentMark();

      alert.raise(harness.monitor);
      await until(() => harness.sendEmail.mock.calls.length === 1);
      alert.clear(harness.monitor);
      await settle();
      // The deadline passes with the mail in flight. The recovered email must
      // not overtake it, or the mailbox ends on "firing".
      await jest.advanceTimersByTimeAsync(180_000);
      await settle();
      expect(harness.sendEmail).toHaveBeenCalledTimes(1);

      // The transport takes the mail, and the recovered email goes at once,
      // although the ledger has not recorded the first one: only the transport
      // is waited for, and no time has to pass.
      accept();
      await until(() => harness.sendEmail.mock.calls.length === 2);
      expect(subjectsSent()).toEqual([
        expect.stringContaining('Database alert'),
        expect.stringContaining('Database recovered'),
      ]);
      markSent();
      await settle();
      expect(Object.fromEntries(harness.ledger.rows)).toEqual({
        [FIRING]: 'sent',
        [RESOLVED]: 'sent',
      });
      // Nothing was given up on, so no later retry or claim follows.
      expect(error).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(harness.ledger.claimCalls).toBe(2);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('lets the next delivery go ahead once the mail transport has been silent for another 30 seconds, and never sends the alert twice', async () => {
      harness = await buildHarness();
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const accept = holdNextSend(harness.sendEmail);

      alert.raise(harness.monitor);
      await until(() => harness.sendEmail.mock.calls.length === 1);
      alert.clear(harness.monitor);
      await settle();
      await jest.advanceTimersByTimeAsync(180_000);
      await settle();
      expect(harness.sendEmail).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(30_000);
      await until(() => harness.sendEmail.mock.calls.length === 2);
      expect(subjectsSent()).toEqual([
        expect.stringContaining('Database alert'),
        expect.stringContaining('Database recovered'),
      ]);
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('still waiting on the mail transport'),
      );

      // The transport answers at last. The firing mail was sent exactly once,
      // and its occurrence keeps the row it claimed: no retry sends it again.
      accept();
      await settle();
      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(harness.sendEmail).toHaveBeenCalledTimes(2);
      expect(harness.ledger.claimCalls).toBe(2);
      expect(
        Object.keys(Object.fromEntries(harness.ledger.rows)).sort(),
      ).toEqual([FIRING, RESOLVED]);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('does not hold the next delivery for a sent mark that hangs once the transport has taken the mail', async () => {
      harness = await buildHarness();
      jest.spyOn(Logger.prototype, 'error').mockImplementation();
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const markSent = harness.ledger.holdNextSentMark();

      alert.raise(harness.monitor);
      await until(() => harness.sendEmail.mock.calls.length === 1);
      alert.clear(harness.monitor);
      await settle();
      // Exactly at the deadline, with no grace to wait out: the mail is taken,
      // and only the ledger write is outstanding.
      await jest.advanceTimersByTimeAsync(180_000);
      await until(() => harness.sendEmail.mock.calls.length === 2);
      expect(subjectsSent()).toEqual([
        expect.stringContaining('Database alert'),
        expect.stringContaining('Database recovered'),
      ]);

      markSent();
      await settle();
      expect(harness.ledger.rows.get(FIRING)).toBe('sent');
    });

    it('does not retry, or claim again, an alert the transport accepted while the sent mark hangs', async () => {
      harness = await buildHarness();
      jest.spyOn(Logger.prototype, 'error').mockImplementation();
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const markSent = harness.ledger.holdNextSentMark();

      alert.raise(harness.monitor);
      await until(() => harness.sendEmail.mock.calls.length === 1);
      // The alert stays firing, so a retry would find it current. The mail is
      // on its way, so there is nothing to retry: no second claim, and no
      // warning that a claim was found.
      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(harness.ledger.claimCalls).toBe(1);
      expect(harness.sendEmail).toHaveBeenCalledTimes(1);
      expect(
        warn.mock.calls.some((call) =>
          String(call[0]).includes('was already claimed when retried'),
        ),
      ).toBe(false);
      expect(jest.getTimerCount()).toBe(0);

      markSent();
      await settle();
      expect(harness.ledger.rows.get(FIRING)).toBe('sent');
    });

    it('keeps the row of a send the transport refused while the failed mark hangs, so its retry sends nothing more', async () => {
      harness = await buildHarness();
      jest.spyOn(Logger.prototype, 'error').mockImplementation();
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      harness.sendEmail.mockRejectedValueOnce(new Error('refused'));
      const markFailed = harness.ledger.holdNextFailedMark();

      alert.raise(harness.monitor);
      await until(() => harness.sendEmail.mock.calls.length === 1);
      // The refusal may still have been delivered (`network`, `provider_error`),
      // so the retry must find the same row and stop there, not ask for a new
      // one and send again.
      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(harness.sendEmail).toHaveBeenCalledTimes(1);
      expect(harness.ledger.claimLog.map((claim) => claim.key)).toEqual([
        FIRING,
        FIRING,
      ]);
      expect(
        warn.mock.calls.some((call) =>
          String(call[0]).includes('was already claimed when retried'),
        ),
      ).toBe(true);
      expect(jest.getTimerCount()).toBe(0);

      markFailed();
      await settle();
    });
  });

  describe('when the delivery runs on the pool the monitor watches', () => {
    async function buildOnOnePool(
      ledger: PooledLedger,
      pool: OneConnectionPool,
    ): Promise<void> {
      harness = await buildHarness(ledger);
      attachPostgresPoolMonitor(pool as unknown as Pool, harness.monitor);
    }

    it('claims each occurrence once, though its own statements keep raising and clearing the pool alert', async () => {
      const pool = new OneConnectionPool();
      const ledger = new PooledLedger(pool);
      await buildOnOnePool(ledger, pool);

      // Any statement fills a pool of one connection, and so does every claim,
      // lookup and sent mark of the alerts that follow.
      await pool.use();
      await until(() => harness.sendEmail.mock.calls.length >= 1);
      for (let round = 0; round < 5; round += 1) await settle();
      const claimsAtRest = ledger.claimCalls;

      // Without a memory of what it sent, each delivery's own claim raises and
      // clears the alert again, and the next delivery claims again, for ever.
      for (let round = 0; round < 10; round += 1) await settle();
      expect(ledger.claimCalls).toBe(claimsAtRest);
      // The firing and the recovered occurrence of one window, once each.
      expect(claimsAtRest).toBeLessThanOrEqual(2);
      expect(harness.sendEmail.mock.calls.length).toBeLessThanOrEqual(2);
    });

    it('retries a failing claim on the schedule and gives up, instead of looping', async () => {
      jest.useFakeTimers({
        doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
      });
      jest.spyOn(Logger.prototype, 'error').mockImplementation();
      const pool = new OneConnectionPool();
      const ledger = new PooledLedger(pool);
      ledger.failClaims = 999;
      await buildOnOnePool(ledger, pool);

      // A failing claim still runs on the pool, so each try raises and clears
      // the pool alert, and each of those is a new event to deliver.
      const startedAtMs = Date.now();
      await pool.use();
      await until(() => ledger.claimCalls >= 1);
      for (let round = 0; round < 10; round += 1) await settle();
      // The firing and the recovered occurrence have each made their first try
      // and now wait for their timers.
      expect(ledger.claimCalls).toBeLessThanOrEqual(2);
      expect(jest.getTimerCount()).toBeLessThanOrEqual(2);

      // Past the last retry (20 seconds, 90 seconds, 5 minutes).
      for (let step = 0; step < 60; step += 1) {
        await jest.advanceTimersByTimeAsync(10_000);
        await settle();
      }
      // The occurrence the alert ends on (the resolved one) is tried again 20
      // seconds, 90 seconds and 5 minutes after the try before, and then given
      // up. The firing occurrence made its first try only: its retry found
      // that the alert had moved on, and sent nothing.
      expect(
        ledger.claimLog.map((claim) => [
          claim.key.split(':email:')[1],
          claim.atMs - startedAtMs,
        ]),
      ).toEqual([
        ['firing:2026-12-12T10:00Z', 0],
        ['resolved:2026-12-12T10:00Z', 0],
        ['resolved:2026-12-12T10:00Z', 20_000],
        ['resolved:2026-12-12T10:00Z', 110_000],
        ['resolved:2026-12-12T10:00Z', 410_000],
      ]);
      expect(harness.sendEmail).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);

      const claimsAtRest = ledger.claimCalls;
      for (let step = 0; step < 30; step += 1) {
        await jest.advanceTimersByTimeAsync(60_000);
        await settle();
      }
      expect(ledger.claimCalls).toBe(claimsAtRest);
    });
  });

  it('never throws into the monitor when delivery itself rejects', async () => {
    harness = await buildHarness();
    jest
      .spyOn(harness.opsAlerts, 'dispatch')
      .mockRejectedValue(new Error('unexpected'));

    expect(() =>
      harness.monitor.recordComputeRestart({ reason: '57P01' }),
    ).not.toThrow();
    await until(
      () => (harness.opsAlerts.dispatch as jest.Mock).mock.calls.length === 1,
    );
  });

  it('does nothing, and does not fail, when the store is Mongo and there is no monitor', () => {
    const quiet = new PostgresAlertDeliveryService(
      { dispatch: jest.fn() } as unknown as OpsAlertService,
      null,
    );

    expect(() => quiet.onModuleInit()).not.toThrow();
    expect(() => quiet.onModuleDestroy()).not.toThrow();
  });
});
