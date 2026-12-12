import type pg from 'pg';

import { isRetryableTransactionError, sqlStateOf } from './transaction-retry';

export type PostgresAlertCode =
  | 'pg.connection_errors'
  | 'pg.pool_exhausted'
  | 'pg.slow_statement'
  | 'pg.serialization_retries'
  | 'pg.compute_restart'
  | 'pg.storage_or_cost_budget'
  | 'pg.scheduler_lock_owner';

export type PostgresAlertSeverity = 'warning' | 'critical';
export type PostgresAlertState = 'ok' | 'firing';

export interface PostgresAlertDefinition {
  readonly code: PostgresAlertCode;
  readonly severity: PostgresAlertSeverity;
  readonly owner: string;
  readonly runbookSection: string;
  readonly firingCondition: string;
  readonly recoveryCondition: string;
}

export interface PostgresAlertEvent {
  readonly code: PostgresAlertCode;
  readonly state: 'firing' | 'resolved';
  readonly severity: PostgresAlertSeverity;
  readonly owner: string;
  readonly runbookSection: string;
  readonly message: string;
  readonly timestamp: string;
}

export interface PostgresMonitorOptions {
  connectionErrorThreshold?: number;
  poolWaitingThreshold?: number;
  poolUtilizationThreshold?: number;
  poolUtilizationRecoveryThreshold?: number;
  slowStatementMs?: number;
  slowStatementCountThreshold?: number;
  slowStatementCriticalMs?: number;
  slowStatementRecoveryCount?: number;
  serializationRetryThreshold?: number;
  serializationRecoveryCount?: number;
  computeRestartRecoveryCount?: number;
  storageBudgetPercentThreshold?: number;
  costBudgetPercentThreshold?: number;
  budgetRecoveryPercentThreshold?: number;
  /**
   * Looks at the scheduler lock that must find it wrong, one after another,
   * before `pg.scheduler_lock_owner` fires (default 2). A deploy hands the lock
   * from the old worker to the new one with a gap of a minute or two, and one
   * look can land in it. Clearing never waits.
   */
  schedulerLockAnomalyThreshold?: number;
  onAlert?: (event: PostgresAlertEvent) => void;
  now?: () => Date;
}

