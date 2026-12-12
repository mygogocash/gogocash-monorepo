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
import {
  OpsAlertService,
  type OpsAlertSendPhase,
  type OpsAlertStatus,
} from './ops-alert.service';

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

/**
 * The longest one dispatch may hold its code's line. A healthy one takes well
 * under two minutes even on a slow database: the ledger claim, the admin
 * lookup and the sent mark can each wait out the 15 second statement timeout,
 * and the mail transport gives up after about ten seconds. Three minutes only
 * ever cuts one that is stuck.
 */
const TURN_DEADLINE_MS = 3 * 60 * 1000;

/**
 * How much longer a dispatch whose mail is already with the transport may hold
 * the line once `TURN_DEADLINE_MS` has passed. The transport answers within
 * about ten seconds on its own (`EmailService` bounds a whole send), so this
 * only ever cuts a transport that is stuck. Cutting a send short is worse than
 * waiting for it: the next alert's mail could then land first.
 */
const SEND_GRACE_MS = 30 * 1000;

/**
 * How long this process remembers what it did about an occurrence. An
 * occurrence lives in one ten minute window and its longest retry wait is five
 * minutes, so half an hour is well past both.
 */
const OCCURRENCE_MEMORY_MS = 30 * 60 * 1000;

/** `2026-12-12T10:07:31.000Z` -> `2026-12-12T10:00Z`. */
function bucketStartOf(timestamp: string): string {
  const parsed = Date.parse(timestamp);
  const at = Number.isNaN(parsed) ? Date.now() : parsed;
  return new Date(Math.floor(at / BUCKET_MS) * BUCKET_MS)
    .toISOString()
    .replace(/:\d{2}\.\d{3}Z$/, 'Z');
}

/**
 * What the ledger keys on, with the alert code: a state in one window. A try
 * that follows one given up on before its mail was sent (see
 * `dispatchWithinDeadline`) asks for a row of its own, `...:retryN`, because the
 * given-up try may have claimed the plain one and nothing releases a claim.
 */
function occurrenceIdOf(event: PostgresAlertEvent, givenUp = 0): string {
  const id = `${event.state}:${bucketStartOf(event.timestamp)}`;
  return givenUp === 0 ? id : `${id}:retry${givenUp}`;
}

/** An occurrence as this process tells it apart: a state in one window. */
function occurrenceKeyOf(event: PostgresAlertEvent): string {
  return `${event.code}|${occurrenceIdOf(event)}`;
}

