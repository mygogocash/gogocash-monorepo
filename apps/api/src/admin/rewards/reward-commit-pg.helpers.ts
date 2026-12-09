import {
  ADMIN_V2_REWARD_KEY_OTHER_MEMBER_MESSAGE,
  ADMIN_V2_REWARD_KEY_RELEASED_MESSAGE,
} from '@gogocash/contracts';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  pgSql,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import { mergedAccountRefusal } from 'src/user/merged-account-lock';
import {
  recordPayoutAfterWrite,
  recordPayoutSource,
  resolvePayoutRecordDualWrite,
} from 'src/withdraw/payout-record-dual-write';

import type { AdminActor } from '../activity/admin-activity.actor';
import type { AppendActivityInput } from '../activity/admin-activity.service';
import {
  PG_NOT_MERGED_USER_SQL,
  insertPgAdminActivity,
  pgMergedKeyOwners,
  pgRunTransaction,
} from '../admin-3e2c-pg.helpers';
import { fromUtcIso, requireObjectIdHex, utcCol } from '../admin-b2-pg.helpers';
import { assertNotOwnMemberCredit } from '../two-person-approval';
import {
  closedAccountCreditRefusal,
  disabledAccountCreditRefusal,
  frozenWalletCreditRefusal,
  isAccountClosed,
  isAccountDisabled,
  isWalletFrozen,
} from '../wallets/frozen-wallet-refusal';
import {
  WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE,
  walletAdjustmentEffectHash,
  type WalletAdjustmentEffect,
} from '../wallets/wallet-adjustment-command';
import { createPgPayoutDualWriteDb } from '../wallets/wallets.postgres.adapter';
import {
  REWARD_KEY_HELD_FOR_ANOTHER_MEMBER,
  REWARD_KEY_RELEASED,
} from './reward-key-release';

export type PgLockedMemberRow = {
  id: string;
  email: string | null;
  wallet_frozen: boolean | null;
  anonymized_at: string | null;
  deletion_scheduled_for: string | null;
  disabled: boolean | null;
};

/**
 * Locks a non-merged member row (`withdraw_lock_seq += 1`) inside a direct-`pg`
 * transaction and returns its state columns, or `null` if missing/merged.
 */
export async function lockNonMergedMemberPg(
  exec: PgQueryExecutor,
  usersTable: PgRawSql,
  memberHex: string,
): Promise<PgLockedMemberRow | null> {
  return exec.queryOne<PgLockedMemberRow>(pgSql`
    UPDATE ${usersTable}
    SET withdraw_lock_seq = coalesce(withdraw_lock_seq, 0) + 1
    WHERE id = ${memberHex}
      AND ${PG_NOT_MERGED_USER_SQL}
    RETURNING id, email, wallet_frozen,
              ${utcCol('anonymized_at')},
              ${utcCol('deletion_scheduled_for')},
              disabled
  `);
}

/**
 * Enforces the contract's member credit checks (own account, closed, disabled,
 * frozen) in order on the locked member row.
 */
export function assertMemberEligibleForRewardPg(
  user: PgLockedMemberRow,
  adminEmail: string | undefined,
  options: { refuseClosedAccount: boolean; refuseDisabledAccount: boolean },
): void {
  assertNotOwnMemberCredit({
    adminEmail,
    memberEmail: user.email,
  });
  const memberState = {
    wallet_frozen: user.wallet_frozen,
    anonymized_at: user.anonymized_at ? fromUtcIso(user.anonymized_at) : null,
    deletion_scheduled_for: user.deletion_scheduled_for
      ? fromUtcIso(user.deletion_scheduled_for)
      : null,
    disabled: user.disabled,
  };
  if (
    (options.refuseClosedAccount || options.refuseDisabledAccount) &&
    isAccountClosed(memberState)
  ) {
    throw closedAccountCreditRefusal();
  }
  if (options.refuseDisabledAccount && isAccountDisabled(memberState)) {
    throw disabledAccountCreditRefusal();
  }
  if (isWalletFrozen(memberState)) {
    throw frozenWalletCreditRefusal();
  }
}

