import { ConflictException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import type {
  AdminV2RewardKind,
  AdminV2RewardScheduleNotGivenCode,
} from '@gogocash/contracts';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';

import type { AppendActivityInput } from '../activity/admin-activity.service';
import {
  insertPgAdminActivity,
  pgRunTransaction,
} from '../admin-3e2c-pg.helpers';
import { requireObjectIdHex, utcCol } from '../admin-b2-pg.helpers';
import type { WalletAdjustmentEffect } from '../wallets/wallet-adjustment-command';
import {
  assertRewardKeyNotReleasedPg,
  commitPgRewardAdjustmentWithOutcome,
  conversionHoldsKeyPg,
} from './reward-commit-pg.helpers';
import { KEY_HELD_BY_CONVERSION } from './reward-list.service';
import {
  ScheduledPayoutNoLongerOursError,
  ScheduledRewardPayoutPort,
  type ScheduledRewardPayoutRow,
  type ScheduledRewardStoredState,
} from './scheduled-reward-payout.port';

/** How long a worker holds a payout it took; one that dies loses it after this. */
const LEASE_MS = 60_000;

type PgClaimedRow = {
  id: string;
  user_id: string;
  idempotency_key: string;
  idempotency_effect_hash: string;
  reward_kind: string;
  reason: string;
  reference: string | null;
  amount_minor: string | number;
  currency: string;
  pay_at: string;
  admin_id: string;
  admin_name: string;
  attempts: number | string;
  lease_token: string | null;
};

function decodeClaimedRow(row: PgClaimedRow): ScheduledRewardPayoutRow {
  return {
    id: row.id,
    user_id: row.user_id,
    idempotency_key: row.idempotency_key,
    idempotency_effect_hash: row.idempotency_effect_hash,
    reward_kind: row.reward_kind as AdminV2RewardKind,
    reason: row.reason,
    ...(row.reference ? { reference: row.reference } : {}),
    amount_minor: Number(row.amount_minor),
    currency: row.currency,
    pay_at: new Date(row.pay_at),
    admin_id: row.admin_id,
    admin_name: row.admin_name,
    attempts: Number(row.attempts),
    ...(row.lease_token ? { lease_token: row.lease_token } : {}),
  };
}

/**
 * `ScheduledRewardPayoutPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `scheduled_rewards`, `users`, `wallet_adjustments`, `conversions`,
 * `reward_key_releases`, `payout_records`, and `admin_activity_events`.
 */
export class PostgresScheduledRewardPayoutAdapter extends ScheduledRewardPayoutPort {
  private readonly db: PgQueryExecutor;
  private readonly scheduledRewardsTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly walletAdjustmentsTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;
  private readonly releasesTable: PgRawSql;
  private readonly payoutRecordsTable: PgRawSql;
  private readonly activityTable: PgRawSql;

  constructor(
    private readonly connection: PgConnection,
    private readonly schema?: string,
  ) {
    super();
    this.db = toPgExecutor(connection);
    this.scheduledRewardsTable = pgTable('scheduled_rewards', schema);
    this.usersTable = pgTable('users', schema);
    this.walletAdjustmentsTable = pgTable('wallet_adjustments', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.releasesTable = pgTable('reward_key_releases', schema);
    this.payoutRecordsTable = pgTable('payout_records', schema);
    this.activityTable = pgTable('admin_activity_events', schema);
  }

  async ensureIndexes(): Promise<void> {
    await this.db.query(
      pgSql`SELECT 1 FROM ${this.scheduledRewardsTable} WHERE FALSE`,
    );
  }

  async claimDue(input: {
    now: Date;
    at: Date;
    excludeIds: string[];
  }): Promise<ScheduledRewardPayoutRow | null> {
    const nowIso = input.now.toISOString();
    const atIso = input.at.toISOString();
    const leaseExpiresIso = new Date(
      input.at.getTime() + LEASE_MS,
    ).toISOString();
    const leaseToken = randomUUID();
    const excluded = input.excludeIds.map((id) => id.toLowerCase());

    const row = await this.db.queryOne<PgClaimedRow>(pgSql`
      WITH candidate AS (
        SELECT id
        FROM ${this.scheduledRewardsTable}
        WHERE status = 'scheduled'
          AND pay_at <= ${nowIso}::timestamptz
          AND NOT (id = ANY(${excluded}::text[]))
          AND (lease_expires_at IS NULL OR lease_expires_at <= ${atIso}::timestamptz)
        ORDER BY pay_at ASC, id ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      UPDATE ${this.scheduledRewardsTable} sr
      SET lease_token = ${leaseToken},
          lease_expires_at = ${leaseExpiresIso}::timestamptz,
          attempts = sr.attempts + 1,
          updated_at = now()
      FROM candidate
      WHERE sr.id = candidate.id
      RETURNING sr.id, sr.user_id, sr.idempotency_key,
                sr.idempotency_effect_hash, sr.reward_kind, sr.reason,
                sr.reference, sr.amount_minor, sr.currency,
                ${utcCol('pay_at', 'sr.pay_at')},
                sr.admin_id, sr.admin_name, sr.attempts, sr.lease_token
    `);

    return row ? decodeClaimedRow(row) : null;
  }

  async keyHeldElsewhere(input: {
    userId: string;
    idempotencyKey: string;
  }): Promise<boolean> {
    const memberHex = requireObjectIdHex(input.userId, 'user id').toLowerCase();
    const adj = await this.db.queryOne<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.walletAdjustmentsTable}
      WHERE user_id = ${memberHex}
        AND idempotency_key = ${input.idempotencyKey}
      LIMIT 1
    `);
    if (adj) return true;
    return conversionHoldsKeyPg(
      this.db,
      this.conversionsTable,
      input.idempotencyKey,
    );
  }

  async payClaimed(input: {
    payout: ScheduledRewardPayoutRow;
    recordId: string;
    late: boolean;
    paidAt: Date;
    effect: WalletAdjustmentEffect;
    activity: AppendActivityInput;
  }): Promise<{ created: boolean }> {
    const scheduledHex = requireObjectIdHex(
      input.payout.id,
      'scheduled id',
    ).toLowerCase();
    const recordHex = requireObjectIdHex(
      input.recordId,
      'record id',
    ).toLowerCase();
    const paidAtIso = input.paidAt.toISOString();

    const { created } = await commitPgRewardAdjustmentWithOutcome(
      {
        connection: this.connection,
        db: this.db,
        schema: this.schema,
        usersTable: this.usersTable,
        walletAdjustmentsTable: this.walletAdjustmentsTable,
        payoutRecordsTable: this.payoutRecordsTable,
        activityTable: this.activityTable,
      },
      {
        userId: input.payout.user_id,
        effect: input.effect,
        actor: {
          id: input.payout.admin_id,
          label: input.payout.admin_name,
        },
        idempotencyKey: input.payout.idempotency_key,
        adjustmentId: recordHex,
        scheduledPayout: {
          scheduled_id: scheduledHex,
          pay_at: input.payout.pay_at,
          late: input.late,
        },
        refuseClosedAccount: true,
        refuseDisabledAccount: true,
        beforeWrite: async (exec) => {
          if (
            await conversionHoldsKeyPg(
              exec,
              this.conversionsTable,
              input.payout.idempotency_key,
            )
          ) {
            throw new ConflictException({
              code: KEY_HELD_BY_CONVERSION,
              message:
                'This key already names a reward conversion. Nothing was credited.',
            });
          }
          await assertRewardKeyNotReleasedPg(
            exec,
            this.releasesTable,
            input.payout.idempotency_key,
          );
          const moved = await exec.queryOne<{ id: string }>(pgSql`
            UPDATE ${this.scheduledRewardsTable}
            SET status = 'paid',
                record_id = ${recordHex},
                late = ${input.late},
                settled_at = ${paidAtIso}::timestamptz,
                lease_token = NULL,
                lease_expires_at = NULL,
                updated_at = now()
            WHERE id = ${scheduledHex}
              AND status = 'scheduled'
              AND lease_token = ${input.payout.lease_token ?? null}
            RETURNING id
          `);
          if (!moved) {
            throw new ScheduledPayoutNoLongerOursError();
          }
        },
        activity: () => input.activity,
      },
    );
    return { created };
  }

  async readAfterFailedCredit(
    scheduledId: string,
  ): Promise<ScheduledRewardStoredState | null> {
    const scheduledHex = requireObjectIdHex(
      scheduledId,
      'scheduled id',
    ).toLowerCase();
    const row = await this.db.queryOne<{
      status: string;
      record_id: string | null;
      lease_token: string | null;
    }>(pgSql`
      SELECT status, record_id, lease_token
      FROM ${this.scheduledRewardsTable}
      WHERE id = ${scheduledHex}
      LIMIT 1
    `);
    if (!row) return null;
    return {
      status: row.status,
      ...(row.record_id ? { record_id: row.record_id } : {}),
      ...(row.lease_token ? { lease_token: row.lease_token } : {}),
    };
  }

  async releaseLease(input: {
    scheduledId: string;
    leaseToken: string;
  }): Promise<void> {
    const scheduledHex = requireObjectIdHex(
      input.scheduledId,
      'scheduled id',
    ).toLowerCase();
    await this.db.execute(pgSql`
      UPDATE ${this.scheduledRewardsTable}
      SET lease_token = NULL,
          lease_expires_at = NULL,
          updated_at = now()
      WHERE id = ${scheduledHex}
        AND status = 'scheduled'
        AND lease_token = ${input.leaseToken}
    `);
  }

  async closeOut(input: {
    scheduledId: string;
    leaseToken: string;
    status: 'not_given' | 'failed';
    settledAt: Date;
    notGivenCode?: AdminV2RewardScheduleNotGivenCode;
    activity: AppendActivityInput;
  }): Promise<boolean> {
    const scheduledHex = requireObjectIdHex(
      input.scheduledId,
      'scheduled id',
    ).toLowerCase();
    const settledIso = input.settledAt.toISOString();
    let closed = false;

    await pgRunTransaction(this.connection, async (tx) => {
      closed = false;
      const exec = postgresExecutorOf(tx);
      const moved = await exec.queryOne<{ id: string }>(pgSql`
        UPDATE ${this.scheduledRewardsTable}
        SET status = ${input.status},
            settled_at = ${settledIso}::timestamptz,
            not_given_code = ${input.notGivenCode ?? null},
            lease_token = NULL,
            lease_expires_at = NULL,
            updated_at = now()
        WHERE id = ${scheduledHex}
          AND status = 'scheduled'
          AND lease_token = ${input.leaseToken}
        RETURNING id
      `);
      if (!moved) return;

      await insertPgAdminActivity(exec, this.activityTable, {
        actor_type: input.activity.actor_type,
        actor_id: input.activity.actor_id,
        actor_label: input.activity.actor_label,
        action: input.activity.action,
        entity_type: input.activity.entity_type,
        entity_id: input.activity.entity_id,
        summary: input.activity.summary,
        metadata: input.activity.metadata,
        occurred_at: input.activity.occurred_at,
      });
      closed = true;
    });

    return closed;
  }
}
