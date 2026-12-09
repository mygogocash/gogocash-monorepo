import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  ADMIN_V2_REWARD_ACTIVITY_ACTIONS,
  fromMinorUnits,
} from '@gogocash/contracts';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';

import type { AdminActor } from '../activity/admin-activity.actor';
import {
  insertPgAdminActivity,
  pgRunTransaction,
} from '../admin-3e2c-pg.helpers';
import { requireObjectIdHex, utcCol } from '../admin-b2-pg.helpers';
import { scheduledRewardRow } from './rewards.service';
import {
  ScheduledRewardCancelPort,
  type ScheduledRewardCancelResult,
} from './scheduled-reward-cancel.port';

type PgScheduledRewardRow = {
  id: string;
  user_id: string;
  reward_kind: string;
  reason: string;
  reference: string | null;
  amount_minor: string | number;
  currency: string;
  pay_at: string;
  status: string;
  admin_id: string;
  admin_name: string;
  cancelled_at: string | null;
  cancelled_by: string | null;
  cancelled_by_id: string | null;
  cancel_reason: string | null;
  settled_at: string | null;
  not_given_code: string | null;
  late: boolean | null;
  record_id: string | null;
};

/**
 * `ScheduledRewardCancelPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `scheduled_rewards`, `users`, and `admin_activity_events`.
 */
export class PostgresScheduledRewardCancelAdapter extends ScheduledRewardCancelPort {
  private readonly scheduledRewardsTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly activityTable: PgRawSql;

  constructor(
    private readonly connection: PgConnection,
    schema?: string,
  ) {
    super();
    toPgExecutor(connection);
    this.scheduledRewardsTable = pgTable('scheduled_rewards', schema);
    this.usersTable = pgTable('users', schema);
    this.activityTable = pgTable('admin_activity_events', schema);
  }

  async cancelInTransaction(input: {
    scheduledId: string;
    actor: AdminActor;
    reason: string;
    now: Date;
  }): Promise<ScheduledRewardCancelResult> {
    const scheduledHex = requireObjectIdHex(
      input.scheduledId,
      'scheduled id',
    ).toLowerCase();
    const nowIso = input.now.toISOString();

    let outcome: ScheduledRewardCancelResult | undefined;
    await pgRunTransaction(this.connection, async (tx) => {
      outcome = undefined;
      const exec = postgresExecutorOf(tx);
      const moved = await exec.queryOne<PgScheduledRewardRow>(pgSql`
        UPDATE ${this.scheduledRewardsTable}
        SET status = 'cancelled',
            cancelled_at = ${nowIso}::timestamptz,
            cancelled_by = ${input.actor.label},
            cancelled_by_id = ${input.actor.id},
            cancel_reason = ${input.reason},
            lease_token = NULL,
            lease_expires_at = NULL,
            updated_at = now()
        WHERE id = ${scheduledHex}
          AND status = 'scheduled'
        RETURNING id, user_id, reward_kind, reason, reference, amount_minor,
                  currency, ${utcCol('pay_at')}, status, admin_id, admin_name,
                  ${utcCol('cancelled_at')}, cancelled_by, cancelled_by_id,
                  cancel_reason, ${utcCol('settled_at')}, not_given_code,
                  late, record_id
      `);

      if (!moved) {
        const current = await exec.queryOne<{ status: string }>(pgSql`
          SELECT status
          FROM ${this.scheduledRewardsTable}
          WHERE id = ${scheduledHex}
          LIMIT 1
        `);
        if (!current) {
          outcome = { kind: 'not_found' };
          return;
        }
        outcome =
          current.status === 'paid'
            ? { kind: 'already_paid' }
            : { kind: 'not_scheduled' };
        return;
      }

      const amountMinor = Number(moved.amount_minor);
      const amount = fromMinorUnits(amountMinor);
      const payAtDate = new Date(moved.pay_at);
      await insertPgAdminActivity(exec, this.activityTable, {
        actor_type: 'admin',
        actor_id: input.actor.id,
        actor_label: input.actor.label,
        action: ADMIN_V2_REWARD_ACTIVITY_ACTIONS.cancelled,
        entity_type: 'scheduled_reward',
        entity_id: moved.id,
        summary: `Cancelled ${amount} ${moved.currency} ${moved.reward_kind} scheduled for ${payAtDate.toISOString()}`,
        metadata: {
          scheduled_id: moved.id,
          user_id: moved.user_id,
          reward_kind: moved.reward_kind,
          amount,
          currency: moved.currency,
          pay_at: payAtDate.toISOString(),
          cancel_reason: input.reason,
          given_by_id: moved.admin_id,
          given_by: moved.admin_name,
        },
      });

      const member = await exec.queryOne<{ username: string | null }>(pgSql`
        SELECT username
        FROM ${this.usersTable}
        WHERE id = ${moved.user_id}
        LIMIT 1
      `);

      outcome = {
        kind: 'cancelled',
        row: scheduledRewardRow(
          {
            _id: new Types.ObjectId(moved.id),
            user_id: new Types.ObjectId(moved.user_id),
            reward_kind: moved.reward_kind,
            reason: moved.reason,
            ...(moved.reference ? { reference: moved.reference } : {}),
            amount_minor: amountMinor,
            currency: moved.currency,
            pay_at: payAtDate,
            status: moved.status,
            admin_id: moved.admin_id,
            admin_name: moved.admin_name,
            cancelled_at: moved.cancelled_at
              ? new Date(moved.cancelled_at)
              : undefined,
            cancelled_by: moved.cancelled_by ?? undefined,
            cancelled_by_id: moved.cancelled_by_id ?? undefined,
            cancel_reason: moved.cancel_reason ?? undefined,
            settled_at: moved.settled_at
              ? new Date(moved.settled_at)
              : undefined,
            not_given_code: moved.not_given_code ?? undefined,
            late: moved.late ?? undefined,
            record_id: moved.record_id
              ? new Types.ObjectId(moved.record_id)
              : undefined,
          },
          member,
        ),
      };
    });

    if (!outcome) {
      throw new ConflictException('Scheduled reward cancel was not committed');
    }
    return outcome;
  }
}