/**
 * Verifies no conversion, release, or other-member refusal holds `key`
 * inside the active transaction.
 */
export async function assertRewardKeyOpenPg(
  exec: PgQueryExecutor,
  tables: {
    releasesTable: PgRawSql;
    refusalsTable: PgRawSql;
  },
  key: string,
  memberHex: string,
): Promise<void> {
  const released = await exec.queryOne<{ id: string }>(pgSql`
    SELECT id
    FROM ${tables.releasesTable}
    WHERE idempotency_key = ${key}
    LIMIT 1
  `);
  if (released) {
    throw new ConflictException({
      code: REWARD_KEY_RELEASED,
      message: ADMIN_V2_REWARD_KEY_RELEASED_MESSAGE,
    });
  }
  const refusal = await exec.queryOne<{ user_id: string }>(pgSql`
    SELECT user_id
    FROM ${tables.refusalsTable}
    WHERE idempotency_key = ${key}
    LIMIT 1
  `);
  if (refusal && refusal.user_id.toLowerCase() !== memberHex.toLowerCase()) {
    throw new ConflictException({
      code: REWARD_KEY_HELD_FOR_ANOTHER_MEMBER,
      message: ADMIN_V2_REWARD_KEY_OTHER_MEMBER_MESSAGE,
    });
  }
}

export async function assertRewardKeyNotReleasedPg(
  exec: PgQueryExecutor,
  releasesTable: PgRawSql,
  key: string,
): Promise<void> {
  const released = await exec.queryOne<{ id: string }>(pgSql`
    SELECT id
    FROM ${releasesTable}
    WHERE idempotency_key = ${key}
    LIMIT 1
  `);
  if (released) {
    throw new ConflictException({
      code: REWARD_KEY_RELEASED,
      message: ADMIN_V2_REWARD_KEY_RELEASED_MESSAGE,
    });
  }
}

export async function conversionHoldsKeyPg(
  exec: PgQueryExecutor,
  conversionsTable: PgRawSql,
  key: string,
): Promise<boolean> {
  const row = await exec.queryOne<{ id: string }>(pgSql`
    SELECT id
    FROM ${conversionsTable}
    WHERE reward_idempotency_key = ${key}
    LIMIT 1
  `);
  return row !== null;
}

/**
 * Shared direct-`pg` implementation of `commitWalletAdjustmentWithOutcome`
 * for `PostgresRewardListAdapter` and `PostgresScheduledRewardPayoutAdapter`.
 */
