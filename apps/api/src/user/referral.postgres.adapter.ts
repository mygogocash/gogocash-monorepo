import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  toPgPoolExecutor,
} from '../data-access/postgres/pg-sql';
import type { ReferralMemberStep } from './referral-member-step';
import {
  type ReferralCodeAllocation,
  type ReferralCodeEntryRow,
  type ReferralFunnelCell,
  type ReferralLinkOpenRow,
  ReferralPort,
  type ReferralProgrammeHoldRow,
  type ReferralTrailEntry,
  type ReferralVisitConversion,
  type ReferralVisitRow,
  type ReferralVisitStepsBefore,
  type ReferralVisitStepWrite,
} from './referral.port';

type VisitDbRow = {
  id: string;
  view_id: string;
  referral_code: string;
  link_shape: string | null;
  device: string;
  consent_granted: boolean;
  steps_reached: string[];
  trail: unknown;
  first_seen_at: Date;
  last_seen_at: Date;
  converted_user_id: string | null;
  converted_at: Date | null;
  expires_at: Date | null;
  extra: unknown;
};

type ProgrammeHoldDbRow = {
  id: string;
  referral_bonus_paused: boolean | null;
  extra: unknown;
};

function getExtra(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function decodeTrail(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;
  return raw.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const entry = item as Record<string, unknown>;
    const copy: Record<string, unknown> = { ...entry };
    if (typeof copy.at === 'string') {
      copy.at = new Date(copy.at);
    }
    return copy;
  });
}

function encodeTrailEntry(entry: { at: Date; step: string }) {
  return { at: entry.at.toISOString(), step: entry.step };
}

function mapVisitRow(row: VisitDbRow): ReferralVisitRow {
  const extra = getExtra(row.extra);
  const absent = new Set(
    Array.isArray(extra.absent_keys) ? (extra.absent_keys as string[]) : [],
  );

  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };

  if (!absent.has('view_id')) out.view_id = row.view_id;
  if (!absent.has('referral_code')) out.referral_code = row.referral_code;
  if (row.link_shape !== null && !absent.has('link_shape')) {
    out.link_shape = row.link_shape;
  }
  if (!absent.has('device')) out.device = row.device;
  if (!absent.has('consent_granted')) out.consent_granted = row.consent_granted;
  if (!absent.has('steps_reached')) out.steps_reached = [...row.steps_reached];
  if (!absent.has('trail')) out.trail = decodeTrail(row.trail);
  if (!absent.has('first_seen_at')) {
    out.first_seen_at =
      extra.first_seen_at_kind === 'raw'
        ? extra.first_seen_at_raw
        : row.first_seen_at;
  }
  if (!absent.has('last_seen_at')) out.last_seen_at = row.last_seen_at;

  if (extra.converted_user_id_is_null === true) {
    out.converted_user_id = null;
  } else if (row.converted_user_id !== null) {
    out.converted_user_id =
      extra.converted_user_id_kind === 'string'
        ? row.converted_user_id
        : new Types.ObjectId(row.converted_user_id);
  }

  if (row.converted_at !== null) out.converted_at = row.converted_at;
  if (row.expires_at !== null) out.expires_at = row.expires_at;

  return out as unknown as ReferralVisitRow;
}

function isPgUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === '23505'
  );
}

@Injectable()
export class PostgresReferralAdapter extends ReferralPort {
  private readonly visitsTable;
  private readonly programmesTable;
  private readonly usersTable;
  private readonly funnelDaysTable;
  private readonly linkOpensTable;
  private readonly codeEntriesTable;

  constructor(
    private readonly pool: Pool,
    private readonly schema?: string,
  ) {
    super();
    this.visitsTable = pgTable('referralvisits', schema);
    this.programmesTable = pgTable('referralprogrammes', schema);
    this.usersTable = pgTable('users', schema);
    this.funnelDaysTable = pgTable('referralfunneldays', schema);
    this.linkOpensTable = pgTable('referrallinkopens', schema);
    this.codeEntriesTable = pgTable('referralcodeentries', schema);
  }

