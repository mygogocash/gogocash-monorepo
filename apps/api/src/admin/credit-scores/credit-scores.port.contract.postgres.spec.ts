import { Types } from 'mongoose';
import type { Pool, PoolClient } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeCreditScoresPortContract,
  type CreditScoresContractHarness,
  type StoreKind,
} from './credit-scores.port.contract';
import { PostgresCreditScoresAdapter } from './credit-scores.postgres.adapter';

type Row = Record<string, unknown>;

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

async function withSessionTimeZone<T>(
  pool: Pool,
  timeZone: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(`SET TIME ZONE '${timeZone}'`);
    return await fn(client);
  } finally {
    await client.query('SET TIME ZONE DEFAULT');
    client.release();
  }
}

function asObjectIdOrHex(value: unknown): { hex: string; isObjectId: boolean } {
  if (value instanceof Types.ObjectId) {
    return { hex: value.toHexString().toLowerCase(), isObjectId: true };
  }
  return { hex: String(value), isObjectId: false };
}

function serializePeriods(periods: unknown): unknown {
  if (!Array.isArray(periods)) return periods;
  return periods.map((p) => {
    if (!p || typeof p !== 'object') return p;
    const obj = { ...(p as Record<string, unknown>) };
    if (obj.start_date instanceof Date) {
      obj.start_date = obj.start_date.toISOString();
    }
    if (obj.end_date instanceof Date) {
      obj.end_date = obj.end_date.toISOString();
    }
    if (obj.tier_id instanceof Types.ObjectId) {
      obj.tier_id = obj.tier_id.toHexString().toLowerCase();
    }
    return obj;
  });
}

function revivePeriods(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;
  return raw.map((p) => {
    if (!p || typeof p !== 'object') return p;
    const obj = { ...(p as Record<string, unknown>) };
    if (typeof obj.start_date === 'string') {
      obj.start_date = new Date(obj.start_date);
    }
    if (typeof obj.end_date === 'string') {
      obj.end_date = new Date(obj.end_date);
    }
    if (
      typeof obj.tier_id === 'string' &&
      /^[0-9a-f]{24}$/i.test(obj.tier_id)
    ) {
      obj.tier_id = new Types.ObjectId(obj.tier_id);
    }
    return obj;
  });
}