export async function commitPgRewardAdjustmentWithOutcome(
  deps: {
    connection: PgConnection;
    db: PgQueryExecutor;
    schema?: string;
    usersTable: PgRawSql;
    walletAdjustmentsTable: PgRawSql;
    payoutRecordsTable: PgRawSql;
    activityTable: PgRawSql;
  },
  input: {
    userId: string;
    effect: WalletAdjustmentEffect;
    actor: Pick<AdminActor, 'id' | 'label' | 'email'>;
    idempotencyKey: string;
    adjustmentId: string;
    scheduledPayout?: {
      scheduled_id: string;
      pay_at: Date;
      late: boolean;
    };
    refuseClosedAccount: boolean;
    refuseDisabledAccount: boolean;
    beforeWrite: (exec: PgQueryExecutor) => Promise<void>;
    activity: (adjustmentId: string) => AppendActivityInput;
  },
): Promise<{ adjustmentId: string; created: boolean }> {
  const memberHex = requireObjectIdHex(input.userId, 'user id').toLowerCase();
  const memberId = new Types.ObjectId(memberHex);
  const adjustmentId = requireObjectIdHex(
    input.adjustmentId,
    'adjustment id',
  ).toLowerCase();
  const effectHash = walletAdjustmentEffectHash(input.effect);

  const poolDualWriteDb = createPgPayoutDualWriteDb(
    deps.db,
    deps.walletAdjustmentsTable,
    deps.payoutRecordsTable,
    deps.schema,
  );
  const payoutRecordMode = await resolvePayoutRecordDualWrite(poolDualWriteDb);

  let created = false;
  let committedId: string | undefined;

  await pgRunTransaction(deps.connection, async (tx) => {
    created = false;
    committedId = undefined;
    const exec = postgresExecutorOf(tx);

    const user = await lockNonMergedMemberPg(exec, deps.usersTable, memberHex);
    if (!user) {
      const owners = await pgMergedKeyOwners(exec, deps.usersTable, memberId);
      if (!owners) {
        throw new NotFoundException(`User ${input.userId} not found`);
      }
      const spent = await exec.queryOne<{
        id: string;
        idempotency_effect_hash: string;
      }>(pgSql`
        SELECT id, idempotency_effect_hash
        FROM ${deps.walletAdjustmentsTable}
        WHERE user_id = ANY(${owners}::text[])
          AND idempotency_key = ${input.idempotencyKey}
        LIMIT 1
      `);
      if (spent?.idempotency_effect_hash !== effectHash) {
        throw mergedAccountRefusal();
      }
      committedId = spent.id;
      return;
    }

    const existing = await exec.queryOne<{
      id: string;
      idempotency_effect_hash: string;
    }>(pgSql`
      SELECT id, idempotency_effect_hash
      FROM ${deps.walletAdjustmentsTable}
      WHERE user_id = ${memberHex}
        AND idempotency_key = ${input.idempotencyKey}
      LIMIT 1
    `);
    if (existing) {
      if (existing.idempotency_effect_hash !== effectHash) {
        throw new ConflictException(WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE);
      }
      committedId = existing.id;
      return;
    }

    await input.beforeWrite(exec);

    assertMemberEligibleForRewardPg(user, input.actor.email, {
      refuseClosedAccount: input.refuseClosedAccount,
      refuseDisabledAccount: input.refuseDisabledAccount,
    });

    const inserted = await exec.queryOne<{ id: string }>(pgSql`
      INSERT INTO ${deps.walletAdjustmentsTable} (
        id,
        user_id,
        type,
        amount,
        currency,
        reason,
        reward_kind,
        reference,
        admin_id,
        admin_name,
        idempotency_key,
        idempotency_effect_hash,
        scheduled_id,
        pay_at,
        late,
        created_at,
        updated_at
      ) VALUES (
        ${adjustmentId},
        ${memberHex},
        ${input.effect.type},
        ${String(input.effect.amount)}::numeric,
        ${input.effect.currency},
        ${input.effect.reason},
        ${input.effect.reward_kind ?? null},
        ${input.effect.reference ?? null},
        ${input.actor.id},
        ${input.actor.label},
        ${input.idempotencyKey},
        ${effectHash},
        ${input.scheduledPayout ? requireObjectIdHex(input.scheduledPayout.scheduled_id, 'scheduled id').toLowerCase() : null},
        ${input.scheduledPayout ? input.scheduledPayout.pay_at.toISOString() : null}::timestamptz,
        ${input.scheduledPayout ? input.scheduledPayout.late : null},
        now(),
        now()
      )
      RETURNING id
    `);
    if (!inserted) {
      throw new ConflictException('Wallet adjustment was not committed');
    }

    const activity = input.activity(inserted.id);
    await insertPgAdminActivity(exec, deps.activityTable, {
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

    created = true;
    committedId = inserted.id;

    if (payoutRecordMode === 'apply') {
      const txDualWriteDb = createPgPayoutDualWriteDb(
        exec,
        deps.walletAdjustmentsTable,
        deps.payoutRecordsTable,
        deps.schema,
      );
      await recordPayoutSource(
        txDualWriteDb,
        {
          origin: 'walletadjustments',
          match: { _id: new Types.ObjectId(inserted.id) },
        },
        { mode: 'apply', now: new Date() },
      );
    }
  });

  if (!committedId) {
    throw new ConflictException('Wallet adjustment was not committed');
  }
  if (created && payoutRecordMode === 'dry-run') {
    await recordPayoutAfterWrite(
      poolDualWriteDb,
      {
        origin: 'walletadjustments',
        match: { _id: new Types.ObjectId(committedId) },
      },
      'dry-run',
    );
  }
  return { adjustmentId: committedId, created };
}