  async findVisitsConvertedBy(
    userId: Types.ObjectId,
  ): Promise<ReferralVisitRow[]> {
    const exec = toPgPoolExecutor(this.pool);
    const rows = await exec.query<VisitDbRow>(pgSql`
      SELECT
        id, view_id, referral_code, link_shape, device, consent_granted,
        steps_reached, trail, first_seen_at, last_seen_at,
        converted_user_id, converted_at, expires_at, extra
      FROM ${this.visitsTable}
      WHERE converted_user_id = ${userId.toHexString()}
        AND COALESCE(extra->>'converted_user_id_kind', 'objectid') = 'objectid'
    `);
    return rows.map(mapVisitRow);
  }

  async findAnonymousVisitsOfView(viewId: string): Promise<ReferralVisitRow[]> {
    const exec = toPgPoolExecutor(this.pool);
    const rows = await exec.query<VisitDbRow>(pgSql`
      SELECT
        id, view_id, referral_code, link_shape, device, consent_granted,
        steps_reached, trail, first_seen_at, last_seen_at,
        converted_user_id, converted_at, expires_at, extra
      FROM ${this.visitsTable}
      WHERE view_id = ${viewId}
        AND converted_user_id IS NULL
        AND COALESCE((extra->>'converted_user_id_is_null')::boolean, false) = false
    `);
    return rows.map(mapVisitRow);
  }

  async listConvertedMemberIds(): Promise<unknown[]> {
    const exec = toPgPoolExecutor(this.pool);
    const rows = await exec.query<{
      converted_user_id: string | null;
      kind: string | null;
      is_null: boolean | null;
    }>(pgSql`
      SELECT DISTINCT
        converted_user_id,
        extra->>'converted_user_id_kind' AS kind,
        (extra->>'converted_user_id_is_null')::boolean AS is_null
      FROM ${this.visitsTable}
      WHERE converted_user_id IS NOT NULL
         OR COALESCE((extra->>'converted_user_id_is_null')::boolean, false) = true
    `);

    return rows.map((row) => {
      if (row.is_null === true || row.converted_user_id === null) return null;
      if (row.kind === 'string') return row.converted_user_id;
      return new Types.ObjectId(row.converted_user_id);
    });
  }

