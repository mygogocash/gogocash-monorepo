import { ConflictException, type Logger } from '@nestjs/common';

import type { Lease, LeasePort } from 'src/data-access/lease.port';

/**
 * One daily points run at a time (#6403, fix first; Fronk's answers of
 * 18 Nov 2026 to Plan comment 6969196448).
 *
 * The daily points run pays purchase points and the inviter bonus, retries
 * the unsettled bonuses, and on the worker also repairs, settles and claws
 * back. Three entry points start it and nothing joined them: the midnight
 * cron on gogocash-worker (`point/tasksService.ts`, `scheduledHandleCron`),
 * and the superadmin routes `GET /point/save-points` and
 * `GET /tasks/update-points/:id` on gogocash-api. Two at once read the same
 * rows, and each wrote its plan over the other's.
 *
 * The fence is one `LeasePort` lease, `point:daily-points:v1`: 60 s on the
 * database clock, renewed every 15 s while the run lasts, and released when
 * the run ends, whether it threw or not.
 *  - Q1 (B): the first run wins. A manual route that meets a run answers 409
 *    `DAILY_POINTS_RUN_IN_PROGRESS` and runs nothing. The cron waits instead:
 *    it logs once, tries again every 15 s for up to 30 minutes, and then
 *    throws, so the scheduled flow health records `failed`.
 *  - Q2: `GET /tasks/update-points/:id` takes the same key.
 *  - Q3: behind `DAILY_POINTS_FENCE_ENABLED`, on only for the literal `1`.
 *    Off, nothing reads or writes the lease and every run is as before.
 *
 * A renewal that fails, or that another holder refuses, stops the run before
 * its next row and before the settle and clawback steps. A holder stalled for
 * longer than the lease still finishes the row in flight: no transaction
 * spans a row, so the lease cannot fence that one.
 *
 * With the switch on and no lease store wired (a composition that omits it),
 * the run is refused with a logged error, never run unfenced.
 *
 * Switching it on needs the lease's unique key in production
 * (`uniq_quest_provisional_score_lease` on `quest_provisional_score_leases`):
 * without it two first takes can both create the record, and both run.
 */

/** The literal name, so audit/kill-switch-inventory.spec.ts sees the read. */
const DAILY_POINTS_FENCE_ENABLED_ENV = 'DAILY_POINTS_FENCE_ENABLED';

/** Fail-closed: only the literal `1` turns the fence on. Read at each run. */
export function isDailyPointsFenceEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env[DAILY_POINTS_FENCE_ENABLED_ENV] === '1';
}

export const DAILY_POINTS_LEASE_KEY = 'point:daily-points:v1';

/** The lease's life from its last renewal, on the database clock. */
export const DAILY_POINTS_LEASE_MS = 60_000;

/** How often a run renews its lease. */
export const DAILY_POINTS_LEASE_RENEW_MS = 15_000;

/** How long the midnight cron waits between tries while another run holds it. */
export const DAILY_POINTS_CRON_RETRY_MS = 15_000;

/**
 * The midnight cron's bound: how long it keeps trying before the night fails.
 * The tries are counted from it, so the cron waits this long plus the time
 * its tries take: a first try and 120 more, 15 s apart.
 */
export const DAILY_POINTS_CRON_WAIT_MS = 30 * 60_000;

export const DAILY_POINTS_RUN_IN_PROGRESS = 'DAILY_POINTS_RUN_IN_PROGRESS';

export type DailyPointsFenceTiming = {
  leaseMs: number;
  renewEveryMs: number;
  cronRetryEveryMs: number;
  cronWaitMs: number;
};

export const DAILY_POINTS_FENCE_TIMING: Readonly<DailyPointsFenceTiming> =
  Object.freeze({
    leaseMs: DAILY_POINTS_LEASE_MS,
    renewEveryMs: DAILY_POINTS_LEASE_RENEW_MS,
    cronRetryEveryMs: DAILY_POINTS_CRON_RETRY_MS,
    cronWaitMs: DAILY_POINTS_CRON_WAIT_MS,
  });

/** A manual route refuses a held lease; the scheduled cron waits for it. */
export type DailyPointsCaller = 'manual' | 'cron';

/** What a run checks before each row and each step. */
export interface DailyPointsRun {
  /** Throws `DailyPointsLeaseLostError` once a renewal failed or was refused. */
  stopIfLeaseLost(): void;
}

/** The run with the switch off: nothing to check. */
export const UNFENCED_DAILY_POINTS_RUN: DailyPointsRun = Object.freeze({
  stopIfLeaseLost: () => undefined,
});

export class DailyPointsLeaseLostError extends Error {
  constructor() {
    super(
      `The daily points run lost its lease (${DAILY_POINTS_LEASE_KEY}) and stopped before its next step.`,
    );
    this.name = 'DailyPointsLeaseLostError';
  }
}

/** The 409 a manual route answers while another run holds the lease. */
function dailyPointsRunInProgress(): ConflictException {
  return new ConflictException({
    code: DAILY_POINTS_RUN_IN_PROGRESS,
    message:
      'A daily points run is already in progress. Nothing was run. Try again when it has finished.',
  });
}

type FenceLogger = Pick<Logger, 'log' | 'warn' | 'error'>;