export interface PoolLike {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  off?(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(
    event: string,
    listener: (...args: unknown[]) => void,
  ): unknown;
  totalCount?: number;
  idleCount?: number;
  waitingCount?: number;
  options?: { max?: number };
  query?: (...args: unknown[]) => unknown;
  connect?: (...args: unknown[]) => unknown;
  /** `pg-pool` sets `ending` when `end()` starts and `ended` once it is done. */
  ending?: boolean;
  ended?: boolean;
}

const DEFAULT_OPTIONS: Record<
  | 'connectionErrorThreshold'
  | 'poolWaitingThreshold'
  | 'poolUtilizationThreshold'
  | 'poolUtilizationRecoveryThreshold'
  | 'slowStatementMs'
  | 'slowStatementCountThreshold'
  | 'slowStatementCriticalMs'
  | 'slowStatementRecoveryCount'
  | 'serializationRetryThreshold'
  | 'serializationRecoveryCount'
  | 'computeRestartRecoveryCount'
  | 'storageBudgetPercentThreshold'
  | 'costBudgetPercentThreshold'
  | 'budgetRecoveryPercentThreshold'
  | 'schedulerLockAnomalyThreshold',
  number
> = {
  connectionErrorThreshold: 3,
  poolWaitingThreshold: 1,
  poolUtilizationThreshold: 0.9,
  poolUtilizationRecoveryThreshold: 0.75,
  slowStatementMs: 1000,
  slowStatementCountThreshold: 3,
  slowStatementCriticalMs: 5000,
  slowStatementRecoveryCount: 3,
  serializationRetryThreshold: 5,
  serializationRecoveryCount: 5,
  computeRestartRecoveryCount: 2,
  storageBudgetPercentThreshold: 80,
  costBudgetPercentThreshold: 80,
  budgetRecoveryPercentThreshold: 75,
  schedulerLockAnomalyThreshold: 2,
};

const CODE_SHAPE = /^[A-Za-z0-9_]{1,32}$/;
const RESTART_CODES = new Set(['57P01', '57P02', '57P03', 'ECONNRESET']);
/**
 * Failures of the connection itself: the restart signals above plus the Node
 * socket codes for a connection that was refused, timed out, broke or could not
 * be resolved. SQLSTATE class 08 (connection exception) is added by
 * `isConnectionLevelError`. A statement the server refused (`23505`, `40001`)
 * is not one of these.
 */
const CONNECTION_LEVEL_CODES = new Set([
  ...RESTART_CODES,
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
]);
const MAX_ALERT_MESSAGE_LENGTH = 240;
/**
 * `getEvents()` returns the most recent events only. The monitor lives for the
 * whole life of the process and a flapping alert must not grow it without bound.
 */
const MAX_RETAINED_EVENTS = 200;

export const POSTGRES_ALERT_CATALOG: Record<
  PostgresAlertCode,
  PostgresAlertDefinition
> = {
  'pg.connection_errors': {
    code: 'pg.connection_errors',
    severity: 'critical',
    owner: 'backend-platform',
    runbookSection: 'docs/runbooks/postgres-alerts.md#pg-connection-errors',
    firingCondition: 'Pool or client connection errors reach threshold.',
    recoveryCondition: 'A subsequent pool connect succeeds.',
  },
  'pg.pool_exhausted': {
    code: 'pg.pool_exhausted',
    severity: 'critical',
    owner: 'backend-platform',
    runbookSection: 'docs/runbooks/postgres-alerts.md#pg-pool-exhausted',
    firingCondition: 'Waiting clients or pool utilization saturates.',
    recoveryCondition:
      'Waiting count is zero and utilization drops below recovery threshold.',
  },
  'pg.slow_statement': {
    code: 'pg.slow_statement',
    severity: 'warning',
    owner: 'backend-platform',
    runbookSection: 'docs/runbooks/postgres-alerts.md#pg-slow-statement',
    firingCondition: 'Slow statement count or critical latency breached.',
    recoveryCondition:
      'Consecutive healthy statements complete below threshold.',
  },
  'pg.serialization_retries': {
    code: 'pg.serialization_retries',
    severity: 'warning',
    owner: 'backend-platform',
    runbookSection: 'docs/runbooks/postgres-alerts.md#pg-serialization-retries',
    firingCondition: 'Repeated 40001/40P01 retries or retry exhaustion.',
    recoveryCondition: 'Consecutive conflict-free transactions commit.',
  },
  'pg.compute_restart': {
    code: 'pg.compute_restart',
    severity: 'critical',
    owner: 'infra-oncall',
    runbookSection: 'docs/runbooks/postgres-alerts.md#pg-compute-restart',
    firingCondition: 'Compute restart or admin shutdown signal observed.',
    recoveryCondition: 'Consecutive healthy pool connects succeed.',
  },
  'pg.storage_or_cost_budget': {
    code: 'pg.storage_or_cost_budget',
    severity: 'warning',
    owner: 'infra-billing',
    runbookSection:
      'docs/runbooks/postgres-alerts.md#pg-storage-or-cost-budget',
    firingCondition:
      'Storage quota or Neon monthly cost budget crosses threshold.',
    recoveryCondition:
      'Both storage and cost budget utilization drop below recovery threshold.',
  },
  'pg.scheduler_lock_owner': {
    code: 'pg.scheduler_lock_owner',
    severity: 'critical',
    owner: 'ops-oncall',
    runbookSection: 'docs/runbooks/postgres-alerts.md#pg-scheduler-lock-owner',
    firingCondition:
      'Scheduler lock missing, expired, or held by an unexpected owner.',
    recoveryCondition:
      'Expected active owner holds a valid non-expired lock lease.',
  },
};

/**
 * Strips URIs, query params, SQL statements/literals, hostnames/IPs, emails,
 * phones, UUIDs, and 24-hex ObjectIds so alert text never leaks PII or query data.
 */
export function sanitizeAlertMessage(raw: unknown): string {
  const text = typeof raw === 'string' ? raw : '';
  if (!text.trim()) return 'postgres monitor alert';

  const scrubbed = text
    .replace(
      /\b(?:postgres(?:ql)?|mongodb(?:\+srv)?|rediss?|https?):\/\/[^\s,;)"']+/gi,
      '[redacted-uri]',
    )
    .replace(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
      '[redacted-id]',
    )
    .replace(/\b[0-9a-f]{16,}\b/gi, '[redacted-id]')
    .replace(
      /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
      '[redacted-email]',
    )
    .replace(
      /(?:\+\d[\d\s().-]{7,16}\d|\b0\d{8,10}\b|\b\d{3}[-.\s]\d{3,4}[-.\s]\d{4}\b)/g,
      '[redacted-phone]',
    )
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '[redacted-host]')
    .replace(
      /\b(?:[a-z0-9-]+\.)+(?:neon\.tech|railway\.app|amazonaws\.com|internal|local|com|net|org|io|dev|co)(?::\d+)?\b/gi,
      '[redacted-host]',
    )
    .replace(/'[^']*'|"[^"]*"/g, '[redacted-literal]')
    .replace(
      /\b(?:SELECT|INSERT|UPDATE|DELETE|WHERE|VALUES|RETURNING|FROM|INTO)\b[^|;\n]*/gi,
      '[redacted-sql]',
    )
    .replace(/\?[^\s,;)"']+/g, '[redacted-query]')
    .replace(/\b[a-zA-Z_][a-zA-Z0-9_]*=(?:[^\s,;)]+)/g, '[redacted-param]')
    .replace(/\$\d+\b/g, '[redacted-param]')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!scrubbed) return 'postgres monitor alert';
  return scrubbed.length > MAX_ALERT_MESSAGE_LENGTH
    ? scrubbed.slice(0, MAX_ALERT_MESSAGE_LENGTH).trim()
    : scrubbed;
}

