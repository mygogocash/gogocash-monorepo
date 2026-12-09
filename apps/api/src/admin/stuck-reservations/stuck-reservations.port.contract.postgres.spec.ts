import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { WriteFenceLostError } from 'src/common/scheduler-lock/scheduler-fence';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeStuckReservationsPortContract,
  type StuckReservationsContractHarness,
} from './stuck-reservations.port.contract';
import {
  decodeReservationRow,
  PostgresStuckReservationsAdapter,
  RESERVATION_SELECT,
} from './stuck-reservations.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[stuck-reservations postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;

const PRESENCE_FIELDS = new Set([
  'source',
  'user_id',
  'offer_id',
  'merchant_id',
  'destination_hash',
  'destination_url',
  'lease_expires_at',
  'provider_started_at',
  'provider_status_code',
  'tracked_deeplink',
]);

const KNOWN_RES_FIELDS = new Set([
  ...PRESENCE_FIELDS,
  'status',
  'owner_token',
  'attempt_token',
  'provider_succeeded_at',
  'provider_rejected_at',
  'committed_at',
  'pre_mint_failed_at',
  'failure_code',
  'expires_at',
  'created_at',
  'updated_at',
  'ops_alerted_at',
]);

function isPlainObject(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function encodeWithMarkers(value: unknown): unknown {
  if (value instanceof Types.ObjectId) {
    return { $oid: value.toHexString().toLowerCase() };
  }
  if (value instanceof Date) {
    return { $date: value.toISOString() };
  }
  if (Array.isArray(value)) return value.map(encodeWithMarkers);
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, encodeWithMarkers(v)]),
    );
  }
  return value;
}

const STATUS_ENUM = new Set([
  'reserved',
  'pre_mint_failed',
  'provider_started',
  'provider_rejected',
  'provider_succeeded',
  'committed',
]);

