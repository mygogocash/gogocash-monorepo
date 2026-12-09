import { randomUUID } from 'node:crypto';

import { Types } from 'mongoose';

import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import {
  isPgUniqueViolation,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { conversionLifecyclePayloadHash } from 'src/quest-task-engine/conversion-lifecycle.service';
import {
  MergedAccountUnresolvedError,
  resolveMergedUserId,
  type MergeLinkRow,
} from 'src/user/merged-account';
import { affSub1ForUserId } from 'src/withdraw/conversion-user-id.util';

import { utcCol } from '../admin-b2-pg.helpers';
import type { AdminActivityService } from '../activity/admin-activity.service';
import {
  MEMBER_MERGE_LATE_SWEEP_SETTLE_MS,
  type MemberMergeLateSweepResult,
} from './member-merge-late-sweep';
import { memberMergeLateMoved } from './member-merge-late-trail';
import { MemberMergeLateSweepPort } from './member-merge-late-sweep.port';
import {
  MEMBER_MERGE_MOVED_IDS_CAP,
  memberMergeConversionPatch,
  type MemberMergeLatePass,
  type MemberMergeTrailCollection,
} from './member-merge-record-movers';

const MEMBER_MERGE_LATE_SWEEP_LEASE_MS = 5 * 60_000;
const MEMBER_MERGE_LATE_SWEEP_BATCH = 20;
const MEMBER_MERGE_LATE_SWEEP_PASSES = 3;
const MEMBER_MERGE_LATE_ROWS_ACTIVITY_ACTION =
  'member.accounts_merged_late_rows';
const MEMBER_MERGE_SYSTEM_ACTOR_ID = 'member-merge';

type LeasedMergeRow = {
  id: string;
  merge_id: string;
  kept_user_id: string;
  closed_user_id: string;
  late_sweep_attempts: number | null;
};

type PgConversionSweepRow = {
  id: string;
  conversion_id: string | number;
  provider_conversion_id: string | null;
  provider_account: string | null;
  offer_id: string | number;
  catalog_offer_id: string | number | null;
  catalog_offer_source: string | null;
  catalog_max_cap: string | number | null;
  catalog_currency: string | null;
  catalog_policy_version: number | null;
  merchant_id: string | number;
  source: string | null;
  aff_sub1: string | null;
  adv_sub2: string | null;
  user_id: string | null;
  user_id_kind: string | null;
  user_id_raw: unknown;
  merged_from_user_id: string | null;
  conversion_status: string;
  datetime_conversion: string | null;
  currency: string;
  sale_amount: string | number;
  payout: string | number;
  base_payout: string | number | null;
  bonus_payout: string | number | null;
  activation_event_id: string | null;
  attribution_source: string | null;
  quest_synthetic_reward: boolean | null;
  admin_manual_effect_hash: string | null;
  lifecycle_transition_version: string | number | null;
  lifecycle_payload_hash: string | null;
  stored_null_keys: string[] | null;
  stored_absent_keys: string[] | null;
};

function errorName(error: unknown): string {
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name ? name.slice(0, 80) : 'Error';
}

function toLifecycleNumber(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  const num = Number(value);
  return Number.isFinite(num) ? num : value;
}

function mapSweepConversionRow(
  row: PgConversionSweepRow,
): Record<string, unknown> & { _id: Types.ObjectId } {
  const storedNulls = new Set(row.stored_null_keys ?? []);
  const storedAbsents = new Set(row.stored_absent_keys ?? []);
  const mapped: Record<string, unknown> & { _id: Types.ObjectId } = {
    _id: new Types.ObjectId(row.id),
    conversion_id: Number(row.conversion_id),
    offer_id: Number(row.offer_id),
    merchant_id: Number(row.merchant_id),
    conversion_status: row.conversion_status,
    currency: row.currency,
    sale_amount: Number(row.sale_amount),
    payout: Number(row.payout),
  };

  if (row.user_id_kind === 'absent' || storedAbsents.has('user_id')) {
    // omitted
  } else if (row.user_id_kind === 'null' || storedNulls.has('user_id')) {
    mapped.user_id = null;
  } else if (row.user_id_kind === 'string') {
    mapped.user_id =
      row.user_id_raw !== null && row.user_id_raw !== undefined
        ? String(row.user_id_raw)
        : (row.user_id ?? '');
  } else if (row.user_id !== null) {
    mapped.user_id = new Types.ObjectId(row.user_id);
  }

  if (row.aff_sub1 !== null) mapped.aff_sub1 = row.aff_sub1;
  else if (storedNulls.has('aff_sub1')) mapped.aff_sub1 = null;

  if (row.merged_from_user_id !== null) {
    mapped.merged_from_user_id = new Types.ObjectId(row.merged_from_user_id);
  } else if (storedNulls.has('merged_from_user_id')) {
    mapped.merged_from_user_id = null;
  }

  if (row.datetime_conversion !== null) {
    mapped.datetime_conversion = new Date(row.datetime_conversion);
  }
  if (row.source !== null) mapped.source = row.source;
  if (row.provider_conversion_id !== null) {
    mapped.provider_conversion_id = row.provider_conversion_id;
  }
  if (row.provider_account !== null) {
    mapped.provider_account = row.provider_account;
  }
  if (row.adv_sub2 !== null) mapped.adv_sub2 = row.adv_sub2;
  if (row.base_payout !== null) {
    mapped.base_payout = toLifecycleNumber(row.base_payout);
  }
  if (row.bonus_payout !== null) {
    mapped.bonus_payout = toLifecycleNumber(row.bonus_payout);
  }
  if (row.catalog_offer_id !== null) {
    mapped.catalog_offer_id = toLifecycleNumber(row.catalog_offer_id);
  }
  if (row.catalog_offer_source !== null) {
    mapped.catalog_offer_source = row.catalog_offer_source;
  }
  if (row.catalog_max_cap !== null) {
    mapped.catalog_max_cap = toLifecycleNumber(row.catalog_max_cap);
  }
  if (row.catalog_currency !== null) {
    mapped.catalog_currency = row.catalog_currency;
  }
  if (row.catalog_policy_version !== null) {
    mapped.catalog_policy_version = row.catalog_policy_version;
  }
  if (row.activation_event_id !== null) {
    mapped.activation_event_id = row.activation_event_id;
  }
  if (row.attribution_source !== null) {
    mapped.attribution_source = row.attribution_source;
  }
  if (row.quest_synthetic_reward !== null) {
    mapped.quest_synthetic_reward = row.quest_synthetic_reward;
  }
  if (row.admin_manual_effect_hash !== null) {
    mapped.admin_manual_effect_hash = row.admin_manual_effect_hash;
  }
  if (row.lifecycle_transition_version !== null) {
    mapped.lifecycle_transition_version = Number(
      row.lifecycle_transition_version,
    );
  }
  if (row.lifecycle_payload_hash !== null) {
    mapped.lifecycle_payload_hash = row.lifecycle_payload_hash;
  }
  return mapped;
}

/**
 * Direct-`pg` PostgreSQL implementation of {@link MemberMergeLateSweepPort}
 * backed by `member_merges` (`0053`), `users` (`0005`+`0055`), `conversions`
 * (`0006`+`0055`), `wallet_adjustments` (`0007`), and `AdminActivityService`.
 */
export class PostgresMemberMergeLateSweepAdapter extends MemberMergeLateSweepPort {
  private readonly db: PgQueryExecutor;
  private readonly mergesTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;
  private readonly walletAdjustmentsTable: PgRawSql;

  constructor(
    connection: PgConnection,
    private readonly adminActivity: Pick<
      AdminActivityService,
      'appendRequired'
    >,
    schema?: string,
  ) {
    super();
    if (schema !== undefined) assertSchemaName(schema);
    this.db = toPgExecutor(connection);
    this.mergesTable = pgTable('member_merges', schema);
    this.usersTable = pgTable('users', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.walletAdjustmentsTable = pgTable('wallet_adjustments', schema);
  }

  private async resolveEndpoints(
    keptId: Types.ObjectId,
    closedId: Types.ObjectId,
  ): Promise<Types.ObjectId> {
    const load = async (id: Types.ObjectId): Promise<MergeLinkRow | null> => {
      const hex = id.toHexString().toLowerCase();
      const row = await this.db.queryOne<{
        id: string;
        merged_into_user_id: string | null;
        merged_into_user_id_raw: unknown;
      }>(pgSql`
        SELECT id, merged_into_user_id, merged_into_user_id_raw
        FROM ${this.usersTable}
        WHERE id = ${hex}
        LIMIT 1
      `);
      if (!row) return null;
      const mergedInto =
        row.merged_into_user_id_raw !== null &&
        row.merged_into_user_id_raw !== undefined
          ? row.merged_into_user_id_raw
          : row.merged_into_user_id !== null
            ? new Types.ObjectId(row.merged_into_user_id)
            : undefined;
      return {
        _id: new Types.ObjectId(row.id),
        ...(mergedInto !== undefined
          ? { merged_into_user_id: mergedInto }
          : {}),
      };
    };

    let target: Types.ObjectId;
    let closedEnd: Types.ObjectId;
    try {
      target = await resolveMergedUserId(keptId, load);
      closedEnd = await resolveMergedUserId(closedId, load);
    } catch (error) {
      if (error instanceof MergedAccountUnresolvedError) {
        throw new Error('member merge: a merge chain cannot be followed');
      }
      throw error;
    }
    if (closedEnd.equals(closedId) || !closedEnd.equals(target)) {
      throw new Error(
        'member merge: the closed account no longer points into the kept account',
      );
    }
    return target;
  }

  private async moveLateConversions(
    closedId: Types.ObjectId,
    targetId: Types.ObjectId,
  ): Promise<{ found: number; movedIds: string[] }> {
    const closedHex = closedId.toHexString().toLowerCase();
    const closedAffSub1 = affSub1ForUserId(closedId);
    const rawJson = JSON.stringify(closedHex);
    const rows = await this.db.query<PgConversionSweepRow>(pgSql`
      SELECT
        id,
        conversion_id,
        provider_conversion_id,
        provider_account,
        offer_id,
        catalog_offer_id,
        catalog_offer_source,
        catalog_max_cap,
        catalog_currency,
        catalog_policy_version,
        merchant_id,
        source,
        aff_sub1,
        adv_sub2,
        user_id,
        user_id_kind,
        user_id_raw,
        merged_from_user_id,
        conversion_status,
        ${utcCol('datetime_conversion')},
        currency,
        sale_amount,
        payout,
        base_payout,
        bonus_payout,
        activation_event_id,
        attribution_source,
        quest_synthetic_reward,
        admin_manual_effect_hash,
        lifecycle_transition_version,
        lifecycle_payload_hash,
        stored_null_keys,
        stored_absent_keys
      FROM ${this.conversionsTable}
      WHERE user_id = ${closedHex}
        OR (user_id_raw IS NOT NULL AND user_id_raw = ${rawJson}::jsonb)
        OR aff_sub1 = ${closedAffSub1}
      ORDER BY id ASC
    `);

    const movedIds: string[] = [];
    for (const row of rows) {
      const mapped = mapSweepConversionRow(row);
      const { set } = memberMergeConversionPatch(mapped, closedId, targetId);
      if (Object.keys(set).length === 0) {
        throw new Error(
          'member merge: a conversion of the closed account has no owner to move',
        );
      }

      const targetHex = targetId.toHexString().toLowerCase();
      const nextUserId = set.user_id !== undefined ? targetHex : row.user_id;
      const nextUserIdKind =
        set.user_id !== undefined
          ? row.user_id_kind === 'string'
            ? 'string'
            : 'objectid'
          : row.user_id_kind;
      const nextUserIdRaw = set.user_id !== undefined ? null : row.user_id_raw;
      const nextAffSub1 =
        set.aff_sub1 !== undefined ? String(set.aff_sub1) : row.aff_sub1;
      const nextMergedFrom =
        set.merged_from_user_id !== undefined
          ? String(set.merged_from_user_id).toLowerCase()
          : row.merged_from_user_id;
      const nextHash =
        typeof set.lifecycle_payload_hash === 'string'
          ? set.lifecycle_payload_hash
          : row.lifecycle_payload_hash;
      const writtenKeys: string[] = ['updatedAt', 'updated_at'];
      if (set.user_id !== undefined) writtenKeys.push('user_id');
      if (set.aff_sub1 !== undefined) writtenKeys.push('aff_sub1');
      if (set.merged_from_user_id !== undefined) {
        writtenKeys.push('merged_from_user_id');
      }
      const writtenKeySet = new Set(writtenKeys);
      const nextAbsent = Array.isArray(row.stored_absent_keys)
        ? (() => {
            const filtered = row.stored_absent_keys.filter(
              (key) => !writtenKeySet.has(key),
            );
            return filtered.length > 0 ? filtered : null;
          })()
        : row.stored_absent_keys;
      const nextNulls = Array.isArray(row.stored_null_keys)
        ? (() => {
            const filtered = row.stored_null_keys.filter(
              (key) => !writtenKeySet.has(key),
            );
            return filtered.length > 0 ? filtered : null;
          })()
        : row.stored_null_keys;

      // Also verify hash integrity parity when conversionLifecyclePayloadHash was recalculated.
      if (
        typeof set.lifecycle_payload_hash === 'string' &&
        row.lifecycle_payload_hash !== null &&
        conversionLifecyclePayloadHash(mapped) !== row.lifecycle_payload_hash
      ) {
        throw new Error('Unexpected conversion lifecycle hash mismatch');
      }

      try {
        const updated = await this.db.execute(pgSql`
          UPDATE ${this.conversionsTable}
          SET
            user_id = ${nextUserId},
            user_id_kind = ${nextUserIdKind},
            user_id_raw = ${nextUserIdRaw !== null && nextUserIdRaw !== undefined ? JSON.stringify(nextUserIdRaw) : null}::jsonb,
            aff_sub1 = ${nextAffSub1},
            merged_from_user_id = ${nextMergedFrom},
            lifecycle_payload_hash = ${nextHash},
            stored_absent_keys = ${nextAbsent}::text[],
            stored_null_keys = ${nextNulls}::text[]
          WHERE id = ${row.id}
            AND user_id IS NOT DISTINCT FROM ${row.user_id}
            AND user_id_kind IS NOT DISTINCT FROM ${row.user_id_kind}
            AND aff_sub1 IS NOT DISTINCT FROM ${row.aff_sub1}
            AND lifecycle_transition_version IS NOT DISTINCT FROM ${row.lifecycle_transition_version}
            AND lifecycle_payload_hash IS NOT DISTINCT FROM ${row.lifecycle_payload_hash}
        `);
        if (updated === 1) {
          movedIds.push(row.id);
        }
      } catch (error) {
        if (isPgUniqueViolation(error)) {
          throw new Error('member merge: conversions conflict');
        }
        throw error;
      }
    }
    return { found: rows.length, movedIds };
  }

  private async moveLateWalletAdjustments(
    closedId: Types.ObjectId,
    targetId: Types.ObjectId,
  ): Promise<{ found: number; movedIds: string[] }> {
    const closedHex = closedId.toHexString().toLowerCase();
    const targetHex = targetId.toHexString().toLowerCase();
    const rows = await this.db.query<{ id: string; user_id: string }>(pgSql`
      SELECT id, user_id
      FROM ${this.walletAdjustmentsTable}
      WHERE user_id = ${closedHex}
      ORDER BY id ASC
    `);
    const movedIds: string[] = [];
    for (const row of rows) {
      try {
        const updated = await this.db.execute(pgSql`
          UPDATE ${this.walletAdjustmentsTable}
          SET user_id = ${targetHex}
          WHERE id = ${row.id}
            AND user_id = ${row.user_id}
        `);
        if (updated === 1) movedIds.push(row.id);
      } catch (error) {
        if (isPgUniqueViolation(error)) {
          throw new Error('member merge: walletadjustments conflict');
        }
        throw error;
      }
    }
    return { found: rows.length, movedIds };
  }

  private async recordLateMoves(input: {
    mergeId: string;
    keptId: Types.ObjectId;
    closedId: Types.ObjectId;
    moved: Partial<Record<MemberMergeTrailCollection, string[]>>;
  }): Promise<void> {
    const entries = (
      Object.entries(input.moved) as [MemberMergeTrailCollection, string[]][]
    ).filter(([, ids]) => ids.length > 0);
    const total = entries.reduce((sum, [, ids]) => sum + ids.length, 0);
    if (total === 0) return;

    const current = await this.db.queryOne<{
      audit: Record<string, unknown> | null;
      moved_ids: Record<string, unknown[]> | null;
      moved_ids_truncated: string[] | null;
    }>(pgSql`
      SELECT audit, moved_ids, moved_ids_truncated
      FROM ${this.mergesTable}
      WHERE merge_id = ${input.mergeId}
      LIMIT 1
    `);
    if (!current) {
      throw new Error(
        'member merge: the merge record of a late move is missing',
      );
    }

    const nextAudit: Record<string, unknown> = { ...(current.audit ?? {}) };
    const existingMovedCounts =
      nextAudit.moved &&
      typeof nextAudit.moved === 'object' &&
      !Array.isArray(nextAudit.moved)
        ? { ...(nextAudit.moved as Record<string, number>) }
        : {};
    const nextMovedIds: Record<string, unknown[]> = {
      ...(current.moved_ids ?? {}),
    };
    const truncatedSet = new Set<string>(current.moved_ids_truncated ?? []);
    const listed: Record<string, string[]> = {};

    for (const [name, ids] of entries) {
      existingMovedCounts[name] = (existingMovedCounts[name] ?? 0) + ids.length;
      const haveList = Array.isArray(nextMovedIds[name])
        ? [...nextMovedIds[name]]
        : [];
      const room = Math.max(0, MEMBER_MERGE_MOVED_IDS_CAP - haveList.length);
      if (ids.length > room) truncatedSet.add(name);
      if (room > 0) {
        nextMovedIds[name] = [...haveList, ...ids.slice(0, room)];
      }
      listed[name] = ids.slice(0, MEMBER_MERGE_MOVED_IDS_CAP);
    }
    nextAudit.moved = existingMovedCounts;

    const updated = await this.db.execute(pgSql`
      UPDATE ${this.mergesTable}
      SET
        audit = ${JSON.stringify(nextAudit)}::jsonb,
        moved_ids = ${JSON.stringify(nextMovedIds)}::jsonb,
        moved_ids_truncated = ${truncatedSet.size > 0 ? [...truncatedSet] : null}::text[]
      WHERE merge_id = ${input.mergeId}
    `);
    if (updated !== 1) {
      throw new Error(
        'member merge: the merge record of a late move is missing',
      );
    }

    await this.adminActivity.appendRequired({
      actor_type: 'system',
      actor_id: MEMBER_MERGE_SYSTEM_ACTOR_ID,
      action: MEMBER_MERGE_LATE_ROWS_ACTIVITY_ACTION,
      entity_type: 'user',
      entity_id: input.keptId.toHexString(),
      summary: `Moved ${total} late record(s) of a merged account`,
      metadata: {
        merge_id: input.mergeId,
        kept_user_id: input.keptId.toHexString(),
        closed_user_id: input.closedId.toHexString(),
        source: 'late_sweep',
        moved: Object.fromEntries(
          entries.map(([name, ids]) => [name, ids.length]),
        ),
        moved_ids: listed,
      },
    });
  }

  async sweepDue(now: Date = new Date()): Promise<MemberMergeLateSweepResult> {
    const settledBeforeIso = new Date(
      now.getTime() - MEMBER_MERGE_LATE_SWEEP_SETTLE_MS,
    ).toISOString();
    const nowIso = now.toISOString();
    const leaseUntilIso = new Date(
      now.getTime() + MEMBER_MERGE_LATE_SWEEP_LEASE_MS,
    ).toISOString();

    const result: MemberMergeLateSweepResult = {
      swept: 0,
      cleared: 0,
      moved: 0,
      failures: [],
    };
    const seen: string[] = [];

    while (result.swept < MEMBER_MERGE_LATE_SWEEP_BATCH) {
      const token = randomUUID();
      const record = await this.db.queryOne<LeasedMergeRow>(pgSql`
        WITH candidate AS (
          SELECT id
          FROM ${this.mergesTable}
          WHERE status = 'done'
            AND late_sweep_due IS TRUE
            AND merged_at <= ${settledBeforeIso}::timestamptz
            AND NOT (id = ANY(${seen}::text[]))
            AND (
              late_sweep_lease_until IS NULL
              OR late_sweep_lease_until <= ${nowIso}::timestamptz
            )
          ORDER BY merged_at ASC, id ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE ${this.mergesTable} AS m
        SET
          late_sweep_lease_until = ${leaseUntilIso}::timestamptz,
          late_sweep_lease_token = ${token},
          late_sweep_attempts = COALESCE(m.late_sweep_attempts, 0) + 1
        FROM candidate
        WHERE m.id = candidate.id
        RETURNING
          m.id,
          m.merge_id,
          m.kept_user_id,
          m.closed_user_id,
          m.late_sweep_attempts
      `);
      if (!record) break;

      seen.push(record.id);
      result.swept += 1;

      try {
        let clean = false;
        let moved = 0;
        const keptOid = new Types.ObjectId(record.kept_user_id);
        const closedOid = new Types.ObjectId(record.closed_user_id);

        for (
          let pass = 0;
          pass < MEMBER_MERGE_LATE_SWEEP_PASSES && !clean;
          pass += 1
        ) {
          const targetOid = await this.resolveEndpoints(keptOid, closedOid);
          const conv = await this.moveLateConversions(closedOid, targetOid);
          const lines = await this.moveLateWalletAdjustments(
            closedOid,
            targetOid,
          );
          const found = conv.found + lines.found;
          const latePass: MemberMergeLatePass = {
            found,
            moved: {
              conversions: conv.movedIds,
              walletadjustments: lines.movedIds,
            },
          };
          await this.recordLateMoves({
            mergeId: record.merge_id,
            keptId: keptOid,
            closedId: closedOid,
            moved: memberMergeLateMoved([latePass]),
          });
          moved += found;
          clean = found === 0;
        }

        result.moved += moved;
        if (clean) {
          await this.db.execute(pgSql`
            UPDATE ${this.mergesTable}
            SET
              late_sweep_due = FALSE,
              late_sweep_cleared_at = ${nowIso}::timestamptz,
              late_sweep_last_error = NULL,
              late_sweep_lease_until = NULL,
              late_sweep_lease_token = NULL,
              late_sweep_moved = COALESCE(late_sweep_moved, 0) + ${moved}
            WHERE id = ${record.id}
              AND late_sweep_lease_token = ${token}
          `);
          result.cleared += 1;
        } else {
          await this.db.execute(pgSql`
            UPDATE ${this.mergesTable}
            SET
              late_sweep_last_error = NULL,
              late_sweep_lease_until = NULL,
              late_sweep_lease_token = NULL,
              late_sweep_moved = COALESCE(late_sweep_moved, 0) + ${moved}
            WHERE id = ${record.id}
              AND late_sweep_lease_token = ${token}
          `);
        }
      } catch (error) {
        const name = errorName(error);
        result.failures.push({
          mergeId: record.merge_id,
          attempts: Number(record.late_sweep_attempts ?? 1),
          error: name,
        });
        await this.db.execute(pgSql`
          UPDATE ${this.mergesTable}
          SET
            late_sweep_last_error = ${name},
            late_sweep_lease_until = NULL,
            late_sweep_lease_token = NULL
          WHERE id = ${record.id}
            AND late_sweep_lease_token = ${token}
        `);
      }
    }

    return result;
  }
}