function safeErrorCode(error: unknown): string | undefined {
  const state = sqlStateOf(error);
  if (state) return state;
  if (typeof error !== 'object' || error === null) return undefined;
  const raw = (error as { code?: unknown }).code;
  return typeof raw === 'string' && CODE_SHAPE.test(raw) ? raw : undefined;
}

/**
 * True when the connection failed, not the statement: a restart signal, a
 * refused or timed-out socket, or SQLSTATE class 08. A driver error that
 * carries no code at all cannot be told apart and is not counted here.
 */
function isConnectionLevelError(error: unknown): boolean {
  const code = safeErrorCode(error);
  if (code === undefined) return false;
  return CONNECTION_LEVEL_CODES.has(code) || code.startsWith('08');
}

/**
 * A bare `COMMIT`, as a string or a `{ text }` query config. Anything that only
 * mentions the word (`SELECT 'commit'`, a trailing comment) is not one. No
 * regular expression, so the check stays linear in the statement length.
 */
function isBareCommit(request: unknown): boolean {
  const text =
    typeof request === 'string'
      ? request
      : typeof request === 'object' && request !== null
        ? (request as { text?: unknown }).text
        : undefined;
  if (typeof text !== 'string') return false;
  const trimmed = text.trim();
  const statement = trimmed.endsWith(';') ? trimmed.slice(0, -1) : trimmed;
  return statement.trim().toLowerCase() === 'commit';
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/**
 * The monitor sits on every statement the API runs. A defect in it must never
 * fail one, so the observation is run here and its failure is dropped.
 */
function safely(observe: () => void): void {
  try {
    observe();
  } catch {
    // Observation only: the outcome of the query is not the monitor's to change.
  }
}

function clampPercent(
  directPercent: number | undefined,
  used: number | undefined,
  limit: number | undefined,
): number | undefined {
  if (typeof directPercent === 'number' && Number.isFinite(directPercent)) {
    return Math.max(0, directPercent);
  }
  if (
    typeof used === 'number' &&
    typeof limit === 'number' &&
    Number.isFinite(used) &&
    Number.isFinite(limit) &&
    limit > 0
  ) {
    return Math.max(0, (used / limit) * 100);
  }
  return undefined;
}

/**
 * Stateful evaluator for all seven Stage 3 (#6431) Postgres and Neon alerts.
 * Tracks `ok` <-> `firing` transitions and suppresses duplicate firing events.
 */
export class PostgresAlertMonitor {
  private readonly options: typeof DEFAULT_OPTIONS;
  private readonly onAlert?: (event: PostgresAlertEvent) => void;
  private readonly now: () => Date;

  private readonly states = new Map<PostgresAlertCode, PostgresAlertState>();
  private readonly events: PostgresAlertEvent[] = [];
  private readonly listeners = new Set<(event: PostgresAlertEvent) => void>();
  private hookFailures = 0;

  private connectionErrors = 0;
  private consecutiveHealthyConnects = 0;
  private slowStatementStreak = 0;
  private healthyStatementStreak = 0;
  private serializationRetryCount = 0;
  private cleanCommitStreak = 0;
  private computeRestarts = 0;
  private poolWaitingCount = 0;
  private poolUtilizationPct = 0;
  private storagePct = 0;
  private costBudgetPct = 0;
  /** Set once a storage or cost figure has been given, so the text names only those. */
  private storageFed = false;
  private costFed = false;
  private schedulerLockHealthy = 1;
  private schedulerLockAnomalyStreak = 0;

  constructor(options: PostgresMonitorOptions = {}) {
    this.options = {
      connectionErrorThreshold:
        options.connectionErrorThreshold ??
        DEFAULT_OPTIONS.connectionErrorThreshold,
      poolWaitingThreshold:
        options.poolWaitingThreshold ?? DEFAULT_OPTIONS.poolWaitingThreshold,
      poolUtilizationThreshold:
        options.poolUtilizationThreshold ??
        DEFAULT_OPTIONS.poolUtilizationThreshold,
      poolUtilizationRecoveryThreshold:
        options.poolUtilizationRecoveryThreshold ??
        DEFAULT_OPTIONS.poolUtilizationRecoveryThreshold,
      slowStatementMs:
        options.slowStatementMs ?? DEFAULT_OPTIONS.slowStatementMs,
      slowStatementCountThreshold:
        options.slowStatementCountThreshold ??
        DEFAULT_OPTIONS.slowStatementCountThreshold,
      slowStatementCriticalMs:
        options.slowStatementCriticalMs ??
        DEFAULT_OPTIONS.slowStatementCriticalMs,
      slowStatementRecoveryCount:
        options.slowStatementRecoveryCount ??
        DEFAULT_OPTIONS.slowStatementRecoveryCount,
      serializationRetryThreshold:
        options.serializationRetryThreshold ??
        DEFAULT_OPTIONS.serializationRetryThreshold,
      serializationRecoveryCount:
        options.serializationRecoveryCount ??
        DEFAULT_OPTIONS.serializationRecoveryCount,
      computeRestartRecoveryCount:
        options.computeRestartRecoveryCount ??
        DEFAULT_OPTIONS.computeRestartRecoveryCount,
      storageBudgetPercentThreshold:
        options.storageBudgetPercentThreshold ??
        DEFAULT_OPTIONS.storageBudgetPercentThreshold,
      costBudgetPercentThreshold:
        options.costBudgetPercentThreshold ??
        DEFAULT_OPTIONS.costBudgetPercentThreshold,
      budgetRecoveryPercentThreshold:
        options.budgetRecoveryPercentThreshold ??
        DEFAULT_OPTIONS.budgetRecoveryPercentThreshold,
      schedulerLockAnomalyThreshold:
        options.schedulerLockAnomalyThreshold ??
        DEFAULT_OPTIONS.schedulerLockAnomalyThreshold,
    };
    this.onAlert = options.onAlert;
    this.now = options.now ?? (() => new Date());

    for (const code of Object.keys(
      POSTGRES_ALERT_CATALOG,
    ) as PostgresAlertCode[]) {
      this.states.set(code, 'ok');
    }
  }

  nowMs(): number {
    return this.now().getTime();
  }

  getState(code: PostgresAlertCode): PostgresAlertState {
    return this.states.get(code) ?? 'ok';
  }

  /** The most recent events (at most `MAX_RETAINED_EVENTS`), oldest first. */
  getEvents(): readonly PostgresAlertEvent[] {
    return [...this.events];
  }

  /**
   * Receives every state change after `options.onAlert`. Returns the function
   * that removes the listener. A listener that throws is counted and skipped:
   * it never reaches the statement that caused the event.
   */
  subscribe(listener: (event: PostgresAlertEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getMetrics(): Record<string, number> {
    return {
      hookFailures: this.hookFailures,
      connectionErrors: this.connectionErrors,
      poolWaitingCount: this.poolWaitingCount,
      poolUtilizationPercent: Math.round(this.poolUtilizationPct),
      slowStatementStreak: this.slowStatementStreak,
      serializationRetryCount: this.serializationRetryCount,
      computeRestarts: this.computeRestarts,
      storagePercent: Math.round(this.storagePct),
      costBudgetPercent: Math.round(this.costBudgetPct),
      schedulerLockHealthy: this.schedulerLockHealthy,
    };
  }

  private transition(
    code: PostgresAlertCode,
    target: PostgresAlertState,
    rawMessage: string,
  ): PostgresAlertEvent | null {
    const current = this.getState(code);
    if (current === target) return null;

    this.states.set(code, target);
    const def = POSTGRES_ALERT_CATALOG[code];
    const event: PostgresAlertEvent = {
      code,
      state: target === 'firing' ? 'firing' : 'resolved',
      severity: def.severity,
      owner: def.owner,
      runbookSection: def.runbookSection,
      message: sanitizeAlertMessage(rawMessage),
      timestamp: this.now().toISOString(),
    };
    this.events.push(event);
    if (this.events.length > MAX_RETAINED_EVENTS) {
      this.events.splice(0, this.events.length - MAX_RETAINED_EVENTS);
    }
    this.notify(event);
    return event;
  }

  /**
   * Runs inside the statement and connect paths of the pool. A hook that throws,
   * or returns a promise that rejects, must neither fail the query that raised
   * the event nor stop the hooks after it.
   */
  private notify(event: PostgresAlertEvent): void {
    const hooks = this.onAlert
      ? [this.onAlert, ...this.listeners]
      : [...this.listeners];
    for (const hook of hooks) {
      try {
        const returned: unknown = hook(event);
        if (isThenable(returned)) {
          returned.then(undefined, () => {
            this.hookFailures += 1;
          });
        }
      } catch {
        this.hookFailures += 1;
      }
    }
  }

  recordConnectionError(error?: unknown): PostgresAlertEvent | null {
    this.connectionErrors += 1;
    this.consecutiveHealthyConnects = 0;
    const code = safeErrorCode(error);
    if (this.connectionErrors >= this.options.connectionErrorThreshold) {
      return this.transition(
        'pg.connection_errors',
        'firing',
        `Postgres connection errors reached ${this.connectionErrors}${code ? ` (code ${code})` : ''}.`,
      );
    }
    return null;
  }

  recordConnectionSuccess(): readonly PostgresAlertEvent[] {
    const emitted: PostgresAlertEvent[] = [];
    this.connectionErrors = 0;
    this.consecutiveHealthyConnects += 1;

    const connResolved = this.transition(
      'pg.connection_errors',
      'ok',
      'Postgres connection recovered after healthy connect.',
    );
    if (connResolved) emitted.push(connResolved);

    if (
      this.consecutiveHealthyConnects >=
      this.options.computeRestartRecoveryCount
    ) {
      const restartResolved = this.transition(
        'pg.compute_restart',
        'ok',
        `Postgres compute healthy across ${this.consecutiveHealthyConnects} consecutive connects.`,
      );
      if (restartResolved) emitted.push(restartResolved);
    }
    return emitted;
  }

  recordPoolStats(stats: {
    totalCount: number;
    idleCount: number;
    waitingCount: number;
    max: number;
  }): PostgresAlertEvent | null {
    const max = Math.max(1, stats.max);
    const active = Math.max(0, stats.totalCount - stats.idleCount);
    const utilization = active / max;
    this.poolWaitingCount = Math.max(0, stats.waitingCount);
    this.poolUtilizationPct = utilization * 100;

    if (
      stats.waitingCount >= this.options.poolWaitingThreshold ||
      utilization >= this.options.poolUtilizationThreshold
    ) {
      return this.transition(
        'pg.pool_exhausted',
        'firing',
        `Postgres pool saturated: ${stats.waitingCount} waiting, utilization ${Math.round(this.poolUtilizationPct)}%.`,
      );
    }

    if (
      stats.waitingCount === 0 &&
      utilization < this.options.poolUtilizationRecoveryThreshold
    ) {
      return this.transition(
        'pg.pool_exhausted',
        'ok',
        `Postgres pool recovered: 0 waiting, utilization ${Math.round(this.poolUtilizationPct)}%.`,
      );
    }
    return null;
  }

  recordStatement(
    durationMs: number,
    error?: unknown,
  ): readonly PostgresAlertEvent[] {
    const emitted: PostgresAlertEvent[] = [];
    const safeDuration = Math.max(0, Math.round(durationMs));

    if (safeDuration >= this.options.slowStatementMs) {
      this.slowStatementStreak += 1;
      this.healthyStatementStreak = 0;
      if (
        safeDuration >= this.options.slowStatementCriticalMs ||
        this.slowStatementStreak >= this.options.slowStatementCountThreshold
      ) {
        const fired = this.transition(
          'pg.slow_statement',
          'firing',
          `Postgres slow statement observed (${safeDuration}ms, streak ${this.slowStatementStreak}).`,
        );
        if (fired) emitted.push(fired);
      }
    } else {
      this.healthyStatementStreak += 1;
      this.slowStatementStreak = 0;
      if (
        this.healthyStatementStreak >= this.options.slowStatementRecoveryCount
      ) {
        const resolved = this.transition(
          'pg.slow_statement',
          'ok',
          `Postgres statement latency recovered across ${this.healthyStatementStreak} statements.`,
        );
        if (resolved) emitted.push(resolved);
      }
    }

    if (error !== undefined) {
      const code = safeErrorCode(error);
      if (code && RESTART_CODES.has(code)) {
        const restart = this.recordComputeRestart({ reason: code });
        if (restart) emitted.push(restart);
      }
      if (isRetryableTransactionError(error)) {
        const retry = this.recordSerializationRetry({ error });
        if (retry) emitted.push(retry);
      }
    }

    return emitted;
  }

  recordSerializationRetry(options: {
    sqlState?: string;
    error?: unknown;
    exhausted?: boolean;
  }): PostgresAlertEvent | null {
    this.serializationRetryCount += 1;
    this.cleanCommitStreak = 0;

    const state =
      options.sqlState && CODE_SHAPE.test(options.sqlState)
        ? options.sqlState
        : safeErrorCode(options.error);

    if (
      options.exhausted ||
      this.serializationRetryCount >= this.options.serializationRetryThreshold
    ) {
      return this.transition(
        'pg.serialization_retries',
        'firing',
        `Postgres transaction retries at ${this.serializationRetryCount}${state ? ` (code ${state})` : ''}${options.exhausted ? ' (exhausted)' : ''}.`,
      );
    }
    return null;
  }

  recordTransactionCommit(): PostgresAlertEvent | null {
    this.cleanCommitStreak += 1;
    if (this.cleanCommitStreak >= this.options.serializationRecoveryCount) {
      this.serializationRetryCount = 0;
      return this.transition(
        'pg.serialization_retries',
        'ok',
        `Postgres transactions committed cleanly across ${this.cleanCommitStreak} runs.`,
      );
    }
    return null;
  }

  recordComputeRestart(signal?: {
    reason?: string;
    generation?: number;
  }): PostgresAlertEvent | null {
    this.computeRestarts += 1;
    this.consecutiveHealthyConnects = 0;
    const reason =
      signal?.reason && CODE_SHAPE.test(signal.reason)
        ? signal.reason
        : 'restart';
    const generationSuffix =
      typeof signal?.generation === 'number' &&
      Number.isFinite(signal.generation)
        ? ` generation ${Math.round(signal.generation)}`
        : '';
    return this.transition(
      'pg.compute_restart',
      'firing',
      `Postgres compute restart detected (${reason}${generationSuffix}).`,
    );
  }

  recordBudgetStatus(status: {
    storageUsedBytes?: number;
    storageQuotaBytes?: number;
    storagePercent?: number;
    costUsd?: number;
    costBudgetUsd?: number;
    costBudgetPercent?: number;
  }): PostgresAlertEvent | null {
    const storagePct = clampPercent(
      status.storagePercent,
      status.storageUsedBytes,
      status.storageQuotaBytes,
    );
    const costPct = clampPercent(
      status.costBudgetPercent,
      status.costUsd,
      status.costBudgetUsd,
    );

    if (storagePct !== undefined) {
      this.storagePct = storagePct;
      this.storageFed = true;
    }
    if (costPct !== undefined) {
      this.costBudgetPct = costPct;
      this.costFed = true;
    }

    const storageBreach =
      this.storagePct >= this.options.storageBudgetPercentThreshold;
    const costBreach =
      this.costBudgetPct >= this.options.costBudgetPercentThreshold;

    if (storageBreach || costBreach) {
      const reasons: string[] = [];
      if (storageBreach)
        reasons.push(`storage ${Math.round(this.storagePct)}% of its limit`);
      if (costBreach)
        reasons.push(`cost ${Math.round(this.costBudgetPct)}% of its budget`);
      return this.transition(
        'pg.storage_or_cost_budget',
        'firing',
        `Database budget threshold exceeded (${reasons.join(', ')}).`,
      );
    }

    if (
      this.storagePct < this.options.budgetRecoveryPercentThreshold &&
      this.costBudgetPct < this.options.budgetRecoveryPercentThreshold
    ) {
      // Only what was fed is named: a figure nobody has given would read as 0%.
      // An alert that fired has a fed figure behind it, so `back` is never empty.
      const back: string[] = [];
      if (this.storageFed)
        back.push(`storage (${Math.round(this.storagePct)}%)`);
      if (this.costFed) back.push(`cost (${Math.round(this.costBudgetPct)}%)`);
      return this.transition(
        'pg.storage_or_cost_budget',
        'ok',
        `Database ${back.join(' and ')} back within budget.`,
      );
    }
    return null;
  }

  recordSchedulerLockStatus(status: {
    expectedOwner: string;
    actualOwner: string | null;
    expired: boolean;
  }): PostgresAlertEvent | null {
    const missing = status.actualOwner === null || status.actualOwner === '';
    const ownerMismatch =
      !missing && status.actualOwner !== status.expectedOwner;

    if (missing || status.expired || ownerMismatch) {
      // The metric follows the latest look. The alert waits for the anomaly to
      // be seen on consecutive looks (`schedulerLockAnomalyThreshold`).
      this.schedulerLockHealthy = 0;
      this.schedulerLockAnomalyStreak += 1;
      if (
        this.schedulerLockAnomalyStreak <
        this.options.schedulerLockAnomalyThreshold
      ) {
        return null;
      }
      const reason = missing
        ? 'missing owner'
        : status.expired
          ? 'lease expired'
          : 'unexpected owner';
      return this.transition(
        'pg.scheduler_lock_owner',
        'firing',
        `Scheduler lock anomaly detected: ${reason}.`,
      );
    }

    this.schedulerLockHealthy = 1;
    this.schedulerLockAnomalyStreak = 0;
    return this.transition(
      'pg.scheduler_lock_owner',
      'ok',
      'Scheduler lock lease verified with expected active owner.',
    );
  }
}

/**
 * Non-invasive hook onto an existing `pg.Pool` (never modifies `postgres-pool.ts`).
 *
 * What it watches, and where (#6431):
 * - Statements are timed on the client, not on the pool. `pool.query` is only a
 *   `connect()` followed by `client.query()`, and every transaction in this API
 *   runs on a client taken with `pool.connect()` (`pg-sql.ts`,
 *   `transaction.postgres.adapter.ts`, the lease and rate-limit stores), so a
 *   wrapper on `pool.query` alone never sees one. Each physical client is
 *   wrapped once, when the pool announces it with `connect`, or when it is first
 *   handed out. `pool.query` is then left alone: wrapping both would time every
 *   `pool.query` statement twice. A pool with no `connect()` (a test stand-in)
 *   keeps the `pool.query` wrapper.
 * - A `pool.connect()` that is refused is a connection error. The pool emits no
 *   `error` event for it: that event is for idle clients only. A refusal while
 *   the pool is ending is shutdown, not an outage, and is not counted.
 * - A statement that fails on the connection (a restart signal, a refused or
 *   reset socket, SQLSTATE class 08) is a connection error as well. A statement
 *   the server refused (`23505`, `40001`) is not.
 * - A `COMMIT` that succeeds is a clean transaction, which is what lets
 *   `pg.serialization_retries` clear. Nothing else calls `recordTransactionCommit`.
 *
 * Every call into the monitor is wrapped so that it cannot fail a query.
 * Returns a detach callback that removes the listeners and restores every
 * method it replaced, including `query` on each client it wrapped.
 */
export function attachPostgresPoolMonitor(
  pool: pg.Pool | PoolLike,
  monitor: PostgresAlertMonitor,
): () => void {
  const target = pool as PoolLike;
  let attached = true;

  const publishPoolStats = () => {
    const totalCount =
      typeof target.totalCount === 'number' ? target.totalCount : 0;
    const idleCount =
      typeof target.idleCount === 'number' ? target.idleCount : 0;
    const waitingCount =
      typeof target.waitingCount === 'number' ? target.waitingCount : 0;
    const max =
      typeof target.options?.max === 'number' && target.options.max > 0
        ? target.options.max
        : Math.max(1, totalCount);
    monitor.recordPoolStats({ totalCount, idleCount, waitingCount, max });
  };

  const statementSucceeded = (startedMs: number, request: unknown) => {
    if (!attached) return;
    safely(() => {
      monitor.recordStatement(monitor.nowMs() - startedMs);
      if (isBareCommit(request)) monitor.recordTransactionCommit();
    });
  };

  const statementFailed = (startedMs: number, error: unknown) => {
    if (!attached) return;
    safely(() => {
      monitor.recordStatement(monitor.nowMs() - startedMs, error);
      if (isConnectionLevelError(error)) monitor.recordConnectionError(error);
    });
  };

  /** Times one call of `original`, in callback form or promise form. */
  const timeStatement = (
    original: (...args: unknown[]) => unknown,
    self: unknown,
    args: unknown[],
  ): unknown => {
    const startedMs = monitor.nowMs();
    const last = args[args.length - 1];
    if (typeof last === 'function') {
      const callback = last as (...cbArgs: unknown[]) => unknown;
      return original.apply(self, [
        ...args.slice(0, -1),
        (error: unknown, ...rest: unknown[]) => {
          if (error === null || error === undefined) {
            statementSucceeded(startedMs, args[0]);
          } else {
            statementFailed(startedMs, error);
          }
          return callback(error, ...rest);
        },
      ]);
    }

    let result: unknown;
    try {
      result = original.apply(self, args);
    } catch (error) {
      statementFailed(startedMs, error);
      throw error;
    }
    // A submittable (a cursor or a stream) comes back as itself: pass it on.
    if (!isThenable(result)) return result;
    return result.then(
      (value) => {
        statementSucceeded(startedMs, args[0]);
        return value;
      },
      (error: unknown) => {
        statementFailed(startedMs, error);
        throw error;
      },
    );
  };

  const wrappedClients = new Map<
    object,
    { descriptor: PropertyDescriptor | undefined }
  >();

  /** Wraps `client.query` once. Safe to call for every connect and checkout. */
  const instrumentClient = (candidate: unknown) => {
    if (!attached || typeof candidate !== 'object' || candidate === null) {
      return;
    }
    const client = candidate as { query?: (...args: unknown[]) => unknown };
    if (wrappedClients.has(client) || typeof client.query !== 'function') {
      return;
    }
    const original = client.query;
    safely(() => {
      const descriptor = Object.getOwnPropertyDescriptor(client, 'query');
      Object.defineProperty(client, 'query', {
        value: function monitoredClientQuery(
          this: unknown,
          ...args: unknown[]
        ): unknown {
          return attached
            ? timeStatement(original, this, args)
            : original.apply(this, args);
        },
        configurable: true,
        writable: true,
        enumerable: descriptor?.enumerable ?? false,
      });
      wrappedClients.set(client, { descriptor });
    });
  };

  const connectRefused = (error: unknown) => {
    if (!attached || target.ending === true || target.ended === true) return;
    safely(() => monitor.recordConnectionError(error));
  };

  const onError = (error: unknown) => {
    safely(() => {
      monitor.recordConnectionError(error);
      const code = safeErrorCode(error);
      if (code && RESTART_CODES.has(code)) {
        monitor.recordComputeRestart({ reason: code });
      }
      if (isRetryableTransactionError(error)) {
        monitor.recordSerializationRetry({ error });
      }
    });
  };

  const onConnect = (client?: unknown) => {
    instrumentClient(client);
    safely(() => {
      monitor.recordConnectionSuccess();
      publishPoolStats();
    });
  };

  const onPoolChange = () => {
    safely(publishPoolStats);
  };

  /**
   * pg-pool emits `release` before it puts the client back on its idle list, so
   * counting the pool inside the listener sees that client as still checked
   * out: a pool of one would stay saturated after its only client came back.
   * The sample is taken when the call that released the client has finished. A
   * sample still waiting when the monitor is detached is dropped.
   */
  const onRelease = () => {
    queueMicrotask(() => {
      if (attached) onPoolChange();
    });
  };

  const onRemove = (client?: unknown) => {
    // The client is gone for good: forget it, and no restore is needed.
    if (typeof client === 'object' && client !== null) {
      wrappedClients.delete(client);
    }
    onPoolChange();
  };

  target.on('error', onError);
  target.on('connect', onConnect);
  target.on('acquire', onPoolChange);
  target.on('release', onRelease);
  target.on('remove', onRemove);

  const hadOwnConnect = Object.prototype.hasOwnProperty.call(target, 'connect');
  const originalConnect =
    typeof target.connect === 'function' ? target.connect : undefined;

  if (originalConnect) {
    target.connect = function monitoredConnect(
      this: unknown,
      ...args: unknown[]
    ): unknown {
      const last = args[args.length - 1];
      if (typeof last === 'function') {
        const callback = last as (...cbArgs: unknown[]) => unknown;
        return originalConnect.apply(this, [
          ...args.slice(0, -1),
          (error: unknown, client?: unknown, ...rest: unknown[]) => {
            if (error) connectRefused(error);
            else instrumentClient(client);
            return callback(error, client, ...rest);
          },
        ]);
      }
      const result = originalConnect.apply(this, args);
      if (!isThenable(result)) return result;
      return result.then(
        (client) => {
          instrumentClient(client);
          return client;
        },
        (error: unknown) => {
          connectRefused(error);
          throw error;
        },
      );
    };
  }

  // Only a pool that cannot hand out clients is timed at the pool.
  const hadOwnQuery = Object.prototype.hasOwnProperty.call(target, 'query');
  const originalQuery =
    !originalConnect && typeof target.query === 'function'
      ? target.query
      : undefined;

  if (originalQuery) {
    target.query = function monitoredQuery(
      this: unknown,
      ...args: unknown[]
    ): unknown {
      return attached
        ? timeStatement(originalQuery, this, args)
        : originalQuery.apply(this, args);
    };
  }

  return () => {
    if (!attached) return;
    attached = false;

    const remove = (event: string, listener: (...args: unknown[]) => void) => {
      if (typeof target.off === 'function') {
        target.off(event, listener);
      } else if (typeof target.removeListener === 'function') {
        target.removeListener(event, listener);
      }
    };
    remove('error', onError);
    remove('connect', onConnect);
    remove('acquire', onPoolChange);
    remove('release', onRelease);
    remove('remove', onRemove);

    if (originalConnect) {
      if (hadOwnConnect) {
        target.connect = originalConnect;
      } else {
        delete target.connect;
      }
    }
    if (originalQuery) {
      if (hadOwnQuery) {
        target.query = originalQuery;
      } else {
        delete target.query;
      }
    }
    for (const [client, { descriptor }] of wrappedClients) {
      if (descriptor) {
        Object.defineProperty(client, 'query', descriptor);
      } else {
        delete (client as { query?: unknown }).query;
      }
    }
    wrappedClients.clear();
  };
}
