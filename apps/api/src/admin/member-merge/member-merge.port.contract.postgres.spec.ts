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
  describeMemberMergePortContract,
  type MemberMergeContractHarness,
  type MemberMergeStoreKind,
} from './member-merge.port.contract';
import { PostgresMemberMergeAdapter } from './member-merge.postgres.adapter';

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

function refKind(value: unknown): {
  hex: string | null;
  kind: 'objectid' | 'string' | 'null';
  raw: string | null;
} {
  if (value === null || value === undefined) {
    return { hex: null, kind: 'null', raw: null };
  }
  if (value instanceof Types.ObjectId) {
    const hex = value.toHexString().toLowerCase();
    return { hex, kind: 'objectid', raw: JSON.stringify(hex) };
  }
  const str = String(value);
  return { hex: str.toLowerCase(), kind: 'string', raw: JSON.stringify(str) };
}

describePostgres('PostgresMemberMergeAdapter (PostgreSQL 19)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema = '';
  let brokenSchema = '';
  let seqCounter = 0;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('membermergemain');
    brokenSchema = await server.createSchema('membermergebroken');
    pool = server.newPool(6);
    await applyAllMigrations(pool, schema);
    // MemberMergePort contract seeds decoys sharing placeholder contact/identity fields and
    // multiple memberships per user to test LIMIT 10; drop those unused unique indexes in this test schema only.
    await pool.query(`
      DROP INDEX IF EXISTS
        "${schema}".mobile_1,
        "${schema}".email_1,
        "${schema}".uniq_user_verified_phone_e164,
        "${schema}".uniq_user_id_password,
        "${schema}".uniq_user_id_google,
        "${schema}".uniq_user_id_line,
        "${schema}".uniq_membership_user_id,
        "${schema}".user_admins_email_1
    `);

    await pool.query(`
      CREATE VIEW "${brokenSchema}".users AS
      SELECT NULL::text AS id, NULL::text AS username, NULL::text AS email,
             NULL::text AS mobile, NULL::text AS verified_phone_e164,
             NULL::text AS id_firebase, NULL::text AS provider,
             NULL::text AS id_password, NULL::text AS id_google,
             NULL::text AS id_line, NULL::numeric AS credit_score,
             NULL::boolean AS wallet_frozen, NULL::timestamptz AS wallet_frozen_at,
             NULL::text AS wallet_frozen_by, NULL::boolean AS disabled,
             NULL::text AS market, NULL::timestamptz AS anonymized_at,
             NULL::timestamptz AS deletion_requested_at,
             NULL::timestamptz AS deletion_scheduled_for,
             NULL::text AS merged_into_user_id,
             NULL::text AS referred_by, NULL::text AS referred_by_kind,
             NULL::timestamptz AS created_at, NULL::text AS created_at_kind,
             NULL::jsonb AS created_at_raw, NULL::text[] AS stored_null_keys
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".conversions AS
      SELECT NULL::text AS id, NULL::text AS user_id, NULL::text AS user_id_kind,
             NULL::jsonb AS user_id_raw, NULL::text AS aff_sub1
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".withdraws AS
      SELECT NULL::text AS id, NULL::text AS user_id, NULL::text AS user_id_kind,
             NULL::jsonb AS user_id_raw, NULL::text AS status, NULL::text AS status_kind
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".withdraw_methods AS
      SELECT NULL::text AS id, NULL::text AS user_id
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".points AS
      SELECT NULL::text AS id, NULL::text AS user_id, NULL::text AS user_id_kind,
             NULL::text AS type, NULL::double precision AS point,
             NULL::timestamptz AS created_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".memberships AS
      SELECT NULL::text AS id, NULL::text AS user_id, NULL::text AS source,
             NULL::text AS status, NULL::timestamptz AS end_date,
             NULL::text AS tier_id, NULL::text AS provider_entitlement_id,
             NULL::text AS provider_environment, NULL::text AS provider_status,
             NULL::text AS provider_store, NULL::boolean AS will_renew,
             NULL::text[] AS stored_null_keys, NULL::jsonb AS extra
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".membership_tiers AS
      SELECT NULL::text AS id, NULL::text AS name
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".user_admins AS
      SELECT NULL::text AS id, NULL::text AS username
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;
    `);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harness = (): MemberMergeContractHarness => ({
    supportsBsonMixedMembershipIds: false,
    port: () => new PostgresMemberMergeAdapter(pool, schema),
    brokenPort: () => new PostgresMemberMergeAdapter(pool, brokenSchema),
    reset: async () => {
      seqCounter = 0;
      await pool.query(
        `TRUNCATE "${schema}".user_admins, "${schema}".membership_tiers, "${schema}".memberships, "${schema}".points, "${schema}".withdraw_methods, "${schema}".withdraws, "${schema}".conversions, "${schema}".users RESTART IDENTITY CASCADE`,
      );
    },
    store: async (kind: MemberMergeStoreKind, ...rows: Row[]) => {
      for (const row of rows) {
        seqCounter += 1;
        const has = (k: string) => Object.prototype.hasOwnProperty.call(row, k);
        if (kind === 'users') {
          const nulls: string[] = [];
          for (const k of [
            'username',
            'email',
            'mobile',
            'verified_phone_e164',
            'id_firebase',
            'provider',
            'id_password',
            'id_google',
            'id_line',
            'credit_score',
            'wallet_frozen',
            'wallet_frozen_at',
            'wallet_frozen_by',
            'disabled',
            'market',
            'anonymized_at',
            'deletion_requested_at',
            'deletion_scheduled_for',
            'merged_into_user_id',
          ]) {
            if (has(k) && row[k] === null) nulls.push(k);
          }

          let referredBy: string | null = null;
          let referredByKind: string | null = null;
          let referredByRaw: string | null = null;
          if (has('referred_by')) {
            if (row.referred_by === null) {
              nulls.push('referred_by');
              referredByKind = 'null';
            } else if (row.referred_by instanceof Types.ObjectId) {
              referredBy = row.referred_by.toHexString().toLowerCase();
              referredByKind = 'objectid';
              referredByRaw = JSON.stringify(referredBy);
            } else {
              referredBy = String(row.referred_by);
              referredByKind = 'string';
              referredByRaw = JSON.stringify(referredBy);
            }
          }

          const idHex = refKind(row._id).hex!;
          await pool.query(
            `INSERT INTO "${schema}".users (
              id, id_firebase, username, email, mobile, verified_phone_e164,
              provider, id_password, id_google, id_line, credit_score,
              wallet_frozen, wallet_frozen_at, wallet_frozen_by, disabled, market,
              anonymized_at, deletion_requested_at, deletion_scheduled_for,
              merged_into_user_id, referred_by, referred_by_kind, referred_by_raw,
              created_at, created_at_kind, updated_at, stored_null_keys
            ) VALUES (
              $1, $2, $3, $4, $5, $6,
              $7, $8, $9, $10, $11,
              $12, $13::timestamptz, $14, $15, $16,
              $17::timestamptz, $18::timestamptz, $19::timestamptz,
              $20, $21, $22, $23::jsonb,
              $24::timestamptz, $25, $26::timestamptz, $27::text[]
            )`,
            [
              idHex,
              String(row.id_firebase ?? `fb-${idHex}-${seqCounter}`),
              row.username ?? null,
              row.email ?? null,
              row.mobile ?? null,
              row.verified_phone_e164 ?? null,
              row.provider ?? null,
              row.id_password ?? null,
              row.id_google ?? null,
              row.id_line ?? null,
              row.credit_score ?? null,
              row.wallet_frozen ?? null,
              row.wallet_frozen_at instanceof Date
                ? row.wallet_frozen_at.toISOString()
                : null,
              row.wallet_frozen_by ?? null,
              row.disabled ?? null,
              row.market ?? null,
              row.anonymized_at instanceof Date
                ? row.anonymized_at.toISOString()
                : null,
              row.deletion_requested_at instanceof Date
                ? row.deletion_requested_at.toISOString()
                : null,
              row.deletion_scheduled_for instanceof Date
                ? row.deletion_scheduled_for.toISOString()
                : null,
              row.merged_into_user_id
                ? refKind(row.merged_into_user_id).hex
                : null,
              referredBy,
              referredByKind,
              referredByRaw,
              row.createdAt instanceof Date
                ? row.createdAt.toISOString()
                : null,
              has('createdAt') && row.createdAt === null
                ? 'null'
                : row.createdAt instanceof Date
                  ? 'date'
                  : null,
              row.updatedAt instanceof Date
                ? row.updatedAt.toISOString()
                : null,
              nulls.length > 0 ? nulls : null,
            ],
          );
        } else if (kind === 'conversions') {
          const uid = refKind(row.user_id);
          await pool.query(
            `INSERT INTO "${schema}".conversions (
              id, conversion_id, offer_id, offer_name, merchant_id,
              user_id, user_id_kind, user_id_raw, aff_sub1,
              conversion_status, datetime_conversion, currency, sale_amount, payout
            ) VALUES (
              $1, $2, 1, 'Synthetic', 1,
              $3, $4, $5::jsonb, $6,
              'pending', now(), 'THB', 0, 0
            )`,
            [
              refKind(row._id).hex!,
              seqCounter,
              uid.hex,
              has('user_id') ? uid.kind : null,
              uid.raw,
              row.aff_sub1 ?? null,
            ],
          );
        } else if (kind === 'withdraws') {
          const uid = refKind(row.user_id);
          const statusKind = !has('status')
            ? 'absent'
            : row.status === null
              ? 'null'
              : 'string';
          await pool.query(
            `INSERT INTO "${schema}".withdraws (
              id, amount_total, amount_net, percent_fee, status, status_kind,
              method, user_id, user_id_kind, user_id_raw, conversion_id, currency
            ) VALUES (
              $1, $2, $2, 0, $3, $4,
              'bank_transfer', $5, $6, $7::jsonb, ARRAY[1]::bigint[], 'THB'
            )`,
            [
              refKind(row._id).hex!,
              Number(row.amount ?? 1),
              row.status ?? '',
              statusKind,
              uid.hex,
              uid.kind,
              uid.raw,
            ],
          );
        } else if (kind === 'withdrawMethods') {
          await pool.query(
            `INSERT INTO "${schema}".withdraw_methods (
              id, account_no, account_name, bank_name, bank_code, user_id
            ) VALUES ($1, $2, 'Synthetic', 'Bank', 'BBL', $3)`,
            [
              refKind(row._id).hex!,
              String(row.account_no ?? `acc-${seqCounter}`),
              refKind(row.user_id).hex!,
            ],
          );
        } else if (kind === 'points') {
          const uid = refKind(row.user_id);
          await pool.query(
            `INSERT INTO "${schema}".points (
              id, user_id, user_id_kind, point, type, action, created_at
            ) VALUES ($1, $2, $3, $4, $5, 'synthetic', $6::timestamptz)`,
            [
              refKind(row._id).hex!,
              uid.hex,
              uid.kind,
              Number(row.point ?? 0),
              String(row.type ?? 'add'),
              row.createdAt instanceof Date
                ? row.createdAt.toISOString()
                : new Date().toISOString(),
            ],
          );
        } else if (kind === 'memberships') {
          await pool.query(
            `INSERT INTO "${schema}".memberships (
              id, user_id, source, status, end_date, tier_id,
              provider_entitlement_id, provider_environment,
              provider_status, provider_store, will_renew,
              provider_app_user_id, created_at
            ) VALUES (
              $1, $2, $3, $4, $5::timestamptz, $6,
              $7, $8, $9, $10, $11, $12, $13::timestamptz
            )`,
            [
              refKind(row._id).hex!,
              refKind(row.user_id).hex!,
              row.source ?? null,
              row.status ?? null,
              row.end_date instanceof Date ? row.end_date.toISOString() : null,
              row.tier_id ? refKind(row.tier_id).hex! : null,
              row.provider_entitlement_id ?? null,
              row.provider_environment ?? null,
              row.provider_status ?? null,
              row.provider_store ?? null,
              row.will_renew ?? null,
              row.provider_app_user_id ?? null,
              row.createdAt instanceof Date
                ? row.createdAt.toISOString()
                : null,
            ],
          );
        } else if (kind === 'tiers') {
          await pool.query(
            `INSERT INTO "${schema}".membership_tiers (id, name) VALUES ($1, $2)`,
            [refKind(row._id).hex!, row.name ?? null],
          );
        } else if (kind === 'admins') {
          await pool.query(
            `INSERT INTO "${schema}".user_admins (id, username) VALUES ($1, $2)`,
            [refKind(row._id).hex!, row.username ?? null],
          );
        }
      }
    },
  });

  describeMemberMergePortContract('Postgres', harness);

  describeZones(
    'PostgresMemberMergeAdapter America/New_York TimeZone parity',
    () => {
      it('preserves UTC pointMovements bounds and member timestamps under America/New_York TZ', async () => {
        const h = harness();
        await h.reset();
        const userId = '64050501000000000000abc1';
        const from = new Date('2026-10-31T17:00:00.000Z');
        const before = new Date('2026-11-30T17:00:00.000Z');

        await h.store('users', {
          _id: new Types.ObjectId(userId),
          username: 'TZ User',
          createdAt: from,
        });
        await h.store('points', {
          _id: new Types.ObjectId('640505020000000000000001'),
          user_id: new Types.ObjectId(userId),
          type: 'add',
          point: 42,
          createdAt: from,
        });

        await withSessionTimeZone(pool, 'America/New_York', async (client) => {
          const adapter = new PostgresMemberMergeAdapter(client, schema);
          const memberRow = await adapter.findMember(userId, 'facts');
          expect(
            (memberRow?.createdAt as Date | undefined)?.toISOString(),
          ).toBe(from.toISOString());
          const movements = await adapter.pointMovements(userId, from, before);
          expect(movements).toEqual([{ type: 'add', point: 42 }]);
        });
      });
    },
  );
});