function buildReservationParams(row: Row, seq: number) {
  const has = (k: string) => Object.prototype.hasOwnProperty.call(row, k);
  const absentKeys: string[] = [];
  const nullKeys: string[] = [];
  const rawFields: Row = {};
  const extraProps: Row = {};

  for (const field of KNOWN_RES_FIELDS) {
    if (!has(field)) {
      absentKeys.push(field);
    } else if (row[field] === null) {
      nullKeys.push(field);
    }
  }
  for (const [key, value] of Object.entries(row)) {
    if (key === '_id' || KNOWN_RES_FIELDS.has(key)) continue;
    extraProps[key] = encodeWithMarkers(value);
  }

  const presenceText = (field: string) => {
    if (!has(field))
      return {
        val: null as string | null,
        kind: null as string | null,
        raw: null as string | null,
      };
    if (row[field] === null) return { val: null, kind: 'null', raw: 'null' };
    if (typeof row[field] === 'string')
      return { val: row[field] as string, kind: 'value', raw: null };
    rawFields[field] = encodeWithMarkers(row[field]);
    return { val: null, kind: null, raw: null };
  };

  const presenceNumber = (field: string, integerOnly = false) => {
    if (!has(field))
      return {
        val: null as number | null,
        kind: null as string | null,
        raw: null as string | null,
      };
    if (row[field] === null) return { val: null, kind: 'null', raw: 'null' };
    const v = row[field];
    if (
      typeof v === 'number' &&
      Number.isFinite(v) &&
      (!integerOnly || Number.isInteger(v))
    ) {
      return { val: v, kind: 'value', raw: null };
    }
    rawFields[field] = encodeWithMarkers(v);
    return { val: null, kind: null, raw: null };
  };

  const presenceDate = (field: string) => {
    if (!has(field))
      return {
        val: null as string | null,
        kind: null as string | null,
        raw: null as string | null,
      };
    if (row[field] === null) return { val: null, kind: 'null', raw: 'null' };
    if (row[field] instanceof Date)
      return { val: row[field].toISOString(), kind: 'value', raw: null };
    rawFields[field] = encodeWithMarkers(row[field]);
    return { val: null, kind: null, raw: null };
  };

  const source = presenceText('source');
  let userId: { val: string | null; kind: string | null; raw: string | null };
  if (!has('user_id')) {
    userId = { val: null, kind: null, raw: null };
  } else if (row.user_id === null) {
    userId = { val: null, kind: 'null', raw: 'null' };
  } else if (row.user_id instanceof Types.ObjectId) {
    userId = {
      val: row.user_id.toHexString().toLowerCase(),
      kind: 'value',
      raw: null,
    };
  } else {
    rawFields.user_id = encodeWithMarkers(row.user_id);
    userId = { val: null, kind: null, raw: null };
  }
  const offerId = presenceNumber('offer_id');
  const merchantId = presenceNumber('merchant_id');
  const destHash = presenceText('destination_hash');
  const destUrl = presenceText('destination_url');
  const leaseAt = presenceDate('lease_expires_at');
  const startedAt = presenceDate('provider_started_at');
  const statusCode = presenceNumber('provider_status_code', true);
  const trackedLink = presenceText('tracked_deeplink');

  let statusVal: string | null = null;
  if (has('status') && row.status !== null) {
    if (typeof row.status === 'string' && STATUS_ENUM.has(row.status)) {
      statusVal = row.status;
    } else {
      rawFields.status = encodeWithMarkers(row.status);
    }
  }

  const simpleText = (field: string): string | null => {
    if (!has(field) || row[field] === null) return null;
    if (typeof row[field] === 'string') return row[field] as string;
    rawFields[field] = encodeWithMarkers(row[field]);
    return null;
  };
  const simpleDate = (field: string): string | null => {
    if (!has(field) || row[field] === null) return null;
    if (row[field] instanceof Date) return row[field].toISOString();
    rawFields[field] = encodeWithMarkers(row[field]);
    return null;
  };

  const extra: Row = {
    __seq: seq,
    __absent_keys: absentKeys,
    __null_keys: nullKeys,
    ...(Object.keys(rawFields).length > 0 ? { __raw_fields: rawFields } : {}),
    ...(Object.keys(extraProps).length > 0
      ? { __extra_props: extraProps }
      : {}),
  };

  return {
    id: String(row._id),
    source,
    userId,
    offerId,
    merchantId,
    destHash,
    destUrl,
    statusVal,
    ownerToken: simpleText('owner_token'),
    attemptToken: simpleText('attempt_token'),
    leaseAt,
    startedAt,
    succeededAt: simpleDate('provider_succeeded_at'),
    rejectedAt: simpleDate('provider_rejected_at'),
    statusCode,
    committedAt: simpleDate('committed_at'),
    preMintFailedAt: simpleDate('pre_mint_failed_at'),
    failureCode: simpleText('failure_code'),
    trackedLink,
    expiresAt: simpleDate('expires_at'),
    createdAt: simpleDate('created_at'),
    updatedAt: simpleDate('updated_at'),
    opsAlertedAt: simpleDate('ops_alerted_at'),
    extra,
  };
}

