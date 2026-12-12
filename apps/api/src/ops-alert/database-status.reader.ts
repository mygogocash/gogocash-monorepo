import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

/**
 * Injection token for the reader. Its value is null while the store is Mongo
 * (there is no pool to read from), so a Mongo boot runs no query at all.
 */
export const DATABASE_STATUS_READER = Symbol('DATABASE_STATUS_READER');

/** What one look at the database found (#6431, part B). */
export interface DatabaseStatusSnapshot {
  /**
   * The scheduler lock row, or null when the table holds no row for the key
   * (the scheduler has never run against this database).
   */
  readonly lock: {
    readonly ownerToken: string;
    /** True when the lease has ended, by the database's own clock. */
    readonly expired: boolean;
  } | null;
  /** `pg_database_size(current_database())`, in bytes. */
  readonly databaseSizeBytes: number;
}

export interface DatabaseStatusReader {
  read(lockKey: string): Promise<DatabaseStatusSnapshot>;
}

export interface PostgresDatabaseStatusReaderOptions {
  /** The schema that holds `scheduler_locks`. Unset: the connection's search path. */
  readonly schema?: string;
  /** The longest the two reads may run, in milliseconds. Default 5000. */
  readonly statementTimeoutMs?: number;
}

const DEFAULT_STATEMENT_TIMEOUT_MS = 5_000;

type LockRow = { owner_token: string; expired: boolean };
type SizeRow = { bytes: string };

/**
 * Reads what the two database alerts need, on PostgreSQL through direct `pg`:
 * the scheduler lock row (`scheduler_locks`, `0051`) and the size of the
 * database.
 *
 * It is built to cost almost nothing. Both reads run in one short transaction
 * on one pooled connection with a statement timeout (5 seconds by default),
 * which `runWithStatementTimeout` also backs with a client-side deadline, so a
 * connection that stops answering cannot hold its pool slot. The lock read is a
 * primary key lookup; `pg_database_size()` reads file sizes and no table. No
 * table is scanned, and nothing is written.
 *
 * The lease end is compared on the database's clock (`clock_timestamp()`), the
 * same clock the lock itself is taken and renewed on
 * (`scheduler-lock.postgres.adapter.ts`), so a host whose own clock is off does
 * not read a healthy lock as expired.
 */
export class PostgresDatabaseStatusReader implements DatabaseStatusReader {
  private readonly db: PgPoolExecutor;
  private readonly locksTable: PgRawSql;
  private readonly timeout: string;

  constructor(
    connection: PgPoolConnection,
    options: PostgresDatabaseStatusReaderOptions = {},
  ) {
    this.db = toPgPoolExecutor(connection);
    this.locksTable = pgTable('scheduler_locks', options.schema);
    this.timeout = `${options.statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS}ms`;
  }

  async read(lockKey: string): Promise<DatabaseStatusSnapshot> {
    return this.db.runWithStatementTimeout(this.timeout, async (tx) => {
      const lock = await tx.queryOne<LockRow>(
        pgSql`SELECT owner_token, (expires_at <= clock_timestamp()) AS expired
              FROM ${this.locksTable}
              WHERE id = ${lockKey}`,
      );
      // bigint comes back from `pg` as a string; cast in SQL so the type is known.
      const size = await tx.queryOne<SizeRow>(
        pgSql`SELECT pg_database_size(current_database())::text AS bytes`,
      );
      const databaseSizeBytes = Number(size?.bytes);
      if (!Number.isFinite(databaseSizeBytes) || databaseSizeBytes < 0) {
        throw new Error('The database size query returned no usable number.');
      }
      return {
        lock:
          lock === null
            ? null
            : { ownerToken: lock.owner_token, expired: lock.expired },
        databaseSizeBytes,
      };
    });
  }
}
