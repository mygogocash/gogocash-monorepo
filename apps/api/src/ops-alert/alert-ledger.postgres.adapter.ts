import {
  pgSql,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import { uniqueViolationName } from 'src/data-access/postgres/unique-violation-name';

import {
  AlertLedgerPort,
  type AlertLedgerClaim,
  type AlertLedgerClaimResult,
} from './alert-ledger.port';
import { opsAlertDeliveriesTable } from './ops-alert-delivery.postgres.adapter';

/** The partial unique index a second claim of one non-empty key hits. */
const IDEMPOTENCY_INDEX = 'uniq_ops_alert_delivery_idempotency_key';

/**
 * `AlertLedgerPort` on PostgreSQL through direct `pg` (`pg-sql.ts`, #6416 Part
 * 1a, #6529 3A). The same writes as `MongoAlertLedgerAdapter`, on the table
 * `ops_alert_deliveries`.
 *
 * `claim` inserts one `claimed` row. SQLSTATE 23505 on
 * `uniq_ops_alert_delivery_idempotency_key` is `'duplicate'` and writes
 * nothing more. Any other failure, including a 23505 on another constraint,
 * is rethrown and is not `'duplicate'`. An empty key is refused before the
 * insert: the document requires one, and the partial index would not treat
 * it as a duplicate.
 *
 * `markFailed` and `markSent` update the one row with that exact
 * non-empty key. There is no time guard: a later call wins when its
 * `sent_at` is equal to or earlier than the stored one. Nothing here
 * deletes a row, so a `failed` row stays.
 *
 * Times are bound as ISO text cast `::timestamptz`. The clock is `new Date()`,
 * which a test can pin, never `now()`.
 */
export class PostgresAlertLedgerAdapter extends AlertLedgerPort {
  private readonly db: PgQueryExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.table = opsAlertDeliveriesTable(schema).table;
  }

  async claim(row: AlertLedgerClaim): Promise<AlertLedgerClaimResult> {
    if (row.idempotency_key === '') {
      throw new Error('an ops alert claim needs an idempotency key');
    }
    const now = new Date().toISOString();
    try {
      await this.db.execute(pgSql`
        INSERT INTO ${this.table} (
          event_key, recipient, channel, idempotency_key, status,
          batch_size, created_at, updated_at
        ) VALUES (
          ${row.event_key},
          ${row.recipient},
          ${row.channel},
          ${row.idempotency_key},
          'claimed',
          ${row.batch_size === undefined ? null : row.batch_size},
          ${now}::timestamptz,
          ${now}::timestamptz
        )
      `);
      return 'claimed';
    } catch (error) {
      if (isIdempotencyDuplicate(error)) return 'duplicate';
      throw error;
    }
  }

  async markFailed(idempotencyKey: string, kind: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db.execute(pgSql`
      UPDATE ${this.table}
      SET status = 'failed',
          provider_error_kind = ${kind},
          updated_at = ${now}::timestamptz
      WHERE idempotency_key = ${idempotencyKey}
        AND idempotency_key <> ''
    `);
  }

  async markSent(
    idempotencyKey: string,
    providerMessageId: string,
    sentAt: Date,
  ): Promise<void> {
    const now = new Date().toISOString();
    await this.db.execute(pgSql`
      UPDATE ${this.table}
      SET status = 'sent',
          provider_message_id = ${providerMessageId},
          sent_at = ${sentAt.toISOString()}::timestamptz,
          updated_at = ${now}::timestamptz
      WHERE idempotency_key = ${idempotencyKey}
        AND idempotency_key <> ''
    `);
  }
}

/** Only this index's 23505 is a duplicate claim. The message text is never read. */
function isIdempotencyDuplicate(error: unknown): boolean {
  return (
    sqlStateOf(error) === '23505' &&
    uniqueViolationName(error) === IDEMPOTENCY_INDEX
  );
}
