import { Injectable, Logger } from '@nestjs/common';

import { assertSchemaName } from '../apply-migration';
import {
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
} from '../pg-sql';
import { PG_EXPIRY_RULES, type PgExpiryRule } from './expiry-sweep.rules';

const DEFAULT_EXPIRY_BATCH_SIZE = 5_000;
const DEFAULT_EXPIRY_MAX_BATCHES_PER_TABLE = 20;
const DEFAULT_EXPIRY_STATEMENT_TIMEOUT_MS = 10_000;

export interface PgExpirySweepOptions {
  readonly batchSize?: number;
  readonly maxBatchesPerTable?: number;
  readonly statementTimeoutMs?: number;
  readonly schema?: string;
  readonly rules?: readonly PgExpiryRule[];
}

export interface PgExpiryRuleResult {
  readonly key: string;
  readonly table: string;
  readonly deleted: number;
  readonly batches: number;
  readonly truncated: boolean;
  readonly error?: string;
}

export interface PgExpirySweepSummary {
  readonly ranAt: Date;
  readonly totalDeleted: number;
  readonly failedRules: number;
  readonly results: readonly PgExpiryRuleResult[];
}

function assertPositiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

/**
 * Table-driven batched expiry deleter for PostgreSQL (#6421).
 *
 * Replaces MongoDB TTL background deletions with bounded `DELETE FROM ... WHERE
 * ctid IN (SELECT ctid ... LIMIT $n)` batches guarded by a transaction-local
 * `statement_timeout`.
 */
@Injectable()
export class PostgresExpirySweepService {
  private readonly logger = new Logger(PostgresExpirySweepService.name);

  async sweepRule(
    connection: PgPoolConnection,
    rule: PgExpiryRule,
    now: Date,
    options: Omit<PgExpirySweepOptions, 'rules'> = {},
  ): Promise<PgExpiryRuleResult> {
    if (!Number.isFinite(rule.retentionSeconds) || rule.retentionSeconds < 0) {
      throw new Error(
        `retentionSeconds for ${rule.key} must be a non-negative finite number`,
      );
    }
    const batchSize = assertPositiveInteger(
      options.batchSize ?? DEFAULT_EXPIRY_BATCH_SIZE,
      'batchSize',
    );
    const maxBatchesPerTable = assertPositiveInteger(
      options.maxBatchesPerTable ?? DEFAULT_EXPIRY_MAX_BATCHES_PER_TABLE,
      'maxBatchesPerTable',
    );
    const statementTimeoutMs = assertPositiveInteger(
      options.statementTimeoutMs ?? DEFAULT_EXPIRY_STATEMENT_TIMEOUT_MS,
      'statementTimeoutMs',
    );

    const tableSql = pgTable(rule.table, options.schema);
    assertSchemaName(rule.column);
    const columnSql = pgRaw(`"${rule.column}"`);

    const cutoffIso = new Date(
      now.getTime() - rule.retentionSeconds * 1000,
    ).toISOString();
    const whereClause = rule.extraWhere
      ? pgSql`${rule.extraWhere} AND ${columnSql} <= ${cutoffIso}::timestamptz`
      : pgSql`${columnSql} <= ${cutoffIso}::timestamptz`;

    const db = toPgPoolExecutor(connection);
    let deleted = 0;
    let batches = 0;
    let truncated = false;

    for (let batch = 0; batch < maxBatchesPerTable; batch += 1) {
      const deletedInBatch = await db.runWithStatementTimeout(
        `${statementTimeoutMs}ms`,
        (tx) =>
          tx.execute(pgSql`
            DELETE FROM ${tableSql}
            WHERE ctid IN (
              SELECT ctid
              FROM ${tableSql}
              WHERE ${whereClause}
              LIMIT ${batchSize}
            )
          `),
      );
      batches += 1;
      deleted += deletedInBatch;
      if (deletedInBatch < batchSize) {
        truncated = false;
        break;
      }
      if (batch === maxBatchesPerTable - 1) {
        truncated = true;
      }
    }

    return {
      key: rule.key,
      table: rule.table,
      deleted,
      batches,
      truncated,
    };
  }

  async sweepAll(
    connection: PgPoolConnection,
    now: Date = new Date(),
    options: PgExpirySweepOptions = {},
  ): Promise<PgExpirySweepSummary> {
    const rules = options.rules ?? PG_EXPIRY_RULES;
    const results: PgExpiryRuleResult[] = [];
    let totalDeleted = 0;
    let failedRules = 0;

    for (const rule of rules) {
      try {
        const result = await this.sweepRule(connection, rule, now, options);
        results.push(result);
        totalDeleted += result.deleted;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failedRules += 1;
        this.logger.warn(
          `Postgres expiry sweep failed for rule=${rule.key} table=${rule.table}: ${message}`,
        );
        results.push({
          key: rule.key,
          table: rule.table,
          deleted: 0,
          batches: 0,
          truncated: false,
          error: message,
        });
      }
    }

    return {
      ranAt: now,
      totalDeleted,
      failedRules,
      results,
    };
  }
}
