import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeQuestReconciliationPortContract,
  type QuestReconciliationHarness,
} from './quest-reconciliation.port.contract';
import { PostgresQuestReconciliationAdapter } from './quest-reconciliation.postgres.adapter';
import {
  parseUtcDate,
  toObjectId,
  toObjectIdHex,
  utcDateOrNullBind,
  utcIsoSelect,
} from './quest-task-engine.postgres.helpers';

const ZONE = 'America/New_York';
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[quest-reconciliation postgres spec] skipped: ${skipReason}`);
}
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".quest_conversion_quarantine AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS ambiguity_key,
           (1 / 0)::text AS source,
           (1 / 0)::text AS provider_account,
           (1 / 0)::text AS provider_conversion_id,
           (1 / 0)::text AS reason,
           0::integer AS observed_high_water_version,
           '{}'::jsonb AS payload,
           '{}'::jsonb AS authoritative_payload,
           now() AS authoritative_verified_at,
           (1 / 0)::text AS authoritative_source,
           'pending'::text AS status,
           now() AS resolved_at,
           (1 / 0)::text AS resolution_transition_id,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".quest_account_transitions AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS transition_id,
           (1 / 0)::text AS user_id,
           1::integer AS version,
           (1 / 0)::text AS registration_source,
           (1 / 0)::text AS referrer_id,
           now() AS occurred_at,
           (1 / 0)::text AS payload_hash,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".quest_conversion_transitions AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS transition_id,
           (1 / 0)::text AS source,
           (1 / 0)::text AS provider_account,
           (1 / 0)::text AS provider_conversion_id,
           (1 / 0)::text AS conversion_id,
           1::integer AS transition_version,
           (1 / 0)::text AS from_status,
           (1 / 0)::text AS to_status,
           (1 / 0)::text AS event_type,
           now() AS occurred_at,
           (1 / 0)::text AS ordering_key,
           (1 / 0)::text AS payload_hash,
           '{}'::jsonb AS previous,
           '{}'::jsonb AS "current",
           false AS quarantined,
           (1 / 0)::text AS quarantine_reason,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".quest_reconciliation_cursors AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS owner_token,
           now() AS lease_expires_at,
           (1 / 0)::text AS account_high_water_id,
           (1 / 0)::text AS conversion_high_water_id,
           now() AS updated_at,
           '{}'::jsonb AS extra
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".conversions AS
    SELECT (1 / 0)::text AS id,
           1::bigint AS conversion_id,
           (1 / 0)::text AS source,
           (1 / 0)::text AS provider_account,
           (1 / 0)::text AS provider_conversion_id,
           (1 / 0)::text AS conversion_status,
           (1 / 0)::text AS offer_name,
           false AS quest_synthetic_reward,
           now() AS datetime_conversion,
           (1 / 0)::text AS partner_status,
           now() AS partner_paid_at,
           now() AS partner_approved_at,
           now() AS partner_reversal_open_at,
           false AS ingest_fx_pending,
           '0'::text AS payout,
           '0'::text AS terms_fee_percent,
           '0'::text AS terms_max_cap,
           '0'::text AS locked_cashback,
           ARRAY[]::text[] AS stored_absent_keys,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".fee_rates AS
    SELECT (1 / 0)::text AS id, '20'::text AS system, '30'::text AS max_cap
    WHERE (1 / 0) = 0;
  `);
}

function makeSchemaPool(
  rawPool: Pool,
  schema: string,
  timeZone?: string,
): PgConnection {
  const setupSql = timeZone
    ? `SET search_path TO "${schema}"; SET TIME ZONE '${timeZone}';`
    : `SET search_path TO "${schema}";`;
  return {
    query: (async (text: string, values?: unknown[]) => {
      const client = await rawPool.connect();
      try {
        await client.query(setupSql);
        return await client.query(text, values);
      } finally {
        client.release();
      }
    }) as Pool['query'],
  };
}

function dateOrNull(val: unknown): Date | string | null {
  if (val instanceof Date || typeof val === 'string') return val;
  return null;
}