async function upsertReservation(
  db: PgQueryExecutor,
  schema: string,
  row: Row,
  seq: number,
): Promise<void> {
  const p = buildReservationParams(row, seq);
  const table = pgTable('affiliate_mint_reservations', schema);
  await db.execute(pgSql`
    INSERT INTO ${table} (
      id,
      source, source_kind, source_raw,
      user_id, user_id_kind, user_id_raw,
      offer_id, offer_id_kind, offer_id_raw,
      merchant_id, merchant_id_kind, merchant_id_raw,
      destination_hash, destination_hash_kind, destination_hash_raw,
      destination_url, destination_url_kind, destination_url_raw,
      status, owner_token, attempt_token,
      lease_expires_at, lease_expires_at_kind, lease_expires_at_raw,
      provider_started_at, provider_started_at_kind, provider_started_at_raw,
      provider_succeeded_at, provider_rejected_at,
      provider_status_code, provider_status_code_kind, provider_status_code_raw,
      committed_at, pre_mint_failed_at, failure_code,
      tracked_deeplink, tracked_deeplink_kind, tracked_deeplink_raw,
      expires_at, created_at, updated_at, ops_alerted_at, extra
    ) VALUES (
      ${p.id},
      ${p.source.val}, ${p.source.kind}, ${p.source.raw}::jsonb,
      ${p.userId.val}, ${p.userId.kind}, ${p.userId.raw}::jsonb,
      ${p.offerId.val}, ${p.offerId.kind}, ${p.offerId.raw}::jsonb,
      ${p.merchantId.val}, ${p.merchantId.kind}, ${p.merchantId.raw}::jsonb,
      ${p.destHash.val}, ${p.destHash.kind}, ${p.destHash.raw}::jsonb,
      ${p.destUrl.val}, ${p.destUrl.kind}, ${p.destUrl.raw}::jsonb,
      ${p.statusVal}, ${p.ownerToken}, ${p.attemptToken},
      ${p.leaseAt.val}::timestamptz, ${p.leaseAt.kind}, ${p.leaseAt.raw}::jsonb,
      ${p.startedAt.val}::timestamptz, ${p.startedAt.kind}, ${p.startedAt.raw}::jsonb,
      ${p.succeededAt}::timestamptz, ${p.rejectedAt}::timestamptz,
      ${p.statusCode.val}, ${p.statusCode.kind}, ${p.statusCode.raw}::jsonb,
      ${p.committedAt}::timestamptz, ${p.preMintFailedAt}::timestamptz, ${p.failureCode},
      ${p.trackedLink.val}, ${p.trackedLink.kind}, ${p.trackedLink.raw}::jsonb,
      ${p.expiresAt}::timestamptz, ${p.createdAt}::timestamptz,
      ${p.updatedAt}::timestamptz, ${p.opsAlertedAt}::timestamptz,
      ${JSON.stringify(p.extra)}::jsonb
    )
    ON CONFLICT (id) DO UPDATE SET
      source = EXCLUDED.source, source_kind = EXCLUDED.source_kind, source_raw = EXCLUDED.source_raw,
      user_id = EXCLUDED.user_id, user_id_kind = EXCLUDED.user_id_kind, user_id_raw = EXCLUDED.user_id_raw,
      offer_id = EXCLUDED.offer_id, offer_id_kind = EXCLUDED.offer_id_kind, offer_id_raw = EXCLUDED.offer_id_raw,
      merchant_id = EXCLUDED.merchant_id, merchant_id_kind = EXCLUDED.merchant_id_kind, merchant_id_raw = EXCLUDED.merchant_id_raw,
      destination_hash = EXCLUDED.destination_hash, destination_hash_kind = EXCLUDED.destination_hash_kind, destination_hash_raw = EXCLUDED.destination_hash_raw,
      destination_url = EXCLUDED.destination_url, destination_url_kind = EXCLUDED.destination_url_kind, destination_url_raw = EXCLUDED.destination_url_raw,
      status = EXCLUDED.status, owner_token = EXCLUDED.owner_token, attempt_token = EXCLUDED.attempt_token,
      lease_expires_at = EXCLUDED.lease_expires_at, lease_expires_at_kind = EXCLUDED.lease_expires_at_kind, lease_expires_at_raw = EXCLUDED.lease_expires_at_raw,
      provider_started_at = EXCLUDED.provider_started_at, provider_started_at_kind = EXCLUDED.provider_started_at_kind, provider_started_at_raw = EXCLUDED.provider_started_at_raw,
      provider_succeeded_at = EXCLUDED.provider_succeeded_at, provider_rejected_at = EXCLUDED.provider_rejected_at,
      provider_status_code = EXCLUDED.provider_status_code, provider_status_code_kind = EXCLUDED.provider_status_code_kind, provider_status_code_raw = EXCLUDED.provider_status_code_raw,
      committed_at = EXCLUDED.committed_at, pre_mint_failed_at = EXCLUDED.pre_mint_failed_at, failure_code = EXCLUDED.failure_code,
      tracked_deeplink = EXCLUDED.tracked_deeplink, tracked_deeplink_kind = EXCLUDED.tracked_deeplink_kind, tracked_deeplink_raw = EXCLUDED.tracked_deeplink_raw,
      expires_at = EXCLUDED.expires_at, created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at, ops_alerted_at = EXCLUDED.ops_alerted_at,
      extra = EXCLUDED.extra
  `);
}

