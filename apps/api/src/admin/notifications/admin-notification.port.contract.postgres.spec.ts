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
  describeAdminNotificationPortContract,
  type AdminNotificationContractHarness,
  type StoreKind,
} from './admin-notification.port.contract';
import { PostgresAdminNotificationAdapter } from './admin-notification.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-notification postgres spec] skipped: ${skipReason}`);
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

function encodeNullableText(raw: unknown): {
  value: string | null;
  kind: string | null;
  rawJson: string | null;
  absent: boolean;
  isNull: boolean;
} {
  if (raw === undefined) {
    return {
      value: null,
      kind: 'absent',
      rawJson: null,
      absent: true,
      isNull: false,
    };
  }
  if (raw === null) {
    return {
      value: null,
      kind: 'null',
      rawJson: 'null',
      absent: false,
      isNull: true,
    };
  }
  return {
    value: String(raw),
    kind: 'string',
    rawJson: JSON.stringify(raw),
    absent: false,
    isNull: false,
  };
}

function encodeNullableUserId(raw: unknown): {
  value: string;
  kind: string | null;
  rawJson: string | null;
  absent: boolean;
  isNull: boolean;
} {
  const oid = oidHex(raw);
  if (oid) {
    return {
      value: oid,
      kind: 'objectid',
      rawJson: null,
      absent: false,
      isNull: false,
    };
  }
  if (raw === undefined) {
    return {
      value: defaultHex(),
      kind: 'absent',
      rawJson: null,
      absent: true,
      isNull: false,
    };
  }
  if (raw === null) {
    return {
      value: defaultHex(),
      kind: 'null',
      rawJson: 'null',
      absent: false,
      isNull: true,
    };
  }
  const str = String(raw);
  return {
    value: LOWER_HEX.test(str.toLowerCase()) ? str.toLowerCase() : defaultHex(),
    kind: 'string',
    rawJson: JSON.stringify(str),
    absent: false,
    isNull: false,
  };
}

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."withdraws" AS
    SELECT
      NULL::text AS id,
      NULL::text AS user_id,
      NULL::text AS user_id_kind,
      NULL::jsonb AS user_id_raw,
      NULL::numeric AS amount_net,
      NULL::text AS amount_net_kind,
      NULL::text AS currency,
      NULL::text AS currency_kind,
      NULL::text AS status,
      NULL::text AS status_kind,
      NULL::jsonb AS status_raw,
      NULL::text AS market,
      NULL::timestamptz AS created_at,
      NULL::text AS created_at_kind,
      NULL::text[] AS stored_absent_keys,
      NULL::text[] AS stored_null_keys
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."offers" AS
    SELECT
      NULL::text AS id,
      NULL::text AS offer_name,
      NULL::text AS offer_name_display,
      NULL::text AS partner_display_name,
      NULL::text AS source,
      NULL::text AS status,
      NULL::boolean AS is_global,
      NULL::jsonb AS countries_iso,
      NULL::timestamptz AS created_at,
      NULL::text[] AS stored_null_keys
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."affiliate_mint_reservations" AS
    SELECT
      NULL::text AS id,
      NULL::text AS status,
      NULL::numeric AS offer_id,
      NULL::text AS offer_id_kind,
      NULL::timestamptz AS lease_expires_at,
      NULL::text AS lease_expires_at_kind
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."conversions" AS
    SELECT
      NULL::text AS id,
      NULL::bigint AS conversion_id,
      NULL::text AS conversion_id_kind,
      NULL::jsonb AS conversion_id_raw,
      NULL::text AS conversion_status,
      NULL::text AS flag_reason,
      NULL::text AS offer_name,
      NULL::timestamptz AS datetime_conversion,
      NULL::text AS datetime_conversion_kind,
      NULL::text[] AS stored_absent_keys,
      NULL::text[] AS stored_null_keys
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."mission_orders" AS
    SELECT
      NULL::text AS id,
      NULL::text AS offer_name,
      NULL::text AS status,
      NULL::timestamptz AS created_at
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."users" AS
    SELECT
      NULL::text AS id,
      NULL::text AS username
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."admin_notification_reads" AS
    SELECT
      NULL::text AS id,
      NULL::text AS item_key,
      NULL::text AS read_by_admin_id,
      NULL::timestamptz AS read_at
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
}

function createHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): AdminNotificationContractHarness {
  let seq = 1;

  const insertWithdrawal = async (row: Record<string, unknown>) => {
    const id = oidHex(row._id) ?? defaultHex();
    const user = encodeNullableUserId(row.user_id);
    const status = encodeNullableText(row.status);
    const currency = encodeNullableText(row.currency);
    const absentKeys: string[] = [];
    const nullKeys: string[] = [];

    if (user.absent) absentKeys.push('user_id');
    if (user.isNull) nullKeys.push('user_id');
    if (status.absent) absentKeys.push('status');
    if (status.isNull) nullKeys.push('status');
    if (currency.absent) absentKeys.push('currency');
    if (currency.isNull) nullKeys.push('currency');

    let netVal = '0';
    let netKind: string | null = 'number';
    if (row.amount_net === undefined) {
      netKind = 'absent';
      absentKeys.push('amount_net');
    } else if (row.amount_net === null) {
      netKind = 'null';
      nullKeys.push('amount_net');
    } else {
      netVal = String(row.amount_net);
    }

    let createdAtKind: string | null = 'date';
    if (row.createdAt === undefined) {
      createdAtKind = 'absent';
      absentKeys.push('createdAt');
    } else if (row.createdAt === null) {
      createdAtKind = 'null';
      nullKeys.push('createdAt');
    }

    await pool.query(
      `INSERT INTO "${schema}".withdraws (
        id, user_id, user_id_kind, user_id_raw,
        amount_total, amount_net, amount_net_kind,
        percent_fee, status, status_kind, status_raw,
        method, conversion_id, currency, currency_kind,
        market, created_at, created_at_kind,
        stored_absent_keys, stored_null_keys
      ) VALUES (
        $1, $2, $3, $4::jsonb,
        0, $5, $6,
        0, $7, $8, $9::jsonb,
        $10, '{}', $11, $12,
        $13, $14, $15,
        $16, $17
      )`,
      [
        id,
        user.value,
        user.kind,
        user.rawJson,
        netVal,
        netKind,
        status.value ?? '',
        status.kind,
        status.rawJson,
        typeof row.method === 'string' ? row.method : 'bank',
        currency.value ?? '',
        currency.kind,
        typeof row.market === 'string' ? row.market : null,
        row.createdAt instanceof Date ? row.createdAt : null,
        createdAtKind,
        absentKeys.length > 0 ? absentKeys : null,
        nullKeys.length > 0 ? nullKeys : null,
      ],
    );
  };

  const insertOffer = async (row: Record<string, unknown>) => {
    const id = oidHex(row._id) ?? defaultHex();
    const nullKeys: string[] = [];
    for (const k of [
      'offer_name',
      'offer_name_display',
      'partner_display_name',
      'source',
      'createdAt',
    ]) {
      if (row[k] === null) nullKeys.push(k);
    }
    await pool.query(
      `INSERT INTO "${schema}".offers (
        id, offer_id, status, offer_name, offer_name_display,
        partner_display_name, source, is_global, countries_iso,
        created_at, stored_null_keys
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8, $9::jsonb,
        $10, $11
      )`,
      [
        id,
        typeof row.offer_id === 'number' ? row.offer_id : 9000 + seq++,
        typeof row.status === 'string' ? row.status : null,
        typeof row.offer_name === 'string' ? row.offer_name : null,
        typeof row.offer_name_display === 'string'
          ? row.offer_name_display
          : null,
        typeof row.partner_display_name === 'string'
          ? row.partner_display_name
          : null,
        typeof row.source === 'string' ? row.source : null,
        typeof row.is_global === 'boolean' ? row.is_global : null,
        Array.isArray(row.countries_iso)
          ? JSON.stringify(row.countries_iso)
          : null,
        row.createdAt instanceof Date ? row.createdAt : null,
        nullKeys.length > 0 ? nullKeys : null,
      ],
    );
  };

  const insertReservation = async (row: Record<string, unknown>) => {
    const id = String(row._id);
    const hasOffer = typeof row.offer_id === 'number';
    const hasLease = row.lease_expires_at instanceof Date;
    await pool.query(
      `INSERT INTO "${schema}".affiliate_mint_reservations (
        id, status, offer_id, offer_id_kind, offer_id_raw,
        lease_expires_at, lease_expires_at_kind, lease_expires_at_raw
      ) VALUES (
        $1, $2, $3, $4, $5::jsonb,
        $6, $7, $8::jsonb
      )`,
      [
        id,
        typeof row.status === 'string' ? row.status : null,
        hasOffer ? String(row.offer_id) : null,
        hasOffer ? 'value' : row.offer_id === null ? 'null' : null,
        row.offer_id === null ? 'null' : null,
        hasLease ? (row.lease_expires_at as Date) : null,
        hasLease ? 'value' : row.lease_expires_at === null ? 'null' : null,
        row.lease_expires_at === null ? 'null' : null,
      ],
    );
  };

  const insertConversion = async (row: Record<string, unknown>) => {
    const id = oidHex(row._id) ?? defaultHex();
    const absentKeys: string[] = [];
    const nullKeys: string[] = [];

    let convIdNum = 900_000 + seq++;
    let convIdKind: string | null = 'number';
    let convIdRaw: string | null = null;
    if (row.conversion_id === undefined) {
      absentKeys.push('conversion_id');
      convIdKind = 'absent';
    } else if (row.conversion_id === null) {
      nullKeys.push('conversion_id');
      convIdKind = 'null';
    } else if (typeof row.conversion_id === 'string') {
      convIdKind = 'string';
      convIdRaw = JSON.stringify(row.conversion_id);
      convIdNum = Number(row.conversion_id) || convIdNum;
    } else {
      convIdNum = Number(row.conversion_id);
    }

    if (row.offer_name === undefined) absentKeys.push('offer_name');
    else if (row.offer_name === null) nullKeys.push('offer_name');

    let dtKind: string | null = 'date';
    if (row.datetime_conversion === undefined) {
      absentKeys.push('datetime_conversion');
      dtKind = 'absent';
    } else if (row.datetime_conversion === null) {
      nullKeys.push('datetime_conversion');
      dtKind = 'null';
    }

    await pool.query(
      `INSERT INTO "${schema}".conversions (
        id, conversion_id, conversion_id_kind, conversion_id_raw,
        offer_id, offer_name, merchant_id,
        conversion_status, flag_reason,
        datetime_conversion, datetime_conversion_kind,
        currency, sale_amount, payout,
        stored_absent_keys, stored_null_keys
      ) VALUES (
        $1, $2, $3, $4::jsonb,
        0, $5, 0,
        $6, $7,
        $8, $9,
        'THB', 0, 0,
        $10, $11
      )`,
      [
        id,
        convIdNum,
        convIdKind,
        convIdRaw,
        typeof row.offer_name === 'string' ? row.offer_name : '',
        typeof row.conversion_status === 'string' ? row.conversion_status : '',
        typeof row.flag_reason === 'string' ? row.flag_reason : null,
        row.datetime_conversion instanceof Date
          ? row.datetime_conversion
          : new Date('2026-11-01T00:00:00.000Z'),
        dtKind,
        absentKeys.length > 0 ? absentKeys : null,
        nullKeys.length > 0 ? nullKeys : null,
      ],
    );
  };

  const insertClaim = async (row: Record<string, unknown>) => {
    const id = oidHex(row._id) ?? defaultHex();
    const hasCreatedAt = row.createdAt instanceof Date;
    await pool.query(
      `INSERT INTO "${schema}".mission_orders (
        id, offer_name, status, created_at, created_at_kind
      ) VALUES ($1, $2, $3, $4, $5)`,
      [
        id,
        typeof row.offer_name === 'string' ? row.offer_name : null,
        typeof row.status === 'string' ? row.status : null,
        hasCreatedAt ? (row.createdAt as Date) : null,
        hasCreatedAt ? 'date' : null,
      ],
    );
  };

  const insertMember = async (row: Record<string, unknown>) => {
    const id = oidHex(row._id) ?? defaultHex();
    await pool.query(
      `INSERT INTO "${schema}".users (
        id, id_firebase, email, username
      ) VALUES ($1, $2, $3, $4)`,
      [
        id,
        typeof row.id_firebase === 'string' ? row.id_firebase : `fb-${id}`,
        typeof row.email === 'string' ? row.email : null,
        typeof row.username === 'string' ? row.username : null,
      ],
    );
  };

  const insertRead = async (row: Record<string, unknown>) => {
    await pool.query(
      `INSERT INTO "${schema}".admin_notification_reads (
        id, item_key, read_by_admin_id, read_at
      ) VALUES ($1, $2, $3, $4)`,
      [
        oidHex(row._id) ?? defaultHex(),
        String(row.item_key),
        String(row.read_by_admin_id),
        row.read_at as Date,
      ],
    );
  };

  return {
    port: () => new PostgresAdminNotificationAdapter(pool, schema),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".withdraws, "${schema}".offers, "${schema}".affiliate_mint_reservations, "${schema}".conversions, "${schema}".mission_orders, "${schema}".users, "${schema}".admin_notification_reads CASCADE`,
      );
    },
    store: async (kind: StoreKind, ...rows) => {
      for (const row of rows) {
        if (kind === 'withdrawals') await insertWithdrawal(row);
        else if (kind === 'offers') await insertOffer(row);
        else if (kind === 'reservations') await insertReservation(row);
        else if (kind === 'conversions') await insertConversion(row);
        else if (kind === 'claims') await insertClaim(row);
        else if (kind === 'members') await insertMember(row);
        else await insertRead(row);
      }
    },
    storedReads: async () => {
      const res = await pool.query<{
        item_key: string;
        read_by_admin_id: string;
        read_at_utc: string;
      }>(
        `SELECT item_key, read_by_admin_id, to_char(read_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS read_at_utc
         FROM "${schema}".admin_notification_reads`,
      );
      return res.rows.map((r) => ({
        item_key: r.item_key,
        read_by_admin_id: r.read_by_admin_id,
        read_at: new Date(r.read_at_utc),
      }));
    },
    brokenPort: () => new PostgresAdminNotificationAdapter(pool, brokenSchema),
  };
}

describePostgres(
  'PostgresAdminNotificationAdapter contract on PostgreSQL (Wave 3D-6b)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('adminnotif');
      brokenSchema = await server.createSchema('adminnotifbroken');
      pool = server.newPool(6);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    it('refuses an invalid schema identifier', () => {
      expect(
        () => new PostgresAdminNotificationAdapter({} as Pool, 'bad-schema!'),
      ).toThrow(/schema/i);
    });

    describeAdminNotificationPortContract('PostgreSQL', () =>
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

      describeAdminNotificationPortContract(`PostgreSQL, ${ZONE}`, () =>
        createHarness(zonedPool, schema, brokenSchema),
      );
    });
  },
);