describePostgres(
  'PostgresQuestReconciliationAdapter on real PostgreSQL 19',
  () => {
    jest.setTimeout(60_000);
    let server: TestPostgres;
    let schema: string;
    let brokenSchema: string;
    let pool: Pool;
    let schemaPool: PgConnection;
    let brokenPool: PgConnection;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('questrecon');
      brokenSchema = await server.createSchema('questreconbroken');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
      schemaPool = makeSchemaPool(pool, schema);
      brokenPool = makeSchemaPool(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    const makeHarness = (
      getConn: () => PgConnection = () => schemaPool,
    ): QuestReconciliationHarness => ({
      capabilities: {
        supportsNonObjectAuthoritativePayload: false,
        supportsStringAuthoritativeVerifiedAt: false,
        supportsUnconstrainedConversionTransitions: false,
      },
      port: () => new PostgresQuestReconciliationAdapter(getConn(), schema),
      brokenPort: () =>
        new PostgresQuestReconciliationAdapter(brokenPool, brokenSchema),
      isStoreFailure: (error: unknown) => {
        if (!(error instanceof Error)) return false;
        const code = (error as { code?: unknown }).code;
        return (
          code === '22012' ||
          code === '55000' ||
          error.name === 'RedactedPostgresError' ||
          error.message.includes('test database failed')
        );
      },
      reset: async () => {
        await pool.query(
          `TRUNCATE "${schema}".quest_conversion_quarantine,
                  "${schema}".quest_account_transitions,
                  "${schema}".quest_conversion_transitions,
                  "${schema}".quest_reconciliation_cursors,
                  "${schema}".conversions,
                  "${schema}".fee_rates CASCADE`,
        );
      },
      insertQuarantine: async (rows: Row[]) => {
        const exec = toPgExecutor(pool);
        const table = pgTable('quest_conversion_quarantine', schema);
        for (const row of rows) {
          const hasAuthPayload =
            'authoritative_payload' in row &&
            row.authoritative_payload !== undefined;
          await exec.execute(pgSql`
          INSERT INTO ${table} (
            id, ambiguity_key, source, provider_account, provider_conversion_id,
            reason, observed_high_water_version, payload,
            authoritative_payload, authoritative_verified_at, authoritative_source,
            status, resolved_at, resolution_transition_id, created_at
          ) VALUES (
            ${toObjectIdHex(row._id)},
            ${String(row.ambiguity_key)},
            ${String(row.source)},
            ${String(row.provider_account)},
            ${String(row.provider_conversion_id)},
            ${String(row.reason)},
            ${Number(row.observed_high_water_version)}::integer,
            ${JSON.stringify(row.payload)}::jsonb,
            ${hasAuthPayload && row.authoritative_payload !== null ? JSON.stringify(row.authoritative_payload) : null}::jsonb,
            ${utcDateOrNullBind(dateOrNull(row.authoritative_verified_at))},
            ${typeof row.authoritative_source === 'string' ? row.authoritative_source : null},
            ${String(row.status)},
            ${utcDateOrNullBind(dateOrNull(row.resolved_at))},
            ${typeof row.resolution_transition_id === 'string' ? row.resolution_transition_id : null},
            ${utcDateOrNullBind(dateOrNull(row.createdAt))}
          )
        `);
        }
      },
      insertAccountTransitions: async (rows: Row[]) => {
        const exec = toPgExecutor(pool);
        const table = pgTable('quest_account_transitions', schema);
        for (const row of rows) {
          await exec.execute(pgSql`
          INSERT INTO ${table} (
            id, transition_id, user_id, version, registration_source,
            referrer_id, occurred_at, payload_hash, created_at
          ) VALUES (
            ${toObjectIdHex(row._id)},
            ${String(row.transition_id)},
            ${toObjectIdHex(row.user_id)},
            ${Number(row.version)}::integer,
            ${String(row.registration_source)},
            ${row.referrer_id ? toObjectIdHex(row.referrer_id) : null},
            ${utcDateOrNullBind(dateOrNull(row.occurred_at))},
            ${String(row.payload_hash)},
            ${utcDateOrNullBind(dateOrNull(row.createdAt))}
          )
        `);
        }
      },
      insertConversionTransitions: async (rows: Row[]) => {
        const exec = toPgExecutor(pool);
        const table = pgTable('quest_conversion_transitions', schema);
        for (const row of rows) {
          await exec.execute(pgSql`
          INSERT INTO ${table} (
            id, transition_id, source, provider_account, provider_conversion_id,
            conversion_id, transition_version, from_status, to_status,
            event_type, occurred_at, ordering_key, payload_hash,
            previous, "current", quarantined, quarantine_reason, created_at
          ) VALUES (
            ${toObjectIdHex(row._id)},
            ${String(row.transition_id)},
            ${String(row.source)},
            ${String(row.provider_account)},
            ${String(row.provider_conversion_id)},
            ${row.conversion_id ? toObjectIdHex(row.conversion_id) : null},
            ${Number(row.transition_version)}::integer,
            ${typeof row.from_status === 'string' ? row.from_status : null},
            ${String(row.to_status)},
            ${String(row.event_type)},
            ${utcDateOrNullBind(dateOrNull(row.occurred_at))},
            ${String(row.ordering_key)},
            ${String(row.payload_hash)},
            ${row.previous ? JSON.stringify(row.previous) : null}::jsonb,
            ${JSON.stringify(row.current)}::jsonb,
            ${Boolean(row.quarantined ?? false)}::boolean,
            ${typeof row.quarantine_reason === 'string' ? row.quarantine_reason : null},
            ${utcDateOrNullBind(dateOrNull(row.createdAt))}
          )
        `);
        }
      },
      insertCursors: async (rows: Row[]) => {
        const exec = toPgExecutor(pool);
        const table = pgTable('quest_reconciliation_cursors', schema);
        for (const row of rows) {
          const nullLease =
            'lease_expires_at' in row && row.lease_expires_at === null;
          const extra = nullLease ? { __null_lease: true } : null;
          await exec.execute(pgSql`
          INSERT INTO ${table} (
            id, owner_token, lease_expires_at, account_high_water_id,
            conversion_high_water_id, extra
          ) VALUES (
            ${String(row._id)},
            ${typeof row.owner_token === 'string' ? row.owner_token : null},
            ${utcDateOrNullBind(dateOrNull(row.lease_expires_at))},
            ${row.account_high_water_id ? toObjectIdHex(row.account_high_water_id) : null},
            ${row.conversion_high_water_id ? toObjectIdHex(row.conversion_high_water_id) : null},
            ${extra ? JSON.stringify(extra) : null}::jsonb
          )
        `);
        }
      },
      insertOrders: async (rows: Row[]) => {
        const exec = toPgExecutor(pool);
        const table = pgTable('conversions', schema);
        for (const row of rows) {
          const absentKeys: string[] = [];
          for (const reqField of [
            'offer_id',
            'merchant_id',
            'offer_name',
            'sale_amount',
            'currency',
          ]) {
            if (!(reqField in row) || row[reqField] === undefined) {
              absentKeys.push(reqField);
            }
          }
          await exec.execute(pgSql`
          INSERT INTO ${table} (
            id, conversion_id, source, conversion_status, payout,
            offer_id, merchant_id, offer_name, sale_amount, currency,
            datetime_conversion, terms_fee_percent, terms_max_cap,
            locked_cashback, locked_payout, locked_at, stored_absent_keys
          ) VALUES (
            ${toObjectIdHex(row._id)},
            ${Number(row.conversion_id)}::bigint,
            ${typeof row.source === 'string' ? row.source : 'involve'},
            ${String(row.conversion_status)},
            ${String(row.payout)},
            ${typeof row.offer_id === 'number' ? row.offer_id : 0}::bigint,
            ${typeof row.merchant_id === 'number' ? row.merchant_id : 0}::bigint,
            ${typeof row.offer_name === 'string' ? row.offer_name : ''},
            ${typeof row.sale_amount === 'number' ? String(row.sale_amount) : '0'},
            ${typeof row.currency === 'string' ? row.currency : 'THB'},
            ${utcDateOrNullBind(dateOrNull(row.datetime_conversion))},
            ${typeof row.terms_fee_percent === 'number' ? String(row.terms_fee_percent) : null},
            ${typeof row.terms_max_cap === 'number' ? String(row.terms_max_cap) : null},
            ${typeof row.locked_cashback === 'number' ? String(row.locked_cashback) : null},
            ${typeof row.locked_payout === 'number' ? String(row.locked_payout) : null},
            ${utcDateOrNullBind(dateOrNull(row.locked_at))},
            ${absentKeys.length > 0 ? absentKeys : null}::text[]
          )
        `);
        }
      },
      insertFeeStructures: async (rows: Row[]) => {
        const exec = toPgExecutor(pool);
        const table = pgTable('fee_rates', schema);
        for (const row of rows) {
          const hasSystem = typeof row.system === 'number';
          const hasMaxCap = typeof row.max_cap === 'number';
          await exec.execute(pgSql`
          INSERT INTO ${table} (
            id, system, system_stored, system_kind,
            max_cap, max_cap_stored, max_cap_kind
          )
          VALUES (
            ${toObjectIdHex(row._id)},
            ${hasSystem ? String(row.system) : null},
            ${hasSystem ? true : null}::boolean,
            ${hasSystem ? 'number' : null},
            ${hasMaxCap ? String(row.max_cap) : null},
            ${hasMaxCap ? true : null}::boolean,
            ${hasMaxCap ? 'number' : null}
          )
        `);
        }
      },
      storedQuarantine: async () => {
        const rows = await toPgExecutor(pool).query<{
          id: string;
          ambiguity_key: string;
          source: string;
          provider_account: string;
          provider_conversion_id: string;
          reason: string;
          observed_high_water_version: number;
          payload: Record<string, unknown>;
          authoritative_payload: Record<string, unknown> | null;
          authoritative_verified_at: string | null;
          authoritative_source: string | null;
          status: string;
          resolved_at: string | null;
          resolution_transition_id: string | null;
          created_at: string | null;
        }>(pgSql`
        SELECT
          id, ambiguity_key, source, provider_account, provider_conversion_id,
          reason, observed_high_water_version, payload, authoritative_payload,
          ${utcIsoSelect('authoritative_verified_at', 'authoritative_verified_at')},
          authoritative_source, status,
          ${utcIsoSelect('resolved_at', 'resolved_at')},
          resolution_transition_id,
          ${utcIsoSelect('created_at', 'created_at')}
        FROM ${pgTable('quest_conversion_quarantine', schema)}
        ORDER BY id COLLATE "C" ASC
      `);
        return rows.map((raw) => {
          const out: Row = {
            _id: toObjectId(raw.id),
            ambiguity_key: raw.ambiguity_key,
            source: raw.source,
            provider_account: raw.provider_account,
            provider_conversion_id: raw.provider_conversion_id,
            reason: raw.reason,
            observed_high_water_version: Number(
              raw.observed_high_water_version,
            ),
            payload: raw.payload,
            status: raw.status,
          };
          if (raw.authoritative_payload !== null) {
            out.authoritative_payload = raw.authoritative_payload;
          }
          const av = parseUtcDate(raw.authoritative_verified_at);
          if (av !== undefined) out.authoritative_verified_at = av;
          if (raw.authoritative_source !== null) {
            out.authoritative_source = raw.authoritative_source;
          }
          const ra = parseUtcDate(raw.resolved_at);
          if (ra !== undefined) out.resolved_at = ra;
          if (raw.resolution_transition_id !== null) {
            out.resolution_transition_id = raw.resolution_transition_id;
          }
          const ca = parseUtcDate(raw.created_at);
          if (ca !== undefined) out.createdAt = ca;
          return out;
        });
      },
      storedCursors: async () => {
        const rows = await toPgExecutor(pool).query<{
          id: string;
          owner_token: string | null;
          lease_expires_at: string | null;
          account_high_water_id: string | null;
          conversion_high_water_id: string | null;
          extra: { __null_lease?: boolean } | null;
        }>(pgSql`
        SELECT
          id,
          owner_token,
          ${utcIsoSelect('lease_expires_at', 'lease_expires_at')},
          account_high_water_id,
          conversion_high_water_id,
          extra
        FROM ${pgTable('quest_reconciliation_cursors', schema)}
        ORDER BY id COLLATE "C" ASC
      `);
        return rows.map((raw) => {
          const out: Row = { _id: raw.id };
          if (raw.owner_token !== null) out.owner_token = raw.owner_token;
          const lease = parseUtcDate(raw.lease_expires_at);
          if (lease !== undefined) {
            out.lease_expires_at = lease;
          } else if (raw.extra?.__null_lease === true) {
            out.lease_expires_at = null;
          }
          if (raw.account_high_water_id !== null) {
            out.account_high_water_id = toObjectId(raw.account_high_water_id);
          }
          if (raw.conversion_high_water_id !== null) {
            out.conversion_high_water_id = toObjectId(
              raw.conversion_high_water_id,
            );
          }
          return out;
        });
      },
      storedOrders: async () => {
        const rows = await toPgExecutor(pool).query<{
          id: string;
          conversion_id: string;
          source: string | null;
          conversion_status: string;
          payout: string;
          offer_id: string;
          merchant_id: string;
          offer_name: string;
          sale_amount: string;
          currency: string;
          datetime_conversion: string;
          terms_fee_percent: string | null;
          terms_max_cap: string | null;
          locked_cashback: string | null;
          locked_payout: string | null;
          locked_at: string | null;
          stored_absent_keys: string[] | null;
        }>(pgSql`
        SELECT
          id,
          conversion_id::text AS conversion_id,
          source,
          conversion_status,
          payout::text AS payout,
          offer_id::text AS offer_id,
          merchant_id::text AS merchant_id,
          offer_name,
          sale_amount::text AS sale_amount,
          currency,
          ${utcIsoSelect('datetime_conversion', 'datetime_conversion')},
          terms_fee_percent::text AS terms_fee_percent,
          terms_max_cap::text AS terms_max_cap,
          locked_cashback::text AS locked_cashback,
          locked_payout::text AS locked_payout,
          ${utcIsoSelect('locked_at', 'locked_at')},
          stored_absent_keys
        FROM ${pgTable('conversions', schema)}
        ORDER BY id COLLATE "C" ASC
      `);
        return rows.map((raw) => {
          const absent = new Set(raw.stored_absent_keys ?? []);
          const out: Row = {
            _id: toObjectId(raw.id),
            conversion_id: Number(raw.conversion_id),
            conversion_status: raw.conversion_status,
            payout: Number(raw.payout),
            datetime_conversion: parseUtcDate(raw.datetime_conversion),
          };
          if (raw.source !== null && !absent.has('source')) {
            out.source = raw.source;
          }
          if (!absent.has('offer_id')) out.offer_id = Number(raw.offer_id);
          if (!absent.has('merchant_id')) {
            out.merchant_id = Number(raw.merchant_id);
          }
          if (!absent.has('offer_name')) out.offer_name = raw.offer_name;
          if (!absent.has('sale_amount')) {
            out.sale_amount = Number(raw.sale_amount);
          }
          if (!absent.has('currency')) out.currency = raw.currency;
          if (raw.terms_fee_percent !== null) {
            out.terms_fee_percent = Number(raw.terms_fee_percent);
          }
          if (raw.terms_max_cap !== null) {
            out.terms_max_cap = Number(raw.terms_max_cap);
          }
          if (raw.locked_cashback !== null) {
            out.locked_cashback = Number(raw.locked_cashback);
          }
          if (raw.locked_payout !== null) {
            out.locked_payout = Number(raw.locked_payout);
          }
          const lockedAt = parseUtcDate(raw.locked_at);
          if (lockedAt !== undefined) out.locked_at = lockedAt;
          return out;
        });
      },
    });

    describeQuestReconciliationPortContract(
      'PostgresQuestReconciliationAdapter on PostgreSQL 19',
      () => makeHarness(),
    );

    describeZones(`when session TimeZone is ${ZONE}`, () => {
      describeQuestReconciliationPortContract(
        `PostgresQuestReconciliationAdapter (${ZONE})`,
        () => makeHarness(() => makeSchemaPool(pool, schema, ZONE)),
      );
    });
  },
);