  async readProgrammePayoutHold(): Promise<ReferralProgrammeHoldRow | null> {
    const exec = toPgPoolExecutor(this.pool);
    const row = await exec.queryOne<ProgrammeHoldDbRow>(pgSql`
      SELECT id, referral_bonus_paused, extra
      FROM ${this.programmesTable}
      ORDER BY ctid ASC
      LIMIT 1
    `);
    if (!row) return null;
    const extra = getExtra(row.extra);
    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(row.id),
    };
    if (Object.prototype.hasOwnProperty.call(extra, 'referral_bonus_paused')) {
      out.referral_bonus_paused = extra.referral_bonus_paused;
    } else if (row.referral_bonus_paused !== null) {
      out.referral_bonus_paused = row.referral_bonus_paused;
    }
    return out as unknown as ReferralProgrammeHoldRow;
  }

  async writeVisitStep(
    write: ReferralVisitStepWrite,
  ): Promise<ReferralVisitStepsBefore | null> {
    const hasConnect = typeof this.pool.connect === 'function';
    const client = hasConnect ? await this.pool.connect() : null;
    const exec = client ? toPgExecutor(client) : toPgPoolExecutor(this.pool);

    try {
      if (client) {
        if (this.schema) {
          await client.query(`SET search_path TO "${this.schema}"`);
        }
        await client.query('BEGIN');
      }

      let existing = await exec.queryOne<{
        id: string;
        steps_reached: string[];
        trail: unknown;
        converted_user_id: string | null;
        extra: unknown;
      }>(pgSql`
        SELECT id, steps_reached, trail, converted_user_id, extra
        FROM ${this.visitsTable}
        WHERE view_id = ${write.key.view_id}
          AND referral_code = ${write.key.referral_code}
        FOR UPDATE
      `);

      if (!existing) {
        const newId = new Types.ObjectId().toHexString();
        const initialTrail =
          write.trailCap !== null
            ? [encodeTrailEntry({ at: write.at, step: write.step })].slice(
                -write.trailCap,
              )
            : [];
        const inserted = await exec.queryOne<{ id: string }>(pgSql`
          INSERT INTO ${this.visitsTable} (
            id,
            view_id,
            referral_code,
            link_shape,
            device,
            consent_granted,
            steps_reached,
            trail,
            first_seen_at,
            last_seen_at,
            expires_at,
            created_at,
            updated_at
          )
          VALUES (
            ${newId},
            ${write.key.view_id},
            ${write.key.referral_code},
            ${write.visitor.link_shape},
            ${write.device},
            ${write.consent_granted},
            ${[write.step]}::text[],
            ${JSON.stringify(initialTrail)}::jsonb,
            ${write.visitor.first_seen_at},
            ${write.at},
            ${write.visitor.expires_at},
            ${write.at},
            ${write.at}
          )
          ON CONFLICT (view_id, referral_code) DO NOTHING
          RETURNING id
        `);

        if (inserted) {
          if (client) await client.query('COMMIT');
          return null;
        }

        existing = await exec.queryOne<{
          id: string;
          steps_reached: string[];
          trail: unknown;
          converted_user_id: string | null;
          extra: unknown;
        }>(pgSql`
          SELECT id, steps_reached, trail, converted_user_id, extra
          FROM ${this.visitsTable}
          WHERE view_id = ${write.key.view_id}
            AND referral_code = ${write.key.referral_code}
          FOR UPDATE
        `);
      }

      if (!existing) {
        if (client) await client.query('COMMIT');
        return null;
      }

      const extra = getExtra(existing.extra);
      const absent = new Set(
        Array.isArray(extra.absent_keys) ? (extra.absent_keys as string[]) : [],
      );
      const beforeSteps = absent.has('steps_reached')
        ? undefined
        : [...existing.steps_reached];

      const nextSteps = existing.steps_reached.includes(write.step)
        ? [...existing.steps_reached]
        : [...existing.steps_reached, write.step];

      let nextTrail = Array.isArray(existing.trail)
        ? [...(existing.trail as unknown[])]
        : [];
      if (write.trailCap !== null) {
        nextTrail.push(encodeTrailEntry({ at: write.at, step: write.step }));
        if (nextTrail.length > write.trailCap) {
          nextTrail = nextTrail.slice(-write.trailCap);
        }
      }

      const remainingAbsent = [...absent].filter(
        (k) =>
          k !== 'steps_reached' &&
          k !== 'device' &&
          k !== 'consent_granted' &&
          k !== 'last_seen_at' &&
          (write.trailCap === null || k !== 'trail'),
      );
      if (remainingAbsent.length > 0) {
        extra.absent_keys = remainingAbsent;
      } else {
        delete extra.absent_keys;
      }
      const nextExtra =
        Object.keys(extra).length > 0 ? JSON.stringify(extra) : null;

      if (existing.converted_user_id !== null) {
        await exec.execute(pgSql`
          UPDATE ${this.visitsTable}
          SET
            consent_granted = ${write.consent_granted},
            device = ${write.device},
            last_seen_at = ${write.at},
            steps_reached = ${nextSteps}::text[],
            trail = ${JSON.stringify(nextTrail)}::jsonb,
            extra = ${nextExtra}::jsonb,
            updated_at = ${write.at}
          WHERE id = ${existing.id}
        `);
      } else {
        await exec.execute(pgSql`
          UPDATE ${this.visitsTable}
          SET
            consent_granted = ${write.consent_granted},
            device = ${write.device},
            last_seen_at = ${write.at},
            expires_at = ${write.visitor.expires_at},
            steps_reached = ${nextSteps}::text[],
            trail = ${JSON.stringify(nextTrail)}::jsonb,
            extra = ${nextExtra}::jsonb,
            updated_at = ${write.at}
          WHERE id = ${existing.id}
        `);
      }

      if (client) await client.query('COMMIT');
      return { steps_reached: beforeSteps };
    } catch (error) {
      if (client) {
        await client.query('ROLLBACK').catch(() => undefined);
      }
      throw error;
    } finally {
      client?.release();
    }
  }

  async addConvertedVisitStep(
    userId: Types.ObjectId,
    step: ReferralMemberStep,
    at: Date,
  ): Promise<void> {
    const exec = toPgPoolExecutor(this.pool);
    await exec.execute(pgSql`
      UPDATE ${this.visitsTable}
      SET
        steps_reached = CASE
          WHEN ${step} = ANY(steps_reached) THEN steps_reached
          ELSE array_append(steps_reached, ${step})
        END,
        last_seen_at = ${at},
        updated_at = ${at},
        extra = CASE
          WHEN extra IS NULL OR NOT (extra ? 'absent_keys') THEN extra
          ELSE CASE
            WHEN (
              SELECT COUNT(*)
              FROM jsonb_array_elements_text(extra->'absent_keys') AS k
              WHERE k NOT IN ('steps_reached', 'last_seen_at')
            ) = 0
            THEN NULLIF(extra - 'absent_keys', '{}'::jsonb)
            ELSE jsonb_set(
              extra,
              '{absent_keys}',
              (
                SELECT jsonb_agg(k)
                FROM jsonb_array_elements_text(extra->'absent_keys') AS k
                WHERE k NOT IN ('steps_reached', 'last_seen_at')
              )
            )
          END
        END
      WHERE converted_user_id = ${userId.toHexString()}
        AND COALESCE(extra->>'converted_user_id_kind', 'objectid') = 'objectid'
    `);
  }

  async appendConsentedConvertedTrail(
    userId: Types.ObjectId,
    entry: ReferralTrailEntry,
    keep: number,
  ): Promise<void> {
    const exec = toPgPoolExecutor(this.pool);
    const encoded = JSON.stringify([encodeTrailEntry(entry)]);
    await exec.execute(pgSql`
      UPDATE ${this.visitsTable}
      SET trail = CASE
        WHEN ${keep} <= 0 THEN '[]'::jsonb
        ELSE (
          SELECT COALESCE(jsonb_agg(elem ORDER BY ord), '[]'::jsonb)
          FROM (
            SELECT elem, ord
            FROM jsonb_array_elements(trail || ${encoded}::jsonb) WITH ORDINALITY AS t(elem, ord)
            ORDER BY ord DESC
            LIMIT ${keep}
          ) sub
        )
      END,
      extra = CASE
        WHEN extra IS NULL OR NOT (extra ? 'absent_keys') THEN extra
        ELSE CASE
          WHEN (
            SELECT COUNT(*)
            FROM jsonb_array_elements_text(extra->'absent_keys') AS k
            WHERE k <> 'trail'
          ) = 0
          THEN NULLIF(extra - 'absent_keys', '{}'::jsonb)
          ELSE jsonb_set(
            extra,
            '{absent_keys}',
            (
              SELECT jsonb_agg(k)
              FROM jsonb_array_elements_text(extra->'absent_keys') AS k
              WHERE k <> 'trail'
            )
          )
        END
      END
      WHERE consent_granted = true
        AND converted_user_id = ${userId.toHexString()}
        AND COALESCE(extra->>'converted_user_id_kind', 'objectid') = 'objectid'
    `);
  }

  async convertAnonymousVisitsOfView(
    conversion: ReferralVisitConversion,
  ): Promise<number> {
    const exec = toPgPoolExecutor(this.pool);
    const updated = await exec.query<{ id: string }>(pgSql`
      UPDATE ${this.visitsTable}
      SET
        steps_reached = CASE
          WHEN 'signup_completed' = ANY(steps_reached) THEN steps_reached
          ELSE array_append(steps_reached, 'signup_completed')
        END,
        converted_at = ${conversion.at},
        converted_user_id = ${conversion.memberId.toHexString()},
        expires_at = NULL,
        updated_at = ${conversion.at},
        extra = CASE
          WHEN extra IS NULL OR NOT (extra ? 'absent_keys') THEN extra
          ELSE CASE
            WHEN (
              SELECT COUNT(*)
              FROM jsonb_array_elements_text(extra->'absent_keys') AS k
              WHERE k <> 'steps_reached'
            ) = 0
            THEN NULLIF(extra - 'absent_keys', '{}'::jsonb)
            ELSE jsonb_set(
              extra,
              '{absent_keys}',
              (
                SELECT jsonb_agg(k)
                FROM jsonb_array_elements_text(extra->'absent_keys') AS k
                WHERE k <> 'steps_reached'
              )
            )
          END
        END
      WHERE view_id = ${conversion.viewId}
        AND converted_user_id IS NULL
        AND COALESCE((extra->>'converted_user_id_is_null')::boolean, false) = false
        AND COALESCE(extra->>'first_seen_at_kind', 'date') = 'date'
        AND NOT (COALESCE(extra->'absent_keys', '[]'::jsonb) ? 'first_seen_at')
        AND first_seen_at <= ${conversion.joinedAt}
      RETURNING id
    `);
    return updated.length;
  }

  async deleteAnonymousVisitsOfView(viewId: string): Promise<number> {
    const exec = toPgPoolExecutor(this.pool);
    const deleted = await exec.query<{ id: string }>(pgSql`
      DELETE FROM ${this.visitsTable}
      WHERE view_id = ${viewId}
        AND converted_user_id IS NULL
        AND COALESCE((extra->>'converted_user_id_is_null')::boolean, false) = false
      RETURNING id
    `);
    return deleted.length;
  }

  async deleteVisitsConvertedBy(userId: Types.ObjectId): Promise<number> {
    const exec = toPgPoolExecutor(this.pool);
    const deleted = await exec.query<{ id: string }>(pgSql`
      DELETE FROM ${this.visitsTable}
      WHERE converted_user_id = ${userId.toHexString()}
        AND COALESCE(extra->>'converted_user_id_kind', 'objectid') = 'objectid'
      RETURNING id
    `);
    return deleted.length;
  }

  async setReferralCodeIfUnset(
    userId: Types.ObjectId,
    code: string,
  ): Promise<ReferralCodeAllocation> {
    const exec = toPgPoolExecutor(this.pool);
    try {
      const updated = await exec.query<{ id: string }>(pgSql`
        UPDATE ${this.usersTable}
        SET referral_code = ${code},
            updated_at = NOW(),
            stored_null_keys = NULLIF(
              array_remove(
                array_remove(
                  array_remove(stored_null_keys, 'referral_code'),
                  'updatedAt'
                ),
                'updated_at'
              ),
              '{}'
            )
        WHERE id = ${userId.toHexString()}
          AND (referral_code IS NULL OR referral_code = '')
        RETURNING id
      `);
      return updated.length > 0 ? 'set' : 'unchanged';
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        return 'duplicate';
      }
      throw error;
    }
  }

  async countFunnelStep(cell: ReferralFunnelCell): Promise<void> {
    const exec = toPgPoolExecutor(this.pool);
    const newId = new Types.ObjectId().toHexString();
    const now = new Date();
    await exec.execute(pgSql`
      INSERT INTO ${this.funnelDaysTable} (
        id,
        day,
        device,
        step,
        consent_granted,
        count,
        created_at,
        updated_at
      )
      VALUES (
        ${newId},
        ${cell.day},
        ${cell.device},
        ${cell.step},
        ${cell.consent_granted},
        ${1},
        ${now},
        ${now}
      )
      ON CONFLICT (day, device, step, consent_granted)
      DO UPDATE SET
        count = ${this.funnelDaysTable}.count + 1,
        updated_at = ${now}
    `);
  }

  async recordLinkOpen(open: ReferralLinkOpenRow): Promise<void> {
    const exec = toPgPoolExecutor(this.pool);
    const newId = new Types.ObjectId().toHexString();
    const now = new Date();
    await exec.execute(pgSql`
      INSERT INTO ${this.linkOpensTable} (
        id,
        referral_code,
        link_shape,
        resolved,
        expires_at,
        created_at,
        updated_at
      )
      VALUES (
        ${newId},
        ${open.referral_code},
        ${open.link_shape},
        ${open.resolved},
        ${open.expires_at},
        ${now},
        ${now}
      )
    `);
  }

  async recordCodeEntry(entry: ReferralCodeEntryRow): Promise<void> {
    const exec = toPgPoolExecutor(this.pool);
    const newId = new Types.ObjectId().toHexString();
    const now = new Date();
    await exec.execute(pgSql`
      INSERT INTO ${this.codeEntriesTable} (
        id,
        user_id,
        typed,
        resolved_inviter_id,
        source,
        created_at,
        updated_at
      )
      VALUES (
        ${newId},
        ${entry.user_id.toHexString()},
        ${entry.typed},
        ${entry.resolved_inviter_id ? entry.resolved_inviter_id.toHexString() : null},
        ${entry.source},
        ${now},
        ${now}
      )
    `);
  }
}
