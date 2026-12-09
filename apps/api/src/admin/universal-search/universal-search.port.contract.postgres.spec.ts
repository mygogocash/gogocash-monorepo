import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeUniversalSearchPortContract,
  type StoreKind,
  type UniversalSearchContractHarness,
} from './universal-search.port.contract';
import { PostgresUniversalSearchAdapter } from './universal-search.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[universal-search postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const LOWER_HEX = /^[0-9a-f]{24}$/;

function oidHex(value: unknown): string | undefined {
  if (value instanceof Types.ObjectId) return value.toHexString();
  return undefined;
}

function defaultHex(): string {
  return randomBytes(12).toString('hex');
}

function encodeNullableRef(raw: unknown): {
  value: string | null;
  kind: string | null;
  rawJson: string | null;
  isNull: boolean;
} {
  const oid = oidHex(raw);
  if (oid) {
    return { value: oid, kind: 'objectid', rawJson: null, isNull: false };
  }
  if (typeof raw === 'string') {
    return {
      value: null,
      kind: 'string',
      rawJson: JSON.stringify(raw),
      isNull: false,
    };
  }
  if (raw === null) {
    return { value: null, kind: 'null', rawJson: 'null', isNull: true };
  }
  return { value: null, kind: null, rawJson: null, isNull: false };
}

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."conversions" AS
    SELECT
      NULL::bigint AS merchant_id,
      NULL::text AS offer_name,
      NULL::text AS adv_sub1,
      NULL::text AS adv_sub2,
      NULL::text AS adv_sub3,
      NULL::text AS adv_sub4,
      NULL::text AS adv_sub5,
      NULL::bigint AS conversion_id,
      NULL::text AS conversion_id_kind,
      NULL::jsonb AS conversion_id_raw,
      NULL::text AS provider_conversion_id,
      NULL::boolean AS quest_synthetic_reward,
      NULL::text AS reward_idempotency_key,
      NULL::text AS quest_payout_key,
      NULL::text AS conversion_status,
      NULL::timestamptz AS datetime_conversion,
      NULL::text AS datetime_conversion_kind,
      NULL::jsonb AS datetime_conversion_raw,
      NULL::text AS source,
      NULL::text AS provider_account,
      NULL::text AS user_id,
      NULL::text AS user_id_kind,
      NULL::jsonb AS user_id_raw,
      NULL::text AS market,
      NULL::text AS tap_id,
      NULL::jsonb AS tap_id_raw,
      NULL::text[] AS order_number_keys,
      NULL::text[] AS stored_absent_keys,
      NULL::text[] AS stored_null_keys
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."mission_orders" AS
    SELECT
      NULL::text AS id,
      NULL::text AS order_id,
      NULL::text AS order_id_legacy,
      NULL::text AS status,
      NULL::text AS user_id,
      NULL::text AS user_id_kind,
      NULL::jsonb AS user_id_raw,
      NULL::timestamptz AS purchase_date,
      NULL::text AS purchase_date_kind,
      NULL::jsonb AS purchase_date_raw,
      NULL::timestamptz AS created_at,
      NULL::text AS created_at_kind,
      NULL::jsonb AS created_at_raw,
      NULL::jsonb AS offer_snapshot,
      NULL::text AS partner_record_status,
      NULL::text[] AS partner_record_conversion_ids,
      NULL::text AS partner_record_conversion_ids_kind,
      NULL::jsonb AS partner_record_conversion_ids_raw
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."tracking_taps" AS
    SELECT
      NULL::text AS id,
      NULL::text AS user_id,
      NULL::double precision AS offer_id,
      NULL::text AS partner,
      NULL::text AS flow,
      NULL::text AS result,
      NULL::timestamptz AS occurred_at
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."withdraws" AS
    SELECT
      NULL::text AS id,
      NULL::text AS user_id,
      NULL::text AS user_id_kind,
      NULL::jsonb AS user_id_raw,
      NULL::text AS status,
      NULL::text AS rejection_code,
      NULL::numeric AS amount_net,
      NULL::text AS amount_net_kind,
      NULL::jsonb AS amount_net_raw,
      NULL::text AS currency,
      NULL::text AS market,
      NULL::timestamptz AS created_at,
      NULL::text[] AS stored_absent_keys,
      NULL::text[] AS stored_null_keys
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."wallet_adjustments" AS
    SELECT
      NULL::text AS id,
      NULL::text AS user_id,
      NULL::text AS type,
      NULL::text AS reward_kind,
      NULL::numeric AS amount,
      NULL::text AS currency,
      NULL::timestamptz AS created_at,
      NULL::text AS compensation_order_partner,
      NULL::bigint AS compensation_order_shop_offer_id,
      NULL::text AS compensation_order_shop_name,
      NULL::text AS compensation_order_order_number,
      NULL::jsonb AS compensation_order_raw,
      NULL::text[] AS stored_absent_keys,
      NULL::text[] AS stored_null_keys
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
}

function createHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): UniversalSearchContractHarness {
  let convSeq = 1;

  const insertConversion = async (row: Record<string, unknown>) => {
    const id = oidHex(row._id) ?? defaultHex();
    const user = encodeNullableRef(row.user_id);
    const tap = encodeNullableRef(row.tap_id);
    const absentKeys: string[] = [];
    const nullKeys: string[] = [];

    if (user.isNull) nullKeys.push('user_id');
    if (tap.isNull) nullKeys.push('tap_id');
    if (row.market === null) nullKeys.push('market');
    for (const k of [
      'merchant_id',
      'offer_name',
      'conversion_id',
      'conversion_status',
      'datetime_conversion',
    ]) {
      if (row[k] === undefined) absentKeys.push(k);
    }

    let convIdNum = 900_000 + convSeq++;
    let convIdKind: string | null = 'number';
    let convIdRaw: string | null = null;
    if (typeof row.conversion_id === 'number') {
      convIdNum = row.conversion_id;
    } else if (typeof row.conversion_id === 'string') {
      convIdKind = 'string';
      convIdRaw = JSON.stringify(row.conversion_id);
    }

    await pool.query(
      `INSERT INTO "${schema}".conversions (
        id, conversion_id, conversion_id_kind, conversion_id_raw,
        offer_id, offer_name, merchant_id,
        adv_sub1, adv_sub2, adv_sub3, adv_sub4, adv_sub5,
        provider_conversion_id, quest_synthetic_reward,
        reward_idempotency_key, quest_payout_key,
        conversion_status, datetime_conversion,
        source, provider_account,
        user_id, user_id_kind, user_id_raw,
        market, tap_id, tap_id_raw,
        order_number_keys, currency, sale_amount, payout,
        stored_absent_keys, stored_null_keys
      ) VALUES (
        $1, $2, $3, $4::jsonb,
        0, $5, $6,
        $7, $8, $9, $10, $11,
        $12, $13,
        $14, $15,
        $16, $17,
        $18, $19,
        $20, $21, $22::jsonb,
        $23, $24, $25::jsonb,
        $26, 'THB', 0, 0,
        $27, $28
      )`,
      [
        id,
        convIdNum,
        convIdKind,
        convIdRaw,
        typeof row.offer_name === 'string' ? row.offer_name : '',
        typeof row.merchant_id === 'number' ? row.merchant_id : 0,
        typeof row.adv_sub1 === 'string' ? row.adv_sub1 : null,
        typeof row.adv_sub2 === 'string' ? row.adv_sub2 : null,
        typeof row.adv_sub3 === 'string' ? row.adv_sub3 : null,
        typeof row.adv_sub4 === 'string' ? row.adv_sub4 : null,
        typeof row.adv_sub5 === 'string' ? row.adv_sub5 : null,
        typeof row.provider_conversion_id === 'string'
          ? row.provider_conversion_id
          : null,
        typeof row.quest_synthetic_reward === 'boolean'
          ? row.quest_synthetic_reward
          : null,
        typeof row.reward_idempotency_key === 'string'
          ? row.reward_idempotency_key
          : null,
        typeof row.quest_payout_key === 'string' ? row.quest_payout_key : null,
        typeof row.conversion_status === 'string'
          ? row.conversion_status
          : 'approved',
        row.datetime_conversion instanceof Date
          ? row.datetime_conversion
          : new Date('2026-11-01T05:00:00.000Z'),
        typeof row.source === 'string' ? row.source : null,
        typeof row.provider_account === 'string' ? row.provider_account : null,
        user.value,
        user.kind,
        user.rawJson,
        typeof row.market === 'string' ? row.market : null,
        tap.value,
        tap.rawJson,
        Array.isArray(row.order_number_keys) ? row.order_number_keys : null,
        absentKeys.length > 0 ? absentKeys : null,
        nullKeys.length > 0 ? nullKeys : null,
      ],
    );
  };

  const insertClaim = async (row: Record<string, unknown>) => {
    const id = oidHex(row._id) ?? defaultHex();
    const userHex = oidHex(row.user_id);
    const prIds = row.partner_record_conversion_ids;
    let prArr: string[] | null = null;
    let prKind: string | null = null;
    let prRaw: string | null = null;
    if (Array.isArray(prIds)) {
      if (prIds.every((item) => typeof item === 'string')) {
        prArr = prIds;
        prKind = 'array';
      } else {
        prKind = 'json';
        prRaw = JSON.stringify(prIds);
      }
    }

    await pool.query(
      `INSERT INTO "${schema}".mission_orders (
        id, user_id, user_id_kind,
        order_id, order_id_legacy, status,
        purchase_date, purchase_date_kind,
        created_at, created_at_kind,
        offer_snapshot,
        partner_record_status,
        partner_record_conversion_ids,
        partner_record_conversion_ids_kind,
        partner_record_conversion_ids_raw
      ) VALUES (
        $1, $2, $3,
        $4, $5, $6,
        $7, $8,
        $9, $10,
        $11::jsonb,
        $12,
        $13, $14, $15::jsonb
      )`,
      [
        id,
        userHex ?? null,
        userHex ? 'objectid' : null,
        typeof row.order_id === 'string' ? row.order_id : null,
        typeof row.orderId === 'string' ? row.orderId : null,
        typeof row.status === 'string' ? row.status : null,
        row.purchase_date instanceof Date ? row.purchase_date : null,
        row.purchase_date instanceof Date ? 'date' : null,
        row.createdAt instanceof Date ? row.createdAt : null,
        row.createdAt instanceof Date ? 'date' : null,
        row.offer_snapshot !== undefined
          ? JSON.stringify(row.offer_snapshot)
          : null,
        typeof row.partner_record_status === 'string'
          ? row.partner_record_status
          : null,
        prArr,
        prKind,
        prRaw,
      ],
    );
  };

  const insertTap = async (row: Record<string, unknown>) => {
    const id = oidHex(row._id) ?? defaultHex();
    const userHex = oidHex(row.user_id) ?? null;
    await pool.query(
      `INSERT INTO "${schema}".tracking_taps (
        id, user_id, offer_id, partner, flow, result, occurred_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        id,
        userHex,
        typeof row.offer_id === 'number' ? row.offer_id : null,
        typeof row.partner === 'string' ? row.partner : null,
        typeof row.flow === 'string' ? row.flow : null,
        typeof row.result === 'string' ? row.result : null,
        row.occurred_at instanceof Date ? row.occurred_at : null,
      ],
    );
  };

  const insertPayout = async (row: Record<string, unknown>) => {
    const id = oidHex(row._id) ?? defaultHex();
    const userHex = oidHex(row.user_id) ?? defaultHex();
    const absentKeys: string[] = [];
    const nullKeys: string[] = [];
    if (row.market === null) nullKeys.push('market');
    await pool.query(
      `INSERT INTO "${schema}".withdraws (
        id, user_id, user_id_kind,
        amount_total, amount_net, amount_net_kind,
        percent_fee, status, rejection_code,
        method, conversion_id, currency, market, created_at,
        stored_absent_keys, stored_null_keys
      ) VALUES (
        $1, $2, 'objectid',
        0, $3, 'number',
        0, $4, $5,
        'bank', '{}', $6, $7, $8,
        $9, $10
      )`,
      [
        id,
        userHex,
        typeof row.amount_net === 'number' ? String(row.amount_net) : '0',
        typeof row.status === 'string' ? row.status : 'paid',
        typeof row.rejection_code === 'string' ? row.rejection_code : null,
        typeof row.currency === 'string' ? row.currency : 'THB',
        typeof row.market === 'string' ? row.market : null,
        row.createdAt instanceof Date ? row.createdAt : null,
        absentKeys.length > 0 ? absentKeys : null,
        nullKeys.length > 0 ? nullKeys : null,
      ],
    );
  };

  const insertCompensation = async (row: Record<string, unknown>) => {
    const id = oidHex(row._id) ?? defaultHex();
    const userHex = oidHex(row.user_id) ?? defaultHex();
    const adminId =
      typeof row.admin === 'string'
        ? row.admin
        : LOWER_HEX.test(String(row.admin_id ?? ''))
          ? String(row.admin_id)
          : 'synthetic-admin';
    await pool.query(
      `INSERT INTO "${schema}".wallet_adjustments (
        id, user_id, type, amount, currency, reason, reward_kind, reference,
        compensation_order_raw,
        admin_id, admin_name, idempotency_key, idempotency_effect_hash, created_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8,
        $9::jsonb,
        $10, $11, $12, $13, $14
      )`,
      [
        id,
        userHex,
        String(row.type ?? 'credit'),
        typeof row.amount === 'number' ? String(row.amount) : '0',
        typeof row.currency === 'string' ? row.currency : null,
        String(row.reason ?? 'synthetic reason'),
        typeof row.reward_kind === 'string' ? row.reward_kind : null,
        typeof row.reference === 'string' ? row.reference : null,
        row.compensation_order !== undefined
          ? JSON.stringify(row.compensation_order)
          : null,
        adminId,
        'synthetic-admin-name',
        String(row.idempotency_key ?? `key-${id}`),
        `hash-${id}`,
        row.createdAt instanceof Date ? row.createdAt : null,
      ],
    );
  };

  return {
    port: () => new PostgresUniversalSearchAdapter(pool, schema),
    supportsDuplicateConversionId: false,
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".conversions, "${schema}".mission_orders, "${schema}".tracking_taps, "${schema}".withdraws, "${schema}".wallet_adjustments CASCADE`,
      );
    },
    store: async (kind: StoreKind, ...rows) => {
      for (const row of rows) {
        if (kind === 'conversions') await insertConversion(row);
        else if (kind === 'claims') await insertClaim(row);
        else if (kind === 'taps') await insertTap(row);
        else if (kind === 'payouts') await insertPayout(row);
        else await insertCompensation(row);
      }
    },
    brokenPort: () => new PostgresUniversalSearchAdapter(pool, brokenSchema),
  };
}

describePostgres(
  'PostgresUniversalSearchAdapter contract on PostgreSQL (Wave 3D-6b)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('univsearch');
      brokenSchema = await server.createSchema('univsearchbroken');
      pool = server.newPool(6);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    it('refuses an invalid schema identifier', () => {
      expect(
        () => new PostgresUniversalSearchAdapter({} as Pool, 'bad-schema!'),
      ).toThrow(/schema/i);
    });

    describeUniversalSearchPortContract('PostgreSQL', () =>
      createHarness(pool, schema, brokenSchema),
    );

    describeZones(`with the database TimeZone ${ZONE}`, () => {
      let zonedPool: Pool;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const current = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (current.rows[0] as { name: string }).name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonedPool = server.newPool(6);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeUniversalSearchPortContract(`PostgreSQL, ${ZONE}`, () =>
        createHarness(zonedPool, schema, brokenSchema),
      );
    });
  },
);
