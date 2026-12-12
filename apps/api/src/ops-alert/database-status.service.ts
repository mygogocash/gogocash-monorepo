import { Inject, Injectable, Logger, Optional } from '@nestjs/common';

import { isSchedulerLockEnabled } from 'src/common/legacy-cron-gate';
import {
  SCHEDULER_LOCK_KEY,
  SchedulerLockService,
} from 'src/common/scheduler-lock/scheduler-lock.service';
import { POSTGRES_ALERT_MONITOR } from 'src/data-access/data-access.module';
import { PostgresAlertMonitor } from 'src/data-access/postgres/postgres-monitor';

import {
  DATABASE_STATUS_READER,
  type DatabaseStatusReader,
} from './database-status.reader';

const BYTES_PER_GIB = 1024 * 1024 * 1024;

/** The storage limit the size is measured against, in GiB. Unset: no storage check. */
const STORAGE_LIMIT_ENV = 'POSTGRES_STORAGE_LIMIT_GIB';

/** A plain decimal, so `1e3`, `0x10`, `Infinity` and an empty string are all refused. */
const PLAIN_DECIMAL = /^[0-9]+(\.[0-9]+)?$/;

export type DatabaseStatusResult = 'skipped' | 'checked';

/**
 * Feeds the two Postgres alerts that nothing in the request path can see
 * (#6431, part B): how full the database is, and whether the scheduler lock is
 * in a state that makes sense. Both go to the process's `PostgresAlertMonitor`,
 * which decides when they fire or clear, and `PostgresAlertDeliveryService`
 * sends what the monitor raises.
 *
 * What it costs: one short transaction on one pooled connection per tick (see
 * `database-status.reader.ts`: a primary key read and the database size, no
 * table scan, no write). When neither check is switched on it reads nothing at
 * all.
 *
 * Storage is the size PostgreSQL reports for this one database
 * (`pg_database_size`) against the limit in `POSTGRES_STORAGE_LIMIT_GIB`. It is
 * a floor for what Neon bills, which also counts history and other databases
 * and branches, and it never sees cost: a Neon API key for the gogocash project
 * is not allowed (`knowledge/platform/neon.md`, rule 1), so the monthly bill is
 * left to the spending email Neon sends.
 *
 * The scheduler lock is read only where the lock is switched on
 * (`SCHEDULER_LOCK_ENABLED=1`). A process that holds the lock expects its own
 * token on the row. A process that does not hold it (the API containers never
 * do) has no opinion on who should, so it takes whoever is on the row: for it,
 * only a lease that has run out is an anomaly. No row at all means the
 * scheduler has not run against this database, which is no verdict either way.
 */
@Injectable()
export class DatabaseStatusService {
  private readonly logger = new Logger(DatabaseStatusService.name);
  private warnedAboutLimit = false;

  constructor(
    @Optional()
    @Inject(POSTGRES_ALERT_MONITOR)
    private readonly monitor: PostgresAlertMonitor | null,
    @Optional()
    @Inject(DATABASE_STATUS_READER)
    private readonly reader: DatabaseStatusReader | null,
    // Only what is needed from the lock: this process's token, and whether it
    // holds the lock right now.
    @Inject(SchedulerLockService)
    private readonly schedulerLock: {
      readonly ownerToken: string;
      isHeld(): boolean;
    },
  ) {}

  /**
   * One look at the database and one feed of the monitor. `skipped` means
   * nothing was read: no monitor or no reader (the Mongo store), or neither
   * check is switched on. A failed read rejects and leaves the monitor as it
   * was, so a database that cannot answer neither raises nor clears these two
   * alerts (the connection alerts cover that case).
   */
  async checkAndFeed(): Promise<DatabaseStatusResult> {
    const monitor = this.monitor;
    const reader = this.reader;
    if (!monitor || !reader) return 'skipped';

    const limitBytes = this.storageLimitBytes();
    const watchLock = isSchedulerLockEnabled();
    if (limitBytes === null && !watchLock) return 'skipped';

    const snapshot = await reader.read(SCHEDULER_LOCK_KEY);

    if (limitBytes !== null) {
      monitor.recordBudgetStatus({
        storageUsedBytes: snapshot.databaseSizeBytes,
        storageQuotaBytes: limitBytes,
      });
    }

    if (watchLock && snapshot.lock !== null) {
      const holdsIt = this.schedulerLock.isHeld();
      monitor.recordSchedulerLockStatus({
        expectedOwner: holdsIt
          ? this.schedulerLock.ownerToken
          : snapshot.lock.ownerToken,
        actualOwner: snapshot.lock.ownerToken,
        expired: snapshot.lock.expired,
      });
    }
    return 'checked';
  }

  /** The limit in bytes, or null when the storage check is off or the value is unusable. */
  private storageLimitBytes(): number | null {
    const raw = process.env[STORAGE_LIMIT_ENV]?.trim();
    if (!raw) return null;
    const gib = PLAIN_DECIMAL.test(raw) ? Number(raw) : Number.NaN;
    if (!Number.isFinite(gib) || gib <= 0) {
      // Said once, and without the value: a typo should be visible in the logs
      // without the logs repeating it every five minutes.
      if (!this.warnedAboutLimit) {
        this.warnedAboutLimit = true;
        this.logger.warn(
          `${STORAGE_LIMIT_ENV} is not a positive number of GiB, so the storage check is off.`,
        );
      }
      return null;
    }
    return gib * BYTES_PER_GIB;
  }
}
