import { ConflictException, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { Types } from 'mongoose';

import type {
  AdminV2RewardKeyRefusalCode,
  AdminV2RewardRowResult,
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
import { mergedAccountRefusal } from 'src/user/merged-account-lock';

import type { AdminActor } from '../activity/admin-activity.actor';
import type { AppendActivityInput } from '../activity/admin-activity.service';
import {
  insertPgAdminActivity,
  pgMergedKeyOwners,
  pgRunTransaction,
} from '../admin-3e2c-pg.helpers';
import { requireObjectIdHex, utcCol } from '../admin-b2-pg.helpers';
import {
  WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE,
  type WalletAdjustmentEffect,
} from '../wallets/wallet-adjustment-command';
import {
  assertMemberEligibleForRewardPg,
  assertRewardKeyOpenPg,
  commitPgRewardAdjustmentWithOutcome,
  conversionHoldsKeyPg,
  lockNonMergedMemberPg,
} from './reward-commit-pg.helpers';
import {
  RewardListPort,
  type RewardListPlanState,
  type RewardListUnknownAdjustment,
  type RewardListUnknownScheduled,
} from './reward-list.port';
import { KEY_HELD_BY_CONVERSION } from './reward-list.service';

/**
 * `RewardListPort` on PostgreSQL via direct `pg` (`pg-sql.ts`), backed by
 * `users`, `wallet_adjustments`, `conversions`, `scheduled_rewards`,
 * `reward_key_refusals`, `reward_key_releases`, `payout_records`, and
 * `admin_activity_events`.
 */
export class PostgresRewardListAdapter extends RewardListPort {
  private readonly db: PgQueryExecutor;
  private readonly usersTable: PgRawSql;
  private readonly walletAdjustmentsTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;
  private readonly scheduledRewardsTable: PgRawSql;
  private readonly refusalsTable: PgRawSql;
  private readonly releasesTable: PgRawSql;
  private readonly payoutRecordsTable: PgRawSql;
  private readonly activityTable: PgRawSql;

  constructor(
    private readonly connection: PgConnection,
    private readonly schema?: string,
  ) {
    super();
    this.db = toPgExecutor(connection);
    this.usersTable = pgTable('users', schema);
    this.walletAdjustmentsTable = pgTable('wallet_adjustments', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.scheduledRewardsTable = pgTable('scheduled_rewards', schema);
    this.refusalsTable = pgTable('reward_key_refusals', schema);
    this.releasesTable = pgTable('reward_key_releases', schema);
    this.payoutRecordsTable = pgTable('payout_records', schema);
    this.activityTable = pgTable('admin_activity_events', schema);
  }

  async ensureScheduledIndexes(): Promise<void> {
    await this.db.query(
      pgSql`SELECT 1 FROM ${this.scheduledRewardsTable} WHERE FALSE`,
    );
  }

  async readPlanState(input: {
    userId: string;
    idempotencyKey: string;
  }): Promise<RewardListPlanState> {
    const memberHex = requireObjectIdHex(input.userId, 'user id').toLowerCase();

    const kept = await this.db.queryOne<{
      id: string;
      idempotency_effect_hash: string;
      pay_at: string;
    }>(pgSql`
      SELECT id, idempotency_effect_hash, ${utcCol('pay_at')}
      FROM ${this.scheduledRewardsTable}
      WHERE user_id = ${memberHex}
        AND idempotency_key = ${input.idempotencyKey}
      LIMIT 1
    `);
    if (kept) {
      return {
        kind: 'scheduled',
        scheduledId: kept.id,
        effectHash: kept.idempotency_effect_hash,
        payAt: new Date(kept.pay_at),
      };
    }

    const held = await this.db.queryOne<{
      id: string;
      idempotency_effect_hash: string;
    }>(pgSql`
      SELECT id, idempotency_effect_hash
      FROM ${this.walletAdjustmentsTable}
      WHERE user_id = ${memberHex}
        AND idempotency_key = ${input.idempotencyKey}
      LIMIT 1
    `);
    if (held) {
      return {
        kind: 'adjustment',
        recordId: held.id,
        effectHash: held.idempotency_effect_hash,
      };
    }

    if (
      await conversionHoldsKeyPg(
        this.db,
        this.conversionsTable,
        input.idempotencyKey,
      )
    ) {
      return { kind: 'conversion' };
    }
    return { kind: 'open' };
  }

  async findMemberEmails(
    userIds: string[],
  ): Promise<Array<{ id: string; email?: unknown }>> {
    const hexes = userIds.map((id) =>
      requireObjectIdHex(id, 'user id').toLowerCase(),
    );
    if (hexes.length === 0) return [];
    const rows = await this.db.query<{ id: string; email: string | null }>(
      pgSql`
        SELECT id, email
        FROM ${this.usersTable}
        WHERE id = ANY(${hexes}::text[])
      `,
    );
    return rows.map((row) => ({
      id: row.id.toLowerCase(),
      email: row.email ?? undefined,
    }));
  }

  async payRow(input: {
    userId: string;
    idempotencyKey: string;
    effect: WalletAdjustmentEffect;
    effectHash: string;
    recordId: string;
    actor: AdminActor;
    activity: (adjustmentId: string) => AppendActivityInput;
  }): Promise<{ adjustmentId: string; created: boolean }> {
    const memberHex = requireObjectIdHex(input.userId, 'user id').toLowerCase();
    return commitPgRewardAdjustmentWithOutcome(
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
        userId: memberHex,
        effect: input.effect,
        actor: input.actor,
        idempotencyKey: input.idempotencyKey,
        adjustmentId: input.recordId,
        refuseClosedAccount: true,
        refuseDisabledAccount: true,
        beforeWrite: async (exec) => {
          const kept = await exec.queryOne<{ idempotency_effect_hash: string }>(
            pgSql`
              SELECT idempotency_effect_hash
              FROM ${this.scheduledRewardsTable}
              WHERE user_id = ${memberHex}
                AND idempotency_key = ${input.idempotencyKey}
              LIMIT 1
            `,
          );
          if (kept && kept.idempotency_effect_hash !== input.effectHash) {
            throw new ConflictException(WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE);
          }
          if (
            await conversionHoldsKeyPg(
              exec,
              this.conversionsTable,
              input.idempotencyKey,
            )
          ) {
            throw new ConflictException({
              code: KEY_HELD_BY_CONVERSION,
              message:
                'This key already names a reward conversion. Nothing was credited.',
            });
          }
          await assertRewardKeyOpenPg(
            exec,
            {
              releasesTable: this.releasesTable,
              refusalsTable: this.refusalsTable,
            },
            input.idempotencyKey,
            memberHex,
          );
        },
        activity: input.activity,
      },
    );
  }

  async readAdjustmentAfterUnknown(input: {
    userId: string;
    idempotencyKey: string;
  }): Promise<RewardListUnknownAdjustment | null> {
    const memberHex = requireObjectIdHex(input.userId, 'user id').toLowerCase();
    const row = await this.db.queryOne<{
      id: string;
      idempotency_effect_hash: string;
    }>(pgSql`
      SELECT id, idempotency_effect_hash
      FROM ${this.walletAdjustmentsTable}
      WHERE user_id = ${memberHex}
        AND idempotency_key = ${input.idempotencyKey}
      LIMIT 1
    `);
    if (!row) return null;
    return {
      id: row.id,
      effectHash: row.idempotency_effect_hash,
    };
  }

  async scheduleRow(input: {
    userId: string;
    idempotencyKey: string;
    effect: WalletAdjustmentEffect;
    effectHash: string;
    amountMinor: number;
    payAt: Date;
    scheduledId: string;
    actor: AdminActor;
    activity: AppendActivityInput;
  }): Promise<AdminV2RewardRowResult> {
    const memberHex = requireObjectIdHex(input.userId, 'user id').toLowerCase();
    const memberId = new Types.ObjectId(memberHex);
    const scheduledHex = requireObjectIdHex(
      input.scheduledId,
      'scheduled id',
    ).toLowerCase();
    const base = { key: input.idempotencyKey, user: memberHex };
    const payAtIso = input.payAt.toISOString();

    let result: AdminV2RewardRowResult | undefined;
    await pgRunTransaction(this.connection, async (tx) => {
      result = undefined;
      const exec = postgresExecutorOf(tx);
      const user = await lockNonMergedMemberPg(
        exec,
        this.usersTable,
        memberHex,
      );
      if (!user) {
        const owners = await pgMergedKeyOwners(exec, this.usersTable, memberId);
        if (owners) {
          throw mergedAccountRefusal();
        }
        throw new NotFoundException(`User ${input.userId} not found`);
      }

      const keptNow = await exec.queryOne<{
        id: string;
        idempotency_effect_hash: string;
        pay_at: string;
      }>(pgSql`
        SELECT id, idempotency_effect_hash, ${utcCol('pay_at')}
        FROM ${this.scheduledRewardsTable}
        WHERE user_id = ${memberHex}
          AND idempotency_key = ${input.idempotencyKey}
        LIMIT 1
      `);
      if (keptNow) {
        if (keptNow.idempotency_effect_hash !== input.effectHash) {
          throw new ConflictException(WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE);
        }
        result = {
          ...base,
          outcome: 'scheduled',
          scheduled_id: keptNow.id,
          pay_at: new Date(keptNow.pay_at).toISOString(),
          replayed: true,
        };
        return;
      }

      const paidNow = await exec.queryOne<{
        id: string;
        idempotency_effect_hash: string;
      }>(pgSql`
        SELECT id, idempotency_effect_hash
        FROM ${this.walletAdjustmentsTable}
        WHERE user_id = ${memberHex}
          AND idempotency_key = ${input.idempotencyKey}
        LIMIT 1
      `);
      if (paidNow) {
        if (paidNow.idempotency_effect_hash !== input.effectHash) {
          throw new ConflictException(WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE);
        }
        result = {
          ...base,
          outcome: 'paid',
          record_id: paidNow.id,
          replayed: true,
        };
        return;
      }

      if (
        await conversionHoldsKeyPg(
          exec,
          this.conversionsTable,
          input.idempotencyKey,
        )
      ) {
        throw new ConflictException({
          code: KEY_HELD_BY_CONVERSION,
          message:
            'This key already names a reward conversion. Nothing was credited.',
        });
      }

      await assertRewardKeyOpenPg(
        exec,
        {
          releasesTable: this.releasesTable,
          refusalsTable: this.refusalsTable,
        },
        input.idempotencyKey,
        memberHex,
      );

      assertMemberEligibleForRewardPg(user, input.actor.email, {
        refuseClosedAccount: true,
        refuseDisabledAccount: true,
      });

      const { effect } = input;
      await exec.execute(pgSql`
        INSERT INTO ${this.scheduledRewardsTable} (
          id,
          user_id,
          idempotency_key,
          idempotency_effect_hash,
          reward_kind,
          reason,
          reference,
          amount_minor,
          currency,
          pay_at,
          status,
          admin_id,
          admin_name,
          attempts,
          created_at,
          updated_at
        ) VALUES (
          ${scheduledHex},
          ${memberHex},
          ${input.idempotencyKey},
          ${input.effectHash},
          ${effect.reward_kind ?? 'bonus'},
          ${effect.reason},
          ${effect.reference ?? null},
          ${String(input.amountMinor)}::numeric,
          ${effect.currency},
          ${payAtIso}::timestamptz,
          'scheduled',
          ${input.actor.id},
          ${input.actor.label},
          0,
          now(),
          now()
        )
      `);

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

      result = {
        ...base,
        outcome: 'scheduled',
        scheduled_id: scheduledHex,
        pay_at: input.payAt.toISOString(),
        replayed: false,
      };
    });

    return (
      result ?? {
        ...base,
        outcome: 'not_given',
        code: 'failed',
        replayed: false,
      }
    );
  }

  async readScheduledAfterUnknown(input: {
    userId: string;
    idempotencyKey: string;
  }): Promise<RewardListUnknownScheduled | null> {
    const memberHex = requireObjectIdHex(input.userId, 'user id').toLowerCase();
    const row = await this.db.queryOne<{
      id: string;
      idempotency_effect_hash: string;
      pay_at: string;
    }>(pgSql`
      SELECT id, idempotency_effect_hash, ${utcCol('pay_at')}
      FROM ${this.scheduledRewardsTable}
      WHERE user_id = ${memberHex}
        AND idempotency_key = ${input.idempotencyKey}
      LIMIT 1
    `);
    if (!row) return null;
    return {
      id: row.id,
      effectHash: row.idempotency_effect_hash,
      payAt: new Date(row.pay_at),
    };
  }

  async recordRefusal(input: {
    code: AdminV2RewardKeyRefusalCode;
    key: string;
    user: string;
    actor: AdminActor;
  }): Promise<void> {
    try {
      const id = randomBytes(12).toString('hex');
      const userHex = requireObjectIdHex(input.user, 'user id').toLowerCase();
      await this.db.execute(pgSql`
        INSERT INTO ${this.refusalsTable} (
          id, idempotency_key, user_id, actor_id, actor_label, code,
          source, created_at
        ) VALUES (
          ${id}, ${input.key}, ${userHex}, ${input.actor.id},
          ${input.actor.label}, ${input.code}, 'list', now()
        )
        ON CONFLICT (idempotency_key) DO NOTHING
      `);
    } catch {
      // Best-effort refusal log: the row's answer is unchanged.
    }
  }

  async recordListActivity(activity: AppendActivityInput): Promise<void> {
    await pgRunTransaction(this.connection, async (tx) => {
      const exec = postgresExecutorOf(tx);
      await insertPgAdminActivity(exec, this.activityTable, {
        actor_type: activity.actor_type,
        actor_id: activity.actor_id,
        actor_label: activity.actor_label,
        action: activity.action,
        entity_type: activity.entity_type,
        entity_id: activity.entity_id,
        summary: activity.summary,
        metadata: activity.metadata,
        occurred_at: activity.occurred_at,
      });
    });
  }
}
