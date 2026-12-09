import { Injectable } from '@nestjs/common';
import type { Types } from 'mongoose';

import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';

import { UserErasurePort, type ErasureDeleteCount } from './user-erasure.port';

type ErasureTargetTable =
  | 'quest_task_activities'
  | 'withdraw_methods'
  | 'data_export_claims'
  | 'notification_deliveries'
  | 'push_devices'
  | 'notification_preferences'
  | 'push_outbox';

type ErasureKeyColumn = 'actor_key' | 'user_id' | 'id';

/**
 * `UserErasurePort` on PostgreSQL (`0007_core_withdraws_and_balances.sql`
 * and `0045_user_identity_and_erasure_tables.sql`).
 */
@Injectable()
export class PostgresUserErasureAdapter extends UserErasurePort {
  private readonly executor: PgQueryExecutor;
  private readonly schema: string;

  constructor(connection: PgConnection, schema = 'public') {
    super();
    this.executor = toPgExecutor(connection);
    // Validate schema identifier at construction via pgTable.
    pgTable('withdraw_methods', schema);
    this.schema = schema;
  }

  private async deleteByKey(
    tableName: ErasureTargetTable,
    keyColumn: ErasureKeyColumn,
    keyValue: string,
  ): Promise<ErasureDeleteCount> {
    const table = pgTable(tableName, this.schema);
    const col = pgRaw(keyColumn);
    const deleted = await this.executor.query<{ id: string }>(
      pgSql`
        DELETE FROM ${table}
        WHERE ${col} = ${keyValue}
        RETURNING id
      `,
    );
    return { deletedCount: deleted.length };
  }

  async deleteQuestActivity(actorKey: string): Promise<ErasureDeleteCount> {
    return this.deleteByKey('quest_task_activities', 'actor_key', actorKey);
  }

  async deleteWithdrawMethods(
    userId: Types.ObjectId,
  ): Promise<ErasureDeleteCount> {
    return this.deleteByKey(
      'withdraw_methods',
      'user_id',
      userId.toHexString().toLowerCase(),
    );
  }

  async deleteDataExportClaim(
    userId: Types.ObjectId,
  ): Promise<ErasureDeleteCount> {
    return this.deleteByKey(
      'data_export_claims',
      'id',
      userId.toHexString().toLowerCase(),
    );
  }

  async deleteNotificationLedger(
    userId: Types.ObjectId,
  ): Promise<ErasureDeleteCount> {
    return this.deleteByKey(
      'notification_deliveries',
      'user_id',
      userId.toHexString().toLowerCase(),
    );
  }

  async deletePushDevices(userId: Types.ObjectId): Promise<ErasureDeleteCount> {
    return this.deleteByKey(
      'push_devices',
      'user_id',
      userId.toHexString().toLowerCase(),
    );
  }

  async deleteNotificationPreferences(
    userId: Types.ObjectId,
  ): Promise<ErasureDeleteCount> {
    return this.deleteByKey(
      'notification_preferences',
      'user_id',
      userId.toHexString().toLowerCase(),
    );
  }

  async deletePushRetries(userId: Types.ObjectId): Promise<ErasureDeleteCount> {
    return this.deleteByKey(
      'push_outbox',
      'user_id',
      userId.toHexString().toLowerCase(),
    );
  }
}