async function insertDeeplink(
  db: PgQueryExecutor,
  schema: string,
  row: Row,
  seq: number,
): Promise<void> {
  const has = (k: string) => Object.prototype.hasOwnProperty.call(row, k);
  const id =
    row._id instanceof Types.ObjectId
      ? row._id.toHexString().toLowerCase()
      : String(row._id).toLowerCase();
  const absentKeys: string[] = [];
  const nullKeys: string[] = [];
  const rawFields: Row = {};
  const extraProps: Row = {};
  const known = new Set([
    'source',
    'user_id',
    'offer_id',
    'merchant_id',
    'destination_hash',
    'destination_url',
    'deeplink',
  ]);
  for (const field of known) {
    if (!has(field)) absentKeys.push(field);
    else if (row[field] === null) nullKeys.push(field);
  }
  for (const [k, v] of Object.entries(row)) {
    if (k === '_id' || known.has(k)) continue;
    extraProps[k] = encodeWithMarkers(v);
  }

  let sourceVal: string | null = null;
  let sourceKind: string | null = null;
  let sourceNum: number | null = null;
  if (has('source')) {
    if (row.source === null) sourceKind = 'null';
    else if (typeof row.source === 'string') {
      sourceKind = 'string';
      sourceVal = row.source;
    } else if (typeof row.source === 'number') {
      sourceKind = 'number';
      sourceNum = row.source;
    }
  }

  let userIdVal: string | null = null;
  let userIdKind: string | null = null;
  if (has('user_id')) {
    if (row.user_id === null) userIdKind = 'null';
    else if (row.user_id instanceof Types.ObjectId) {
      userIdKind = 'objectid';
      userIdVal = row.user_id.toHexString().toLowerCase();
    } else if (typeof row.user_id === 'string') {
      userIdKind = 'string';
      userIdVal = row.user_id;
    } else {
      rawFields.user_id = encodeWithMarkers(row.user_id);
    }
  }

  let offerIdVal: number | null = null;
  let offerIdText: string | null = null;
  let offerIdKind: string | null = null;
  if (has('offer_id')) {
    if (row.offer_id === null) offerIdKind = 'null';
    else if (typeof row.offer_id === 'number') {
      offerIdKind = 'number';
      offerIdVal = row.offer_id;
    } else if (typeof row.offer_id === 'string') {
      offerIdKind = 'string';
      offerIdText = row.offer_id;
    }
  }

  let merchantIdVal: number | null = null;
  if (has('merchant_id') && row.merchant_id !== null) {
    if (typeof row.merchant_id === 'number') merchantIdVal = row.merchant_id;
    else rawFields.merchant_id = encodeWithMarkers(row.merchant_id);
  }

  let destHashVal: string | null = null;
  let destHashKind: string | null = null;
  let destHashNum: number | null = null;
  if (has('destination_hash')) {
    if (row.destination_hash === null) destHashKind = 'null';
    else if (typeof row.destination_hash === 'string') {
      destHashKind = 'string';
      destHashVal = row.destination_hash;
    } else if (typeof row.destination_hash === 'number') {
      destHashKind = 'number';
      destHashNum = row.destination_hash;
    }
  }

  let destUrlVal: string | null = null;
  let destUrlKind: string | null = null;
  if (has('destination_url')) {
    if (row.destination_url === null) destUrlKind = 'null';
    else if (typeof row.destination_url === 'string') {
      destUrlKind = 'string';
      destUrlVal = row.destination_url;
    }
  }

  const deeplinkVal =
    has('deeplink') && typeof row.deeplink === 'string' ? row.deeplink : null;

  const extra: Row = {
    __absent_keys: absentKeys,
    __null_keys: nullKeys,
    ...(Object.keys(rawFields).length > 0 ? { __raw_fields: rawFields } : {}),
    ...(Object.keys(extraProps).length > 0
      ? { __extra_props: extraProps }
      : {}),
  };

  const table = pgTable('deeplinks', schema);
  await db.execute(pgSql`
    INSERT INTO ${table} (
      id, source, source_kind, source_number,
      user_id, user_id_kind,
      offer_id, offer_id_text, offer_id_kind,
      merchant_id,
      destination_hash, destination_hash_kind, destination_hash_number,
      destination_url, destination_url_kind,
      deeplink, seq, extra
    ) VALUES (
      ${id}, ${sourceVal}, ${sourceKind}, ${sourceNum},
      ${userIdVal}, ${userIdKind},
      ${offerIdVal}, ${offerIdText}, ${offerIdKind},
      ${merchantIdVal},
      ${destHashVal}, ${destHashKind}, ${destHashNum},
      ${destUrlVal}, ${destUrlKind},
      ${deeplinkVal}, ${seq}, ${JSON.stringify(extra)}::jsonb
    )
  `);
}

