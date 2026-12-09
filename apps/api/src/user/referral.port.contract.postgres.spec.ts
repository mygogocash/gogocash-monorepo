import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeReferralPortContract,
  type ReferralContractHarness,
} from './referral.port.contract';
import { PostgresReferralAdapter } from './referral.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[referral postgres spec] skipped: ${skipReason}`);
}

type Row = Record<string, unknown> & { _id: Types.ObjectId };

function toHexId(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  return String(value).toLowerCase();
}

function encodeTrail(trail: unknown): unknown {
  if (!Array.isArray(trail)) return trail;
  return trail.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const entry = item as Record<string, unknown>;
    const copy = { ...entry };
    if (copy.at instanceof Date) copy.at = copy.at.toISOString();
    return copy;
  });
}

function decodeTrail(trail: unknown): unknown {
  if (!Array.isArray(trail)) return trail;
  return trail.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const entry = item as Record<string, unknown>;
    const copy = { ...entry };
    if (typeof copy.at === 'string') copy.at = new Date(copy.at);
    return copy;
  });
}

function harness(
  getPool: () => Pool,
  schema: string,
  brokenSchema: string,
): ReferralContractHarness {
  const visitsTable = pgTable('referralvisits', schema);
  const programmesTable = pgTable('referralprogrammes', schema);
  const usersTable = pgTable('users', schema);
  const funnelDaysTable = pgTable('referralfunneldays', schema);
  const linkOpensTable = pgTable('referrallinkopens', schema);
  const codeEntriesTable = pgTable('referralcodeentries', schema);
  const exec = () => toPgPoolExecutor(getPool());

  return {
    port: () => new PostgresReferralAdapter(getPool(), schema),
    brokenPort: () => new PostgresReferralAdapter(getPool(), brokenSchema),
    brokenErrorMatch: { severity: 'ERROR' },
    withoutProgramme: () =>
      Object.assign(new PostgresReferralAdapter(getPool(), schema), {
        readProgrammePayoutHold: async () => {
          throw new TypeError('PostgresReferralAdapter has no programme store');
        },
      }),
    withoutUsers: () =>
      Object.assign(new PostgresReferralAdapter(getPool(), schema), {
        setReferralCodeIfUnset: async () => {
          throw new TypeError('PostgresReferralAdapter has no user store');
        },
      }),
    reset: async () => {
      await exec().execute(
        pgSql`TRUNCATE TABLE ${visitsTable}, ${programmesTable}, ${usersTable}, ${funnelDaysTable}, ${linkOpensTable}, ${codeEntriesTable} RESTART IDENTITY CASCADE`,
      );
    },
    seedVisits: async (rows: Row[]) => {
      for (const row of rows) {
        const absentKeys: string[] = [];
        for (const key of [
          'view_id',
          'referral_code',
          'device',
          'consent_granted',
          'steps_reached',
          'trail',
          'first_seen_at',
          'last_seen_at',
        ]) {
          if (
            !Object.prototype.hasOwnProperty.call(row, key) ||
            row[key] === undefined
          ) {
            absentKeys.push(key);
          }
        }

        const extra: Record<string, unknown> = {};
        if (absentKeys.length > 0) extra.absent_keys = absentKeys;

        if (
          Object.prototype.hasOwnProperty.call(row, 'first_seen_at') &&
          row.first_seen_at !== undefined &&
          !(row.first_seen_at instanceof Date)
        ) {
          extra.first_seen_at_kind = 'raw';
          extra.first_seen_at_raw = row.first_seen_at;
        }

        let convertedUserId: string | null = null;
        if (Object.prototype.hasOwnProperty.call(row, 'converted_user_id')) {
          if (row.converted_user_id === null) {
            extra.converted_user_id_is_null = true;
          } else if (typeof row.converted_user_id === 'string') {
            extra.converted_user_id_kind = 'string';
            convertedUserId = row.converted_user_id.toLowerCase();
          } else if (row.converted_user_id instanceof Types.ObjectId) {
            convertedUserId = row.converted_user_id.toHexString();
          }
        }

        await exec().execute(pgSql`
          INSERT INTO ${visitsTable} (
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
            converted_user_id,
            converted_at,
            expires_at,
            extra
          )
          VALUES (
            ${toHexId(row._id)},
            ${typeof row.view_id === 'string' ? row.view_id : `v-${toHexId(row._id)}`},
            ${typeof row.referral_code === 'string' ? row.referral_code : `C-${toHexId(row._id)}`},
            ${typeof row.link_shape === 'string' ? row.link_shape : null},
            ${typeof row.device === 'string' ? row.device : 'web'},
            ${typeof row.consent_granted === 'boolean' ? row.consent_granted : false},
            ${Array.isArray(row.steps_reached) ? row.steps_reached : []}::text[],
            ${JSON.stringify(Array.isArray(row.trail) ? encodeTrail(row.trail) : [])}::jsonb,
            ${row.first_seen_at instanceof Date ? row.first_seen_at : new Date('2099-01-01T00:00:00.000Z')},
            ${row.last_seen_at instanceof Date ? row.last_seen_at : new Date('2099-01-01T00:00:00.000Z')},
            ${convertedUserId},
            ${row.converted_at instanceof Date ? row.converted_at : null},
            ${row.expires_at instanceof Date ? row.expires_at : null},
            ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
          )
        `);
      }
    },
    seedProgrammes: async (rows: Row[]) => {
      for (const row of rows) {
        const hasPaused = Object.prototype.hasOwnProperty.call(
          row,
          'referral_bonus_paused',
        );
        const pausedIsBool = typeof row.referral_bonus_paused === 'boolean';
        const extra =
          hasPaused && !pausedIsBool
            ? { referral_bonus_paused: row.referral_bonus_paused }
            : null;
        await exec().execute(pgSql`
          INSERT INTO ${programmesTable} (id, referral_bonus_paused, extra)
          VALUES (
            ${toHexId(row._id)},
            ${pausedIsBool ? row.referral_bonus_paused : null},
            ${extra ? JSON.stringify(extra) : null}::jsonb
          )
        `);
      }
    },
    seedUsers: async (rows: Row[]) => {
      for (const row of rows) {
        const hasNullCode =
          Object.prototype.hasOwnProperty.call(row, 'referral_code') &&
          row.referral_code === null;
        await exec().execute(pgSql`
          INSERT INTO ${usersTable} (
            id,
            id_firebase,
            referral_code,
            extra
          )
          VALUES (
            ${toHexId(row._id)},
            ${typeof row.id_firebase === 'string' ? row.id_firebase : `fb-${toHexId(row._id)}`},
            ${typeof row.referral_code === 'string' ? row.referral_code : null},
            ${hasNullCode ? JSON.stringify({ referral_code_is_null: true }) : null}::jsonb
          )
        `);
      }
    },
    storedUsers: async () => {
      const rows = await exec().query<{
        id: string;
        id_firebase: string;
        referral_code: string | null;
        extra: unknown;
      }>(pgSql`
        SELECT id, id_firebase, referral_code, extra
        FROM ${usersTable}
        ORDER BY id COLLATE "C" ASC
      `);
      return rows.map((row) => {
        const out: Row = {
          _id: new Types.ObjectId(row.id),
          id_firebase: row.id_firebase,
        };
        const extra =
          row.extra &&
          typeof row.extra === 'object' &&
          !Array.isArray(row.extra)
            ? (row.extra as Record<string, unknown>)
            : {};
        if (row.referral_code !== null) {
          out.referral_code = row.referral_code;
        } else if (extra.referral_code_is_null === true) {
          out.referral_code = null;
        }
        return out;
      });
    },
    storedVisits: async () => {
      const rows = await exec().query<{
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
      }>(pgSql`
        SELECT
          id, view_id, referral_code, link_shape, device, consent_granted,
          steps_reached, trail, first_seen_at, last_seen_at,
          converted_user_id, converted_at, expires_at, extra
        FROM ${visitsTable}
        ORDER BY id COLLATE "C" ASC
      `);
      return rows.map((row) => {
        const extra =
          row.extra &&
          typeof row.extra === 'object' &&
          !Array.isArray(row.extra)
            ? (row.extra as Record<string, unknown>)
            : {};
        const absent = new Set(
          Array.isArray(extra.absent_keys)
            ? (extra.absent_keys as string[])
            : [],
        );
        const out: Row = { _id: new Types.ObjectId(row.id) };
        if (!absent.has('view_id')) out.view_id = row.view_id;
        if (!absent.has('referral_code')) out.referral_code = row.referral_code;
        if (row.link_shape !== null) out.link_shape = row.link_shape;
        if (!absent.has('device')) out.device = row.device;
        if (!absent.has('consent_granted')) {
          out.consent_granted = row.consent_granted;
        }
        if (!absent.has('steps_reached')) {
          out.steps_reached = [...row.steps_reached];
        }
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
        return out;
      });
    },
    storedFunnelDays: async () => {
      const rows = await exec().query<{
        id: string;
        day: string;
        device: string;
        step: string;
        consent_granted: boolean;
        count: number;
      }>(pgSql`
        SELECT id, day, device, step, consent_granted, count
        FROM ${funnelDaysTable}
        ORDER BY id COLLATE "C" ASC
      `);
      return rows.map((row) => ({
        _id: new Types.ObjectId(row.id),
        day: row.day,
        device: row.device,
        step: row.step,
        consent_granted: row.consent_granted,
        count: row.count,
      }));
    },
    storedLinkOpens: async () => {
      const rows = await exec().query<{
        id: string;
        referral_code: string;
        link_shape: string;
        resolved: boolean;
        expires_at: Date;
      }>(pgSql`
        SELECT id, referral_code, link_shape, resolved, expires_at
        FROM ${linkOpensTable}
        ORDER BY id COLLATE "C" ASC
      `);
      return rows.map((row) => ({
        _id: new Types.ObjectId(row.id),
        referral_code: row.referral_code,
        link_shape: row.link_shape,
        resolved: row.resolved,
        expires_at: row.expires_at,
      }));
    },
    storedCodeEntries: async () => {
      const rows = await exec().query<{
        id: string;
        user_id: string;
        typed: string;
        resolved_inviter_id: string | null;
        source: string;
      }>(pgSql`
        SELECT id, user_id, typed, resolved_inviter_id, source
        FROM ${codeEntriesTable}
        ORDER BY id COLLATE "C" ASC
      `);
      return rows.map((row) => {
        const out: Row = {
          _id: new Types.ObjectId(row.id),
          user_id: new Types.ObjectId(row.user_id),
          typed: row.typed,
          source: row.source,
        };
        if (row.resolved_inviter_id !== null) {
          out.resolved_inviter_id = new Types.ObjectId(row.resolved_inviter_id);
        }
        return out;
      });
    },
  };
}