describePostgres('PostgresCreditScoresAdapter (PostgreSQL 19)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema = '';
  let brokenSchema = '';
  let convSeq = 0;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('creditscoresmain');
    brokenSchema = await server.createSchema('creditscoresbroken');
    pool = server.newPool(6);
    await applyAllMigrations(pool, schema);
    // CreditScoresPort contract seeds filter decoys sharing email addresses; drop unused email_1 in this test schema only.
    await pool.query(`DROP INDEX IF EXISTS "${schema}".email_1`);

    await pool.query(`
      CREATE VIEW "${brokenSchema}".users AS
      SELECT NULL::text AS id,
             NULL::bigint AS seq,
             NULL::text AS id_firebase,
             NULL::text AS email,
             NULL::text AS username,
             NULL::numeric AS credit_score,
             NULL::text AS credit_tier,
             NULL::text AS market,
             NULL::text AS mobile,
             NULL::boolean AS email_verified,
             NULL::text AS birthdate,
             NULL::text AS referred_by,
             NULL::text AS referred_by_kind,
             NULL::jsonb AS referred_by_raw,
             NULL::timestamptz AS anonymized_at,
             NULL::timestamptz AS created_at,
             NULL::text AS created_at_kind,
             NULL::jsonb AS created_at_raw,
             NULL::timestamptz AS updated_at,
             NULL::text[] AS stored_null_keys
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".credit_score_configs AS
      SELECT NULL::text AS id,
             NULL::bigint AS seq,
             NULL::jsonb AS tiers,
             NULL::jsonb AS weights,
             NULL::numeric AS max_score,
             NULL::timestamptz AS created_at,
             NULL::timestamptz AS updated_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".credit_score_audits AS
      SELECT NULL::text AS id,
             NULL::text AS user_id,
             NULL::numeric AS previous_score,
             NULL::numeric AS new_score,
             NULL::text AS previous_tier,
             NULL::text AS new_tier,
             NULL::text AS change_type,
             NULL::text AS reason,
             NULL::text AS admin_id,
             NULL::text AS admin_label,
             NULL::text AS admin_role,
             NULL::jsonb AS score_breakdown,
             NULL::timestamptz AS created_at,
             NULL::timestamptz AS updated_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".conversions AS
      SELECT NULL::text AS id,
             NULL::text AS user_id,
             NULL::text AS user_id_kind,
             NULL::numeric AS sale_amount,
             NULL::text AS sale_amount_kind,
             NULL::jsonb AS sale_amount_raw,
             NULL::timestamptz AS created_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".memberships AS
      SELECT NULL::text AS id,
             NULL::text AS user_id,
             NULL::text AS tier_id,
             NULL::timestamptz AS tier_assignment_started_at,
             NULL::text AS status,
             NULL::timestamptz AS start_date,
             NULL::timestamptz AS end_date,
             NULL::timestamptz AS cancelled_at,
             NULL::text AS cancellation_reason,
             NULL::text AS source,
             NULL::text AS provider_app_user_id,
             NULL::text AS provider_entitlement_id,
             NULL::text AS provider_product_id,
             NULL::text AS provider_store,
             NULL::text AS provider_management_url,
             NULL::text AS provider_environment,
             NULL::text AS provider_status,
             NULL::boolean AS will_renew,
             NULL::timestamptz AS original_purchase_at,
             NULL::timestamptz AS last_verified_at,
             NULL::timestamptz AS provider_observed_at,
             NULL::timestamptz AS benefits_terminated_at,
             NULL::jsonb AS provider_entitlement_periods,
             NULL::text AS provider_snapshot_sha256,
             NULL::timestamptz AS created_at,
             NULL::timestamptz AS updated_at,
             NULL::text[] AS stored_null_keys,
             NULL::jsonb AS extra
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;
    `);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harness = (): CreditScoresContractHarness => ({
    supportsBsonMixedMembershipIds: false,
    supportsMissingAuditChangeType: false,
    port: () => new PostgresCreditScoresAdapter(pool, schema),
    brokenPort: () => new PostgresCreditScoresAdapter(pool, brokenSchema),
    reset: async () => {
      convSeq = 0;
      await pool.query(
        `TRUNCATE "${schema}".credit_score_audits, "${schema}".credit_score_configs, "${schema}".memberships, "${schema}".conversions, "${schema}".users RESTART IDENTITY CASCADE`,
      );
    },
    store: async (kind: StoreKind, ...rows: Row[]) => {
      for (const row of rows) {
        if (kind === 'members') {
          const nullKeys: string[] = [];
          const has = (k: string) =>
            Object.prototype.hasOwnProperty.call(row, k);
          for (const k of [
            'email',
            'username',
            'credit_score',
            'credit_tier',
            'market',
            'mobile',
            'email_verified',
            'birthdate',
            'anonymized_at',
          ]) {
            if (has(k) && row[k] === null) nullKeys.push(k);
          }

          let referredBy: string | null = null;
          let referredByKind: string | null = null;
          let referredByRaw: string | null = null;
          if (has('referred_by')) {
            if (row.referred_by === null) {
              nullKeys.push('referred_by');
              referredByKind = 'null';
            } else {
              const ref = asObjectIdOrHex(row.referred_by);
              referredBy = ref.hex;
              referredByKind = ref.isObjectId ? 'objectid' : 'string';
              referredByRaw = JSON.stringify(ref.hex);
            }
          }

          let createdAt: string | null = null;
          let createdAtKind: string | null = null;
          let createdAtRaw: string | null = null;
          if (has('createdAt')) {
            if (row.createdAt === null) {
              createdAtKind = 'null';
              nullKeys.push('createdAt');
            } else if (row.createdAt instanceof Date) {
              createdAt = row.createdAt.toISOString();
              createdAtKind = 'date';
            } else if (typeof row.createdAt === 'string') {
              createdAtKind = 'string';
              createdAtRaw = JSON.stringify(row.createdAt);
            }
          }

          const extra: Record<string, unknown> = {};
          for (const k of Object.keys(row)) {
            if (
              ![
                '_id',
                'id_firebase',
                'email',
                'username',
                'credit_score',
                'credit_tier',
                'market',
                'mobile',
                'email_verified',
                'birthdate',
                'referred_by',
                'anonymized_at',
                'createdAt',
                'updatedAt',
                '__v',
              ].includes(k)
            ) {
              extra[k] = row[k];
            }
          }
          if (has('__v')) extra.__v = row.__v;

          await pool.query(
            `INSERT INTO "${schema}".users (
              id, id_firebase, email, username, credit_score, credit_tier,
              market, mobile, email_verified, birthdate,
              referred_by, referred_by_kind, referred_by_raw,
              anonymized_at, created_at, created_at_kind, created_at_raw, updated_at,
              stored_null_keys, extra
            ) VALUES (
              $1, $2, $3, $4, $5, $6,
              $7, $8, $9, $10,
              $11, $12, $13::jsonb,
              $14::timestamptz, $15::timestamptz, $16, $17::jsonb, $18::timestamptz,
              $19::text[], $20::jsonb
            )`,
            [
              asObjectIdOrHex(row._id).hex,
              String(row.id_firebase),
              row.email ?? null,
              row.username ?? null,
              row.credit_score ?? null,
              row.credit_tier ?? null,
              row.market ?? null,
              row.mobile ?? null,
              row.email_verified ?? null,
              row.birthdate ?? null,
              referredBy,
              referredByKind,
              referredByRaw,
              row.anonymized_at instanceof Date
                ? row.anonymized_at.toISOString()
                : null,
              createdAt,
              createdAtKind,
              createdAtRaw,
              row.updatedAt instanceof Date
                ? row.updatedAt.toISOString()
                : null,
              nullKeys.length > 0 ? nullKeys : null,
              Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
            ],
          );
        } else if (kind === 'configs') {
          await pool.query(
            `INSERT INTO "${schema}".credit_score_configs (
              id, tiers, weights, max_score, created_at, updated_at
            ) VALUES (
              $1, $2::jsonb, $3::jsonb, $4, $5::timestamptz, $6::timestamptz
            )`,
            [
              asObjectIdOrHex(row._id).hex,
              row.tiers !== undefined ? JSON.stringify(row.tiers) : null,
              row.weights !== undefined ? JSON.stringify(row.weights) : null,
              row.max_score ?? null,
              row.createdAt instanceof Date
                ? row.createdAt.toISOString()
                : null,
              row.updatedAt instanceof Date
                ? row.updatedAt.toISOString()
                : null,
            ],
          );
        } else if (kind === 'scoreChanges') {
          await pool.query(
            `INSERT INTO "${schema}".credit_score_audits (
              id, user_id, previous_score, new_score, previous_tier, new_tier,
              change_type, reason, admin_id, admin_label, admin_role,
              score_breakdown, created_at, updated_at
            ) VALUES (
              $1, $2, $3, $4, $5, $6,
              $7, $8, $9, $10, $11,
              $12::jsonb, $13::timestamptz, $14::timestamptz
            )`,
            [
              asObjectIdOrHex(row._id).hex,
              asObjectIdOrHex(row.user_id).hex,
              row.previous_score,
              row.new_score,
              row.previous_tier,
              row.new_tier,
              row.change_type,
              row.reason,
              row.admin_id ?? null,
              row.admin_label ?? null,
              row.admin_role ?? null,
              row.score_breakdown !== undefined
                ? JSON.stringify(row.score_breakdown)
                : null,
              row.createdAt instanceof Date
                ? row.createdAt.toISOString()
                : null,
              row.updatedAt instanceof Date
                ? row.updatedAt.toISOString()
                : null,
            ],
          );
        } else if (kind === 'conversions') {
          convSeq += 1;
          const uid = asObjectIdOrHex(row.user_id);
          const rawSale = row.sale_amount;
          const saleIsNumber =
            typeof rawSale === 'number' && Number.isFinite(rawSale);
          const saleKind = saleIsNumber
            ? 'number'
            : rawSale === null
              ? 'null'
              : 'string';
          await pool.query(
            `INSERT INTO "${schema}".conversions (
              id, conversion_id, offer_id, offer_name, merchant_id,
              user_id, user_id_kind, user_id_raw,
              conversion_status, datetime_conversion, currency,
              sale_amount, sale_amount_kind, sale_amount_raw,
              payout, created_at
            ) VALUES (
              $1, $2, 1, 'Synthetic', 1,
              $3, $4, $5::jsonb,
              $6, $7::timestamptz, 'THB',
              $8, $9, $10::jsonb,
              $11, $12::timestamptz
            )`,
            [
              asObjectIdOrHex(row._id).hex,
              convSeq,
              uid.hex.toLowerCase(),
              uid.isObjectId ? 'objectid' : 'string',
              JSON.stringify(uid.hex),
              String(row.status ?? 'pending'),
              row.createdAt instanceof Date
                ? row.createdAt.toISOString()
                : new Date().toISOString(),
              saleIsNumber ? rawSale : 0,
              saleKind,
              JSON.stringify(rawSale),
              Number(row.payout ?? 1),
              row.createdAt instanceof Date
                ? row.createdAt.toISOString()
                : new Date().toISOString(),
            ],
          );
        } else if (kind === 'memberships') {
          const has = (k: string) =>
            Object.prototype.hasOwnProperty.call(row, k);
          const extraNulls: string[] = [];
          const storedNullKeys: string[] = [];
          for (const k of [
            'cancelled_at',
            'cancellation_reason',
            'last_verified_at',
          ]) {
            if (has(k) && row[k] === null) extraNulls.push(k);
          }
          const extra: Record<string, unknown> = {};
          if (has('__v')) extra.__v = row.__v;
          if (extraNulls.length > 0) extra.stored_null_keys = extraNulls;

          await pool.query(
            `INSERT INTO "${schema}".memberships (
              id, user_id, tier_id, tier_assignment_started_at, status,
              start_date, end_date, cancelled_at, cancellation_reason,
              source, provider_app_user_id, provider_entitlement_id,
              provider_product_id, provider_environment, last_verified_at,
              benefits_terminated_at, provider_entitlement_periods,
              created_at, updated_at, stored_null_keys, extra
            ) VALUES (
              $1, $2, $3, $4::timestamptz, $5,
              $6::timestamptz, $7::timestamptz, $8::timestamptz, $9,
              $10, $11, $12,
              $13, $14, $15::timestamptz,
              $16::timestamptz, $17::jsonb,
              $18::timestamptz, $19::timestamptz, $20::text[], $21::jsonb
            )`,
            [
              asObjectIdOrHex(row._id).hex,
              asObjectIdOrHex(row.user_id).hex,
              row.tier_id ? asObjectIdOrHex(row.tier_id).hex : null,
              row.tier_assignment_started_at instanceof Date
                ? row.tier_assignment_started_at.toISOString()
                : null,
              row.status ?? null,
              row.start_date instanceof Date
                ? row.start_date.toISOString()
                : null,
              row.end_date instanceof Date ? row.end_date.toISOString() : null,
              row.cancelled_at instanceof Date
                ? row.cancelled_at.toISOString()
                : null,
              row.cancellation_reason ?? null,
              row.source ?? null,
              row.provider_app_user_id ?? null,
              row.provider_entitlement_id ?? null,
              row.provider_product_id ?? null,
              row.provider_environment ?? null,
              row.last_verified_at instanceof Date
                ? row.last_verified_at.toISOString()
                : null,
              row.benefits_terminated_at instanceof Date
                ? row.benefits_terminated_at.toISOString()
                : null,
              row.provider_entitlement_periods !== undefined
                ? JSON.stringify(
                    serializePeriods(row.provider_entitlement_periods),
                  )
                : null,
              row.createdAt instanceof Date
                ? row.createdAt.toISOString()
                : null,
              row.updatedAt instanceof Date
                ? row.updatedAt.toISOString()
                : null,
              storedNullKeys.length > 0 ? storedNullKeys : null,
              Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
            ],
          );
        }
      }
    },
    rows: async (kind: StoreKind) => {
      if (kind === 'configs') {
        const { rows } = await pool.query<{
          id: string;
          tiers: unknown;
          weights: unknown;
          max_score: string | null;
          created_at: Date | null;
          updated_at: Date | null;
        }>(
          `SELECT id, tiers, weights, max_score, created_at, updated_at
           FROM "${schema}".credit_score_configs
           ORDER BY seq ASC, id ASC`,
        );
        return rows.map((row) => ({
          _id: new Types.ObjectId(row.id),
          tiers: row.tiers,
          weights: row.weights,
          max_score: row.max_score !== null ? Number(row.max_score) : null,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          __v: 0,
        }));
      }

      if (kind === 'members') {
        const { rows } = await pool.query<{
          id: string;
          id_firebase: string;
          email: string | null;
          username: string | null;
          credit_score: string | null;
          credit_tier: string | null;
          market: string | null;
          mobile: string | null;
          email_verified: boolean | null;
          birthdate: string | null;
          referred_by: string | null;
          referred_by_kind: string | null;
          anonymized_at: Date | null;
          created_at: Date | null;
          created_at_kind: string | null;
          updated_at: Date | null;
          stored_null_keys: string[] | null;
          extra: Record<string, unknown> | null;
        }>(
          `SELECT id, id_firebase, email, username, credit_score, credit_tier,
                  market, mobile, email_verified, birthdate,
                  referred_by, referred_by_kind, anonymized_at,
                  created_at, created_at_kind, updated_at, stored_null_keys, extra
           FROM "${schema}".users
           ORDER BY seq ASC NULLS LAST, id ASC`,
        );
        return rows.map((row) => {
          const nulls = row.stored_null_keys ?? [];
          const out: Row = {
            _id: new Types.ObjectId(row.id),
            id_firebase: row.id_firebase,
          };
          if (row.email !== null) out.email = row.email;
          else if (nulls.includes('email')) out.email = null;

          if (row.username !== null) out.username = row.username;
          else if (nulls.includes('username')) out.username = null;

          if (row.credit_score !== null) {
            out.credit_score = Number(row.credit_score);
          } else if (nulls.includes('credit_score')) {
            out.credit_score = null;
          }

          if (row.credit_tier !== null) out.credit_tier = row.credit_tier;
          else if (nulls.includes('credit_tier')) out.credit_tier = null;

          if (row.market !== null) out.market = row.market;
          else if (nulls.includes('market')) out.market = null;

          if (row.mobile !== null) out.mobile = row.mobile;
          else if (nulls.includes('mobile')) out.mobile = null;

          if (row.email_verified !== null) {
            out.email_verified = row.email_verified;
          } else if (nulls.includes('email_verified')) {
            out.email_verified = null;
          }

          if (row.birthdate !== null) out.birthdate = row.birthdate;
          else if (nulls.includes('birthdate')) out.birthdate = null;

          if (row.referred_by !== null) {
            out.referred_by =
              row.referred_by_kind === 'objectid'
                ? new Types.ObjectId(row.referred_by)
                : row.referred_by;
          } else if (nulls.includes('referred_by')) {
            out.referred_by = null;
          }

          if (row.anonymized_at !== null) {
            out.anonymized_at = row.anonymized_at;
          } else if (nulls.includes('anonymized_at')) {
            out.anonymized_at = null;
          }

          if (row.created_at !== null) out.createdAt = row.created_at;
          else if (
            row.created_at_kind === 'null' ||
            nulls.includes('createdAt')
          ) {
            out.createdAt = null;
          }

          if (row.updated_at !== null) out.updatedAt = row.updated_at;
          if (row.extra) {
            for (const [k, v] of Object.entries(row.extra)) {
              out[k] = v;
            }
          }
          return out;
        });
      }

      if (kind === 'scoreChanges') {
        const { rows } = await pool.query<{
          id: string;
          user_id: string;
          previous_score: string;
          new_score: string;
          previous_tier: string;
          new_tier: string;
          change_type: string;
          reason: string;
          admin_id: string | null;
          admin_label: string | null;
          admin_role: string | null;
          score_breakdown: unknown;
          created_at: Date | null;
          updated_at: Date | null;
        }>(
          `SELECT id, user_id, previous_score, new_score, previous_tier, new_tier,
                  change_type, reason, admin_id, admin_label, admin_role,
                  score_breakdown, created_at, updated_at
           FROM "${schema}".credit_score_audits
           ORDER BY ctid ASC`,
        );
        return rows.map((row) => {
          const out: Row = {
            _id: new Types.ObjectId(row.id),
            user_id: new Types.ObjectId(row.user_id),
            previous_score: Number(row.previous_score),
            new_score: Number(row.new_score),
            previous_tier: row.previous_tier,
            new_tier: row.new_tier,
            change_type: row.change_type,
            reason: row.reason,
            admin_id: row.admin_id,
            admin_label: row.admin_label,
            admin_role: row.admin_role,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
            __v: 0,
          };
          if (row.score_breakdown !== null) {
            out.score_breakdown = row.score_breakdown;
          }
          return out;
        });
      }

      if (kind === 'memberships') {
        const { rows } = await pool.query<Record<string, unknown>>(
          `SELECT * FROM "${schema}".memberships ORDER BY ctid ASC`,
        );
        return rows.map((row) => ({
          ...row,
          _id: new Types.ObjectId(String(row.id)),
          user_id: new Types.ObjectId(String(row.user_id)),
          tier_id: row.tier_id ? new Types.ObjectId(String(row.tier_id)) : null,
          provider_entitlement_periods: revivePeriods(
            row.provider_entitlement_periods,
          ),
        }));
      }

      const { rows } = await pool.query<Record<string, unknown>>(
        `SELECT * FROM "${schema}".conversions ORDER BY seq ASC NULLS LAST, id ASC`,
      );
      return rows;
    },
  });

  describeCreditScoresPortContract('Postgres', harness);

  describe('PostgreSQL concurrency + America/New_York TimeZone parity', () => {
    it('serializes concurrent saveConfig calls to a single config row', async () => {
      const h = harness();
      await h.reset();
      const adapterA = new PostgresCreditScoresAdapter(pool, schema);
      const adapterB = new PostgresCreditScoresAdapter(pool, schema);

      await Promise.all([
        adapterA.saveConfig({ max_score: 900 }),
        adapterB.saveConfig({ max_score: 950 }),
      ]);

      const configs = await h.rows('configs');
      expect(configs).toHaveLength(1);
    });
  });

  describeZones(
    'PostgresCreditScoresAdapter America/New_York TimeZone parity',
    () => {
      it('preserves UTC score-history and boost timestamps under America/New_York TZ', async () => {
        const h = harness();
        await h.reset();
        const userId = 'c5a100000000000000000099';
        const instant = new Date('2026-11-15T05:00:00.000Z');

        await withSessionTimeZone(pool, 'America/New_York', async (client) => {
          const adapter = new PostgresCreditScoresAdapter(client, schema);
          const added = await adapter.addScoreChange(userId, {
            previous_score: 100,
            new_score: 200,
            previous_tier: 'Bronze',
            new_tier: 'Silver',
            change_type: 'manual_override',
            reason: 'TZ test',
            admin_id: null,
            score_breakdown: { final_score: 200 },
          });
          expect(added.createdAt).toBeInstanceOf(Date);
          const list = await adapter.listScoreChanges(userId);
          expect(list).toHaveLength(1);
          expect((list[0].createdAt as Date).toISOString()).toBe(
            (added.createdAt as Date).toISOString(),
          );
          const from = await adapter.listScoreChangesFrom(
            userId,
            new Date(instant.getTime() - 86_400_000),
          );
          expect(from).toHaveLength(1);
        });
      });
    },
  );
});