/** What this process has done about one occurrence (see `occurrences`). */
interface OccurrenceRecord {
  /** Dispatches started for it, the first one included. */
  attempts: number;
  /**
   * Dispatches given up on at the deadline before their mail was sent. Each
   * one is finished for good (it sends nothing if it ever wakes up), and the
   * next one asks the ledger for a new row (see `occurrenceIdOf`).
   */
  givenUp: number;
  /** The ledger holds it: sent, or claimed by another try or process. */
  settled: boolean;
  /** A failed dispatch has a retry timer pending. */
  waiting: boolean;
  /** For pruning only. */
  touchedAt: number;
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
 * occurrence (one case asks the ledger for a new row: see
 * `dispatchWithinDeadline`), after 20 seconds, 90 seconds and 5 minutes, unless
 * the alert has changed state since (the retry would then send news that is out
 * of date). If
 * the database is still down after that, the alert is given up. The backstop
 * that is meant to cover a total outage is the dead-man switch
 * (`ExternalHeartbeatService`): it pages from outside the database when the
 * scheduler stops checking in. It only works where `OPS_HEARTBEAT_PING_URL`
 * reaches the process, and `docs/runbooks/postgres-alerts.md` says where that
 * stands on Cloudflare.
 *
 * The statements of a delivery run on the pool the monitor watches, so they
 * can move the monitor themselves: any statement saturates a pool of one
 * connection, and each change of state is a new event with a new delivery.
 * `occurrences` is what stops that from feeding itself.
 */
@Injectable()
export class PostgresAlertDeliveryService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PostgresAlertDeliveryService.name);
  private unsubscribe: (() => void) | null = null;
  /** At most one pending retry per occurrence (see `scheduleRetry`). */
  private readonly retryTimers = new Map<string, NodeJS.Timeout>();
  private stopped = false;
  /**
   * The newest event this process has been handed for each alert code. A
   * delivery waits for its turn (see `lines`) or on a retry timer, and the alert
   * can change state while it waits: a "firing" email that lands after its own
   * "recovered" email says the opposite of the truth, and nothing later
   * corrects it. So when its turn comes, a delivery of anything but the newest
   * event for its code is dropped.
   */
  private readonly newest = new Map<
    PostgresAlertCode,
    { readonly event: PostgresAlertEvent; readonly sequence: number }
  >();
  private sequence = 0;
  /**
   * The tail of the deliveries of each alert code. A delivery waits on the
   * ledger, the admin lookup and the mail transport, so a "firing" delivery
   * that has passed the check above can still be in flight when the "recovered"
   * one behind it starts, and finish after it: the mailbox then ends on
   * "firing" for an alert that has recovered. Deliveries of one code therefore
   * run one after another, and the check runs when a delivery's turn comes, so
   * an event the alert has moved past by then is dropped. A code has no more
   * than one entry. A turn that is still running after `TURN_DEADLINE_MS` is
   * given up on, unless its mail is with the transport (see
   * `dispatchWithinDeadline`), so a database call that never answers cannot
   * hold the line for ever.
   */
  private readonly lines = new Map<PostgresAlertCode, Promise<void>>();
  /**
   * What this process has done about each occurrence (an alert code, a state
   * and a ten minute window), kept for half an hour. `deliver` reads it before
   * it touches the database, so an occurrence costs at most four dispatches
   * (the first and three retries) and one ledger claim that succeeds, however
   * many events ask for it and however long the alert keeps changing state.
   * The ledger still decides across processes; this is only what keeps one
   * process from asking it again and again.
   */
  private readonly occurrences = new Map<string, OccurrenceRecord>();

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
    for (const timer of this.retryTimers.values()) clearTimeout(timer);
    this.retryTimers.clear();
    this.occurrences.clear();
  }

  /** Takes one event from the monitor: it becomes the newest for its code. */
  private accept(event: PostgresAlertEvent): void {
    this.sequence += 1;
    this.newest.set(event.code, { event, sequence: this.sequence });
    this.enqueue(event, this.sequence);
  }

  /** Puts one delivery at the end of its code's line (see `lines`). */
  private enqueue(event: PostgresAlertEvent, sequence: number): void {
    const turn = (this.lines.get(event.code) ?? Promise.resolve()).then(() =>
      this.deliver(event, sequence),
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
    sequence: number,
  ): Promise<void> {
    if (this.stopped) return;
    // The alert has changed state since this event was handed over (it
    // recovered, or fired again): what this event says is out of date.
    if (this.newest.get(event.code)?.sequence !== sequence) return;

    const key = occurrenceKeyOf(event);
    const record = this.recordFor(key);
    // Nothing below may reach the database for an occurrence this process has
    // seen through. Settled: the ledger holds it. Waiting: its retry timer
    // brings the newest event back. Out of attempts: it was given up.
    if (
      record.settled ||
      record.waiting ||
      record.attempts > RETRY_DELAYS_MS.length
    ) {
      return;
    }

    record.attempts += 1;
    const retriesDone = record.attempts - 1;
    const status = await this.dispatchWithinDeadline(event, record);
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
    if (status === 'sent' || status === 'skipped_duplicate') {
      record.settled = true;
    }
    if (status !== 'failed') return;

    const delayMs = RETRY_DELAYS_MS[retriesDone];
    if (delayMs === undefined) {
      this.logger.error(
        `Database alert ${event.code} (${event.state}) was not delivered after ${retriesDone} retries.`,
      );
      return;
    }
    this.scheduleRetry(key, event.code, record, delayMs);
  }

  /**
   * One `dispatch`, held to `TURN_DEADLINE_MS` so that a database call that
   * never answers cannot hold the line. What happens at the deadline depends on
   * how far the dispatch got (`OpsAlertInput.onSend` tells it):
   *
   * - Before the send (stuck on the ledger, the renderer or the admin lookup):
   *   it is given up on for good. A pool query cannot be cancelled, so it keeps
   *   running, but `isStale` now says yes and it sends nothing when it wakes,
   *   whatever the alert has done since. Its retry sends instead, and asks the
   *   ledger for a new row (`OccurrenceRecord.givenUp`), because the given-up
   *   try may have taken the plain one and a claim is never released. Letting
   *   the retry share that row would turn it into a duplicate that sends
   *   nothing, when the alert fires again in the same window.
   * - With the mail transport: nothing is given up on, for the mail may be on
   *   its way and the next alert's mail must not overtake it. The line waits
   *   for the transport (at most `SEND_GRACE_MS` more).
   * - After the transport took the mail: the alert is `sent`, and the line does
   *   not wait for the ledger to record it.
   *
   * A try whose mail started keeps its row, so its retry finds the claim and
   * ends without sending (`OpsAlertService`, invariant 2).
   */
  private async dispatchWithinDeadline(
    event: PostgresAlertEvent,
    record: OccurrenceRecord,
  ): Promise<OpsAlertStatus> {
    const send: { phase: 'idle' | OpsAlertSendPhase } = { phase: 'idle' };
    /** Read through a function: the hook below moves it across awaits. */
    const phase = (): 'idle' | OpsAlertSendPhase => send.phase;
    let transportAnswered!: () => void;
    const answered = new Promise<void>((resolve) => {
      transportAnswered = resolve;
    });
    let givenUp = false;
    const timers: NodeJS.Timeout[] = [];
    const after = (ms: number): Promise<'timeout'> =>
      new Promise((resolve) => {
        const timer = setTimeout(() => resolve('timeout'), ms);
        timer.unref();
        timers.push(timer);
      });
    try {
      const vars: OpsAlertVars = {
        pgState: event.state,
        pgSeverity: event.severity,
        pgOwner: event.owner,
        pgRunbook: event.runbookSection,
        pgDetail: event.message,
        occurredAt: event.timestamp,
      };
      const dispatched = this.opsAlerts.dispatch({
        event: event.code,
        occurrenceId: occurrenceIdOf(event, record.givenUp),
        vars,
        isStale: () => givenUp,
        onSend: (next) => {
          send.phase = next;
          if (next !== 'started') transportAnswered();
        },
      });
      const first = await Promise.race([dispatched, after(TURN_DEADLINE_MS)]);
      if (first !== 'timeout') return first.status;

      if (phase() === 'idle') {
        givenUp = true;
        record.givenUp += 1;
        this.logger.error(
          `Database alert ${event.code} (${event.state}) did not finish within ${TURN_DEADLINE_MS / 1000} seconds and was given up on before its mail was sent; the next one for this alert goes ahead of it, and a retry asks the ledger for a new row.`,
        );
        return 'failed';
      }
      if (phase() === 'started') {
        this.logger.warn(
          `Database alert ${event.code} (${event.state}) is still with the mail transport after ${TURN_DEADLINE_MS / 1000} seconds; the next one for this alert waits up to ${SEND_GRACE_MS / 1000} seconds for it.`,
        );
        await Promise.race([answered, after(SEND_GRACE_MS)]);
        if (phase() === 'started') {
          this.logger.error(
            `Database alert ${event.code} (${event.state}) is still waiting on the mail transport after ${(TURN_DEADLINE_MS + SEND_GRACE_MS) / 1000} seconds; the next one for this alert goes ahead of it, and this mail may still arrive after that one.`,
          );
          return 'failed';
        }
      }
      return phase() === 'accepted' ? 'sent' : 'failed';
    } catch {
      return 'failed';
    } finally {
      for (const timer of timers) clearTimeout(timer);
    }
  }

  /**
   * The next try of an occurrence whose dispatch failed. While the timer is
   * pending the occurrence is `waiting`, and `deliver` holds back every event
   * for it. When the timer fires, the newest event of the code goes out if it
   * is still for this occurrence. If the alert has moved on, the retry would
   * send news that is out of date, so nothing is sent.
   */
  private scheduleRetry(
    key: string,
    code: PostgresAlertCode,
    record: OccurrenceRecord,
    delayMs: number,
  ): void {
    if (this.stopped) return;
    record.waiting = true;
    const timer = setTimeout(() => {
      this.retryTimers.delete(key);
      record.waiting = false;
      const newest = this.newest.get(code);
      if (newest && occurrenceKeyOf(newest.event) === key) {
        this.enqueue(newest.event, newest.sequence);
      }
    }, delayMs);
    // A pending retry must not hold a shutting-down process open.
    timer.unref();
    this.retryTimers.set(key, timer);
  }

  /** The record of one occurrence, with the ones past their memory dropped. */
  private recordFor(key: string): OccurrenceRecord {
    const now = Date.now();
    let record = this.occurrences.get(key);
    if (!record) {
      for (const [other, entry] of this.occurrences) {
        if (now - entry.touchedAt > OCCURRENCE_MEMORY_MS) {
          this.occurrences.delete(other);
        }
      }
      record = {
        attempts: 0,
        givenUp: 0,
        settled: false,
        waiting: false,
        touchedAt: now,
      };
      this.occurrences.set(key, record);
    }
    record.touchedAt = now;
    return record;
  }
}