describePostgres(
  'PostgresReferralAdapter contract on real PostgreSQL 19',
  () => {
    jest.setTimeout(60_000);
    const schema = `referral_pg_${process.pid}_${randomBytes(4).toString('hex')}`;
    const brokenSchema = `${schema}_broken`;
    let pg: TestPostgres;
    let pool: Pool;

    beforeAll(async () => {
      pg = await startTestPostgres();
      pool = pg.newPool(4);
      await pool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
      await applyAllMigrations(pool, schema);
      await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);
      for (const table of [
        'referralvisits',
        'referralprogrammes',
        'users',
        'referralfunneldays',
        'referrallinkopens',
        'referralcodeentries',
      ]) {
        await pool.query(
          `CREATE OR REPLACE VIEW "${brokenSchema}".${table} AS SELECT 1 AS broken`,
        );
      }
    });

    afterAll(async () => {
      if (pool && brokenSchema) {
        await pool
          .query(`DROP SCHEMA IF EXISTS "${brokenSchema}" CASCADE`)
          .catch(() => undefined);
      }
      await pool?.end().catch(() => undefined);
      await pg?.stop().catch(() => undefined);
    });

    describeReferralPortContract(
      'postgres',
      harness(() => pool, schema, brokenSchema),
    );

    it('clears stale referral_code/updatedAt/updated_at stored_null_keys when setReferralCodeIfUnset writes a code', async () => {
      const userId = new Types.ObjectId();
      await pool.query(
        `INSERT INTO "${schema}".users (id, id_firebase, stored_null_keys)
         VALUES ($1, $2, $3::text[])`,
        [
          userId.toHexString(),
          `fb-${userId.toHexString()}`,
          ['referral_code', 'updatedAt', 'updated_at', 'email'],
        ],
      );
      const port = new PostgresReferralAdapter(pool, schema);
      await expect(
        port.setReferralCodeIfUnset(userId, 'GOGO9999'),
      ).resolves.toBe('set');

      const { rows } = await pool.query<{
        referral_code: string | null;
        stored_null_keys: string[] | null;
        updated_at: Date | null;
      }>(
        `SELECT referral_code, stored_null_keys, updated_at
         FROM "${schema}".users WHERE id = $1`,
        [userId.toHexString()],
      );
      expect(rows[0]).toEqual({
        referral_code: 'GOGO9999',
        stored_null_keys: ['email'],
        updated_at: expect.any(Date),
      });
    });
  },
);
