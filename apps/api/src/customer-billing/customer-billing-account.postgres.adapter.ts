import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  CustomerBillingAccountPort,
  type CustomerBillingAccountRow,
} from './customer-billing-account.port';
import { normalizeObjectIdHex } from './postgres-billing.helpers';

type AccountRow = {
  id: string;
  email: string | null;
};

/**
 * `CustomerBillingAccountPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `users` (`0005_core_users.sql`).
 */
export class PostgresCustomerBillingAccountAdapter extends CustomerBillingAccountPort {
  private readonly db: PgQueryExecutor;
  private readonly usersTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.usersTable = pgTable('users', schema);
  }

  async findAccount(userId: string): Promise<CustomerBillingAccountRow | null> {
    const id = normalizeObjectIdHex(userId);
    const row = await this.db.queryOne<AccountRow>(
      pgSql`SELECT id, email
            FROM ${this.usersTable}
            WHERE id = ${id}`,
    );
    if (row === null) return null;
    return {
      _id: row.id,
      ...(row.email !== null ? { email: row.email } : {}),
    };
  }
}
