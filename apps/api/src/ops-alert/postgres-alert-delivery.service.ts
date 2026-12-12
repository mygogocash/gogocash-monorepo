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
 * mail: no delivery starts before the monitor's call has returned, and the
 * deliveries of one alert go out one after another, in the order it changed
 * state. `OpsAlertService.dispatch` never throws either; the catch below is the
 * second guard.
 *
 * A database outage is the one alert that may not get through the first time:
 * the ledger is in that same database, so while it is down `dispatch` cannot
 * claim a row and returns `failed`. A failed alert is tried again, with the same
 * occurrence, after 20 seconds, 90 seconds and 5 minutes, unless the alert has
 * changed state since (the retry would then send news that is out of date). If
 * the database is still down after that, the alert is given up. The backstop
 * that is meant to cover a total outage is the dead-man switch
 * (`ExternalHeartbeatService`): it pages from outside the database when the
 * scheduler stops checking in. It only works where `OPS_HEARTBEAT_PING_URL`
 * reaches the process, and `docs/runbooks/postgres-alerts.md` says where that
 * stands on Cloudflare.
 */
@Injectable()
export class PostgresAlertDeliveryService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PostgresAlertDeliveryService.name);
  private unsubscribe: (() => void) | null = null;
  private readonly retryTimers = new Set<NodeJS.Timeout>();
  private stopped = false;
  /**
   * The newest event this process has been handed for each alert code. A
   * delivery waits for its turn (see `lines`) or on a retry timer, and the alert
   * can change state while it waits: a "firing" email that lands after its own
   * "recovered" email says the opposite of the truth, and nothing later
   * corrects it. So when its turn comes, a delivery of anything but the newest
   * event for its code is dropped.
   */
  private readonly newestSequence = new Map<PostgresAlertCode, number>();
  private sequence = 0;
  /**
   * The tail of the deliveries of each alert code. A delivery waits on the
   * ledger, the admin lookup and the mail transport, so a "firing" delivery
   * that has passed the check above can still be in flight when the "recovered"
   * one behind it starts, and finish after it: the mailbox then ends on
   * "firing" for an alert that has recovered. Deliveries of one code therefore
   * run one after another, and the check runs when a delivery's turn comes, so
   * an event the alert has moved past by then is dropped. A code has no more
   * than one entry, and every step of a delivery has its own timeout (the pool's
   * connect and statement timeouts, the mail transport's), so a turn cannot hold
   * the line forever.
   */
  private readonly lines = new Map<PostgresAlertCode, Promise<void>>();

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
      this.accept(event);
    });

    // An alert that fired before this module started (the pool is used during
    // boot) has no one to tell yet: tell the mailbox about each one still firing.
    const latest = new Map<PostgresAlertCode, PostgresAlertEvent>();
    for (const event of this.monitor.getEvents()) latest.set(event.code, event);
    for (const event of latest.values()) {
      if (event.state === 'firing') this.accept(event);
    }
  }

  onModuleDestroy(): void {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const timer of this.retryTimers) clearTimeout(timer);
    this.retryTimers.clear();
  }

  /** Takes one event from the monitor: it becomes the newest for its code. */
  private accept(event: PostgresAlertEvent): void {
    this.sequence += 1;
    this.newestSequence.set(event.code, this.sequence);
    this.enqueue(event, 0, this.sequence);
  }

  /** Puts one delivery at the end of its code's line (see `lines`). */
  private enqueue(
    event: PostgresAlertEvent,
    retriesDone: number,
    sequence: number,
  ): void {
    const turn = (this.lines.get(event.code) ?? Promise.resolve()).then(() =>
      this.deliver(event, retriesDone, sequence),
    );
    // `deliver` handles its own failures; this keeps the line alive, and says
    // so, if one ever escapes.
    this.lines.set(
      event.code,
      turn.catch((error: unknown) => {
        this.logger.error(
          `Database alert ${event.code} (${event.state}) delivery failed unexpectedly: ${error instanceof Error ? error.name : 'unknown error'}.`,
        );
      }),
    );
  }

  private async deliver(
    event: PostgresAlertEvent,
    retriesDone: number,
    sequence: number,
  ): Promise<void> {
    if (this.stopped) return;
    // The alert has changed state since this event was handed over (it
    // recovered, or fired again): what this event says is out of date.
    if (this.newestSequence.get(event.code) !== sequence) return;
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
      //
      // A retry can only help when the ledger could not be reached, which is
      // what a database outage does: no claim was taken, so the same occurrence
      // can be claimed later. A failure after the claim (the render, the admin
      // lookup, the mail transport) is kept by the ledger on purpose
      // (`ops-alert.service.ts`, invariant 2: at most once per occurrence). The
      // retry then finds the claim and ends as `skipped_duplicate`, without
      // sending, and the `failed` row in `ops_alert_deliveries` is the signal
      // for a manual replay. A retry that ends that way may also mean another
      // process sent it, so the line below says what to check and does not
      // claim a loss.
      if (status === 'skipped_duplicate' && retriesDone > 0) {
        this.logger.warn(
          `Database alert ${event.code} (${event.state}) was already claimed when retried. If no email arrived, an earlier try failed after taking the claim: see its failed row in ops_alert_deliveries. It is not replayed automatically.`,
        );
      }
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
      this.enqueue(event, retriesDone + 1, sequence);
    }, delayMs);
    // A pending retry must not hold a shutting-down process open.
    timer.unref();
    this.retryTimers.add(timer);
  }
}