export type DailyPointsFenceDeps = {
  /** Absent only in a composition that omits it: refused while the switch is on. */
  leases: LeasePort | undefined;
  logger: FenceLogger;
  timing: Readonly<DailyPointsFenceTiming>;
};

/**
 * Runs `work` as the one daily points run. With the switch off it is
 * `work(UNFENCED_DAILY_POINTS_RUN)` and touches no lease.
 */
export async function runDailyPointsFenced<T>(
  deps: DailyPointsFenceDeps,
  caller: DailyPointsCaller,
  work: (run: DailyPointsRun) => Promise<T>,
): Promise<T> {
  if (!isDailyPointsFenceEnabled()) return work(UNFENCED_DAILY_POINTS_RUN);
  const { leases, logger, timing } = deps;
  if (!leases) {
    const refusal = `Daily points run refused: ${DAILY_POINTS_FENCE_ENABLED_ENV}=1 but no lease store is wired, so the run would not be fenced.`;
    logger.error(refusal);
    throw new Error(refusal);
  }
  const lease = await takeLease(leases, caller, logger, timing);
  const held = new HeldLease(leases, lease, logger, timing);
  let outcome: T;
  try {
    outcome = await work(held);
  } finally {
    await held.end();
  }
  // Lost after the last check: the run's writes are done, but another holder
  // may have overlapped the last of them, so the run does not end clean.
  held.stopIfLeaseLost();
  return outcome;
}

async function takeLease(
  leases: LeasePort,
  caller: DailyPointsCaller,
  logger: FenceLogger,
  timing: Readonly<DailyPointsFenceTiming>,
): Promise<Lease> {
  const retries = Math.floor(timing.cronWaitMs / timing.cronRetryEveryMs);
  for (let attempt = 0; ; attempt += 1) {
    const lease = await leases.acquire(DAILY_POINTS_LEASE_KEY, timing.leaseMs);
    if (lease) {
      if (attempt > 0) {
        logger.log(
          `Daily points cron: took the lease on try ${attempt + 1}, after waiting ${duration(attempt * timing.cronRetryEveryMs)}.`,
        );
      }
      return lease;
    }
    if (caller === 'manual') throw dailyPointsRunInProgress();
    if (attempt >= retries) {
      const reason = `Daily points cron: another run still held the lease (${DAILY_POINTS_LEASE_KEY}) after ${duration(timing.cronWaitMs)}, so tonight's run did not start.`;
      logger.error(reason);
      throw new Error(reason);
    }
    if (attempt === 0) {
      logger.warn(
        `Daily points cron: another run holds the lease (${DAILY_POINTS_LEASE_KEY}). Trying again every ${duration(timing.cronRetryEveryMs)} for up to ${duration(timing.cronWaitMs)}.`,
      );
    }
    await pause(timing.cronRetryEveryMs);
  }
}

/** A taken lease, renewed on a timer until the run ends. */
class HeldLease implements DailyPointsRun {
  private lost = false;
  private renewing: Promise<void> = Promise.resolve();
  private readonly heartbeat: NodeJS.Timeout;

  constructor(
    private readonly leases: LeasePort,
    private readonly lease: Lease,
    private readonly logger: FenceLogger,
    private readonly timing: Readonly<DailyPointsFenceTiming>,
  ) {
    this.heartbeat = setInterval(() => this.renew(), timing.renewEveryMs);
    this.heartbeat.unref?.();
  }

  stopIfLeaseLost(): void {
    if (this.lost) throw new DailyPointsLeaseLostError();
  }

  /** One renewal at a time, chained, so none lands after the release. */
  private renew(): void {
    this.renewing = this.renewing.then(async () => {
      if (this.lost) return;
      try {
        if (await this.leases.renew(this.lease, this.timing.leaseMs)) return;
        this.loseLease('another run holds it now');
      } catch (error) {
        this.loseLease(`the renewal failed: ${errorName(error)}`);
      }
    });
  }

  private loseLease(why: string): void {
    this.lost = true;
    this.logger.warn(
      `Daily points lease (${DAILY_POINTS_LEASE_KEY}) lost: ${why}. The run stops before its next step.`,
    );
  }

  /**
   * Stops the renewals, waits for one in flight, then lets the next holder in.
   * The release matches this holder's token only, so it never frees a lease
   * another run took; it is tried even after a failed renewal, which may
   * have been a refused write while the lease was still this run's.
   */
  async end(): Promise<void> {
    clearInterval(this.heartbeat);
    await this.renewing;
    try {
      if (!(await this.leases.release(this.lease)) && !this.lost) {
        this.loseLease('it had expired before the run ended');
      }
    } catch (error) {
      this.logger.warn(
        `Daily points lease (${DAILY_POINTS_LEASE_KEY}) could not be released (${errorName(error)}); it frees itself within ${duration(this.timing.leaseMs)}.`,
      );
    }
  }
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });
}

/** The kind of a store error, never its text: it can carry a document. */
function errorName(error: unknown): string {
  return error instanceof Error && error.name ? error.name : 'UnknownError';
}

/** `30 min`, `15 s` or `50 ms`. */
function duration(ms: number): string {
  if (ms >= 60_000 && ms % 60_000 === 0) return `${ms / 60_000} min`;
  if (ms >= 1_000 && ms % 1_000 === 0) return `${ms / 1_000} s`;
  return `${ms} ms`;
}
