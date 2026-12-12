import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';

import { POSTGRES_ALERT_MONITOR } from 'src/data-access/data-access.module';
import {
  PostgresAlertMonitor,
  type PostgresAlertCode,
  type PostgresAlertEvent,
} from 'src/data-access/postgres/postgres-monitor';

import type { OpsAlertVars } from './ops-alert-event.catalog';
import { OpsAlertService } from './ops-alert.service';

/**
 * Alerts that move in the same ten minutes share one occurrence, whichever
 * process saw them and however often the alert flapped. The ledger then lets
 * one email through per code and state in each window (`ops-alert.service.ts`,
 * invariant 2), which is also what keeps a flapping alert from flooding the
 * mailbox.
 */
const BUCKET_MS = 10 * 60 * 1000;

/**
 * How long to wait before each retry of an alert the ledger could not take:
 * 20 seconds, 90 seconds, then 5 minutes. After the third retry the alert is
 * dropped rather than sent hours late.
 */
const RETRY_DELAYS_MS: readonly number[] = [20_000, 90_000, 300_000];

/** `2026-12-12T10:07:31.000Z` -> `2026-12-12T10:00Z`. */
function bucketStartOf(timestamp: string): string {
  const parsed = Date.parse(timestamp);
  const at = Number.isNaN(parsed) ? Date.now() : parsed;
  return new Date(Math.floor(at / BUCKET_MS) * BUCKET_MS)
    .toISOString()
    .replace(/:\d{2}\.\d{3}Z$/, 'Z');
}

/**
 * Sends the Postgres monitor's alerts (#6431) through `OpsAlertService`, so they
 * use the same mailbox, ledger and dead-man switch as every other ops alert.
 *
 * It lives here and not in `DataAccessModule` because `OpsAlertModule` imports
 * that module. The monitor knows nothing about email: this class subscribes to
 * it and turns each state change into one `dispatch`.
 *
 * Delivery is fire and forget. The monitor reports from inside the pool's
 * connect and statement paths, so nothing here may throw into it or wait for
 * mail. `OpsAlertService.dispatch` never throws either; the catch below is the
 * second guard.
 *
 * A database outage is the one alert that may not get through the first time:
 * the ledger is in that same database, so while it is down `dispatch` cannot
 * claim a row and returns `failed`. A failed alert is tried again, with the same
 * occurrence, after 20 seconds, 90 seconds and 5 minutes. If the database is
 * still down after that, the alert is given up. The backstop that is meant to
 * cover a total outage is the dead-man switch (`ExternalHeartbeatService`): it
 * pages from outside the database when the scheduler stops checking in. It
 * only works where `OPS_HEARTBEAT_PING_URL` reaches the process, and
 * `docs/runbooks/postgres-alerts.md` says where that stands on Cloudflare.
 */
@Injectable()
export class PostgresAlertDeliveryService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PostgresAlertDeliveryService.name);
  private unsubscribe: (() => void) | null = null;
  private readonly retryTimers = new Set<NodeJS.Timeout>();
  private stopped = false;

  constructor(
    private readonly opsAlerts: OpsAlertService,
    /** Null while the store is Mongo, or for a pool stand-in in a spec. */
    @Optional()
    @Inject(POSTGRES_ALERT_MONITOR)
    private readonly monitor: PostgresAlertMonitor | null = null,
  ) {}

  onModuleInit(): void {
    if (!this.monitor || this.unsubscribe) return;
    this.stopped = false;
    this.unsubscribe = this.monitor.subscribe((event) => {
      void this.deliver(event, 0);
    });

    // An alert that fired before this module started (the pool is used during
    // boot) has no one to tell yet: tell the mailbox about each one still firing.
    const latest = new Map<PostgresAlertCode, PostgresAlertEvent>();
    for (const event of this.monitor.getEvents()) latest.set(event.code, event);
    for (const event of latest.values()) {
      if (event.state === 'firing') void this.deliver(event, 0);
    }
  }

  onModuleDestroy(): void {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const timer of this.retryTimers) clearTimeout(timer);
    this.retryTimers.clear();
  }

  private async deliver(
    event: PostgresAlertEvent,
    retriesDone: number,
  ): Promise<void> {
    if (this.stopped) return;
    let delivered = true;
    try {
      const vars: OpsAlertVars = {
        pgState: event.state,
        pgSeverity: event.severity,
        pgOwner: event.owner,
        pgRunbook: event.runbookSection,
        pgDetail: event.message,
        occurredAt: event.timestamp,
      };
      const { status } = await this.opsAlerts.dispatch({
        event: event.code,
        occurrenceId: `${event.state}:${bucketStartOf(event.timestamp)}`,
        vars,
      });
      // Only `failed` is worth another try: `sent`, `skipped_duplicate` (another
      // process or an earlier try has it) and `skipped_not_configured` (no ops
      // mailbox) all end here.
      delivered = status !== 'failed';
    } catch {
      delivered = false;
    }
    if (delivered) return;

    const delayMs = RETRY_DELAYS_MS[retriesDone];
    if (delayMs === undefined) {
      this.logger.error(
        `Database alert ${event.code} (${event.state}) was not delivered after ${retriesDone} retries.`,
      );
      return;
    }
    const timer = setTimeout(() => {
      this.retryTimers.delete(timer);
      void this.deliver(event, retriesDone + 1);
    }, delayMs);
    // A pending retry must not hold a shutting-down process open.
    timer.unref();
    this.retryTimers.add(timer);
  }
}