async function installBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE OR REPLACE VIEW "${brokenSchema}".affiliate_mint_reservations AS
    SELECT
      ''::text COLLATE "C" AS id,
      ''::text COLLATE "C" AS source, ''::text COLLATE "C" AS source_kind, NULL::jsonb AS source_raw,
      ''::text COLLATE "C" AS user_id, ''::text COLLATE "C" AS user_id_kind, NULL::jsonb AS user_id_raw,
      0::numeric AS offer_id, ''::text COLLATE "C" AS offer_id_kind, NULL::jsonb AS offer_id_raw,
      0::numeric AS merchant_id, ''::text COLLATE "C" AS merchant_id_kind, NULL::jsonb AS merchant_id_raw,
      ''::text COLLATE "C" AS destination_hash, ''::text COLLATE "C" AS destination_hash_kind, NULL::jsonb AS destination_hash_raw,
      ''::text COLLATE "C" AS destination_url, ''::text COLLATE "C" AS destination_url_kind, NULL::jsonb AS destination_url_raw,
      ''::text COLLATE "C" AS status, ''::text COLLATE "C" AS owner_token, ''::text COLLATE "C" AS attempt_token,
      NULL::timestamptz AS lease_expires_at, ''::text COLLATE "C" AS lease_expires_at_kind, NULL::jsonb AS lease_expires_at_raw,
      NULL::timestamptz AS provider_started_at, ''::text COLLATE "C" AS provider_started_at_kind, NULL::jsonb AS provider_started_at_raw,
      NULL::timestamptz AS provider_succeeded_at, NULL::timestamptz AS provider_rejected_at,
      0::integer AS provider_status_code, ''::text COLLATE "C" AS provider_status_code_kind, NULL::jsonb AS provider_status_code_raw,
      NULL::timestamptz AS committed_at, NULL::timestamptz AS pre_mint_failed_at, ''::text COLLATE "C" AS failure_code,
      ''::text COLLATE "C" AS tracked_deeplink, ''::text COLLATE "C" AS tracked_deeplink_kind, NULL::jsonb AS tracked_deeplink_raw,
      NULL::timestamptz AS expires_at, NULL::timestamptz AS created_at, NULL::timestamptz AS updated_at, NULL::timestamptz AS ops_alerted_at,
      NULL::jsonb AS extra
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1;

    CREATE OR REPLACE VIEW "${brokenSchema}".deeplinks AS
    SELECT
      ''::text COLLATE "C" AS id,
      ''::text COLLATE "C" AS source, ''::text COLLATE "C" AS source_kind, 0::double precision AS source_number,
      ''::text COLLATE "C" AS user_id, ''::text COLLATE "C" AS user_id_kind,
      0::bigint AS offer_id, ''::text COLLATE "C" AS offer_id_text, ''::text COLLATE "C" AS offer_id_kind,
      0::bigint AS merchant_id,
      ''::text COLLATE "C" AS destination_hash, ''::text COLLATE "C" AS destination_hash_kind, 0::double precision AS destination_hash_number,
      ''::text COLLATE "C" AS destination_url, ''::text COLLATE "C" AS destination_url_kind,
      ''::text COLLATE "C" AS deeplink,
      NULL::timestamptz AS created_at, NULL::timestamptz AS updated_at,
      0::bigint AS seq, NULL::jsonb AS extra
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1;
  `);
}

describePostgres(
  'StuckReservationsPort contract on PostgreSQL (#6402 Part 32)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;
    let db: PgQueryExecutor;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('stuckresmain');
      brokenSchema = await server.createSchema('stuckresbroken');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await installBrokenViews(pool, brokenSchema);
      db = toPgExecutor(pool);
    });

    afterAll(async () => {
      await server?.stop();
    });

    const makeHarness = (
      getPool: () => Pool,
      getDb: () => PgQueryExecutor,
    ): (() => StuckReservationsContractHarness) => {
      let seq = 0;
      const h: StuckReservationsContractHarness = {
        port: () => new PostgresStuckReservationsAdapter(getPool(), schema),
        transactions: () =>
          new DirectPgTransactionAdapter(getPool(), {
            isolationLevel: 'REPEATABLE READ',
          }),
        reset: async () => {
          seq = 0;
          await getPool().query(
            `TRUNCATE TABLE "${schema}".affiliate_mint_reservations, "${schema}".deeplinks`,
          );
        },
        insertReservations: async (rows) => {
          for (const row of rows) {
            await upsertReservation(getDb(), schema, row, ++seq);
          }
        },
        insertDeeplinks: async (rows) => {
          for (const row of rows) {
            await insertDeeplink(getDb(), schema, row, ++seq);
          }
        },
        changeReservation: async (id, set, unset = []) => {
          const table = pgTable('affiliate_mint_reservations', schema);
          const existingRow = await getDb().queryOne<
            Parameters<typeof decodeReservationRow>[0]
          >(pgSql`
            SELECT ${pgRaw(RESERVATION_SELECT)}
            FROM ${table}
            WHERE id = ${id}
            LIMIT 1
          `);
          if (!existingRow) return;
          const prevSeq =
            typeof existingRow.extra?.__seq === 'number'
              ? (existingRow.extra.__seq as number)
              : ++seq;
          const current = decodeReservationRow(existingRow) as unknown as Row;
          for (const key of unset) {
            delete current[key];
          }
          Object.assign(current, set);
          await upsertReservation(getDb(), schema, current, prevSeq);
        },
        storedReservations: async () => {
          const table = pgTable('affiliate_mint_reservations', schema);
          const rows = await getDb().query<
            Parameters<typeof decodeReservationRow>[0]
          >(pgSql`
            SELECT ${pgRaw(RESERVATION_SELECT)}
            FROM ${table}
            ORDER BY COALESCE((extra ->> '__seq')::bigint, 9223372036854775807) ASC, id ASC
          `);
          return rows.map((row) => decodeReservationRow(row) as unknown as Row);
        },
        brokenPort: () =>
          new PostgresStuckReservationsAdapter(getPool(), brokenSchema),
        isStoreDownError: (error) =>
          error instanceof Error && !(error instanceof WriteFenceLostError),
        supportsDuplicateCachedDeeplinks: false,
      };
      return () => h;
    };

    describe('default database TimeZone', () => {
      describeStuckReservationsPortContract(
        'PostgreSQL',
        makeHarness(
          () => pool,
          () => db,
        ),
      );
    });

    describeZones(`with database TimeZone ${ZONE}`, () => {
      let zonedPool: Pool;
      let zonedDb: PgQueryExecutor;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const res = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (res.rows[0] as { name: string }).name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonedPool = server.newPool(4);
        zonedDb = toPgExecutor(zonedPool);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        if (database) {
          await server
            .newPool(1)
            .query(`ALTER DATABASE ${database} RESET TimeZone`);
        }
      });

      describeStuckReservationsPortContract(
        `PostgreSQL (${ZONE})`,
        makeHarness(
          () => zonedPool,
          () => zonedDb,
        ),
      );
    });
  },
);
