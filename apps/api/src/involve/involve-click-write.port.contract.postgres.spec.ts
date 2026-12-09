import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { pgTable } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  mapDeeplinkSqlRowToCachedDestination,
  parseIsoDateOrNull,
  UTC_TIMESTAMP_FORMAT,
  utcArrayCol,
  utcCol,
  type DeeplinkSqlRow,
} from './involve-deeplink.postgres';
import {
  describeInvolveClickWritePortContract,
  type InvolveClickWriteContractHarness,
  type SeedRow,
  type StoredRow,
} from './involve-click-write.port.contract';
import { PostgresInvolveClickWriteAdapter } from './involve-click-write.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[involve-click-write postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".users AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS email
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;

    CREATE VIEW "${brokenSchema}".deeplinks AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::bigint AS offer_id,
           (1 / 0)::text AS offer_id_text,
           (1 / 0)::text AS offer_id_kind,
           (1 / 0)::bigint AS merchant_id,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS user_id_kind,
           (1 / 0)::text AS deeplink,
           ARRAY[]::timestamptz[] AS click_date,
           (1 / 0)::text AS click_date_kind,
           (1 / 0)::text AS click_date_scalar,
           (1 / 0)::text AS source,
           (1 / 0)::text AS source_kind,
           0::double precision AS source_number,
           (1 / 0)::text AS destination_url,
           (1 / 0)::text AS destination_url_kind,
           (1 / 0)::text AS destination_hash,
           (1 / 0)::text AS destination_hash_kind,
           0::double precision AS destination_hash_number,
           now() AS created_at,
           now() AS updated_at,
           'null'::jsonb AS share,
           'null'::jsonb AS extra,
           0::integer AS version
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;

    CREATE VIEW "${brokenSchema}".offers AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::bigint AS offer_id,
           (1 / 0)::text AS offer_name,
           (1 / 0)::text AS offer_name_display,
           (1 / 0)::text AS tracking_link,
           (1 / 0)::bigint AS provider_offer_id,
           (1 / 0)::text AS provider_offer_id_kind,
           (1 / 0)::bigint AS provider_merchant_id,
           (1 / 0)::text AS provider_merchant_id_kind,
           (1 / 0)::text AS partner_last_sync_state,
           (1 / 0)::text AS partner_last_sync_error,
           now() AS partner_last_synced_at,
           0::integer AS consecutive_mint_failures,
           now() AS mint_circuit_last_failure_at,
           now() AS mint_circuit_updated_at,
           false AS tracking_liveness_skip_auto_hide,
           false AS disabled,
           (1 / 0)::text AS status,
           (1 / 0)::text AS partner_availability,
           false AS cashback_allowed,
           (1 / 0)::text AS partner_hidden_reason,
           now() AS partner_hidden_at,
           (1 / 0)::text AS partner_hidden_by_type,
           (1 / 0)::text AS partner_hidden_by_id,
           (1 / 0)::text AS partner_hidden_by_label,
           false AS partner_hidden_was_live,
           ARRAY[]::text[] AS stored_null_keys,
           now() AS updated_at
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;

    CREATE VIEW "${brokenSchema}".gogosense_activation_events AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS user_id_kind,
           (1 / 0)::text AS merchant_id,
           0::double precision AS offer_id,
           0::double precision AS network_merchant_id,
           0::double precision AS provider_offer_id,
           0::double precision AS provider_merchant_id,
           (1 / 0)::bigint AS catalog_offer_id,
           (1 / 0)::text AS catalog_offer_source,
           0::numeric AS catalog_max_cap,
           (1 / 0)::text AS catalog_currency,
           (1 / 0)::bigint AS catalog_policy_version,
           0::integer AS tracking_days,
           0::integer AS confirm_days,
           0::integer AS retention_days,
           (1 / 0)::text AS source,
           (1 / 0)::text AS deeplink,
           now() AS expires_at,
           (1 / 0)::text AS expires_at_kind,
           ARRAY[]::text[] AS null_fields,
           now() AS created_at,
           now() AS updated_at
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;
  `);
}

function buildClickWriteHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): InvolveClickWriteContractHarness {
  const adapter = new PostgresInvolveClickWriteAdapter(pool, schema);
  const brokenAdapter = new PostgresInvolveClickWriteAdapter(
    pool,
    brokenSchema,
  );
  const usersTable = `"${schema}".users`;
  const offersTable = `"${schema}".offers`;
  const deeplinksTable = `"${schema}".deeplinks`;
  const receiptsTable = `"${schema}".gogosense_activation_events`;

  return {
    supportsDuplicateUserEmail: false,
    port: () => adapter,
    brokenPort: () => brokenAdapter,
    reset: async () => {
      await pool.query(
        `TRUNCATE ${usersTable}, ${offersTable}, ${deeplinksTable}, ${receiptsTable} CASCADE`,
      );
    },
    seedUsers: async (rows: readonly SeedRow[]) => {
      for (const row of rows) {
        await pool.query(
          `INSERT INTO ${usersTable} (id, id_firebase, username, email) VALUES ($1, $2, $3, $4)`,
          [
            row.id,
            row.id_firebase,
            row.username ?? null,
            row.email === undefined ? null : row.email,
          ],
        );
      }
    },
    seedOffers: async (rows: readonly SeedRow[]) => {
      for (const row of rows) {
        const nullKeys: string[] = [];
        for (const [key, val] of Object.entries(row)) {
          if (val === null) nullKeys.push(key);
        }
        await pool.query(
          `INSERT INTO ${offersTable} (
            id, source, source_kind, offer_id, offer_name, offer_name_display,
            tracking_link, provider_offer_id, provider_offer_id_kind,
            provider_merchant_id, provider_merchant_id_kind,
            disabled, status, partner_availability, cashback_allowed,
            partner_last_synced_at, partner_last_sync_state, partner_last_sync_error,
            partner_hidden_reason, partner_hidden_at, partner_hidden_by_type,
            partner_hidden_by_id, partner_hidden_by_label, partner_hidden_was_live,
            consecutive_mint_failures, mint_circuit_last_failure_at, mint_circuit_updated_at,
            tracking_liveness_skip_auto_hide, stored_null_keys, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6,
            $7, $8, $9,
            $10, $11,
            $12, $13, $14, $15,
            $16::timestamptz, $17, $18,
            $19, $20::timestamptz, $21,
            $22, $23, $24,
            $25, $26::timestamptz, $27::timestamptz,
            $28, $29::text[], $30::timestamptz
          )`,
          [
            row.id,
            row.source ?? null,
            'source' in row ? (row.source === null ? 'null' : 'string') : null,
            row.offer_id ?? null,
            row.offer_name ?? null,
            row.offer_name_display ?? null,
            row.tracking_link ?? null,
            row.provider_offer_id ?? null,
            'provider_offer_id' in row && row.provider_offer_id !== null
              ? 'number'
              : null,
            row.provider_merchant_id ?? null,
            'provider_merchant_id' in row && row.provider_merchant_id !== null
              ? 'number'
              : null,
            row.disabled ?? null,
            row.status ?? null,
            row.partner_availability ?? null,
            row.cashback_allowed ?? null,
            row.partner_last_synced_at instanceof Date
              ? row.partner_last_synced_at.toISOString()
              : null,
            row.partner_last_sync_state ?? null,
            row.partner_last_sync_error ?? null,
            row.partner_hidden_reason ?? null,
            row.partner_hidden_at instanceof Date
              ? row.partner_hidden_at.toISOString()
              : null,
            row.partner_hidden_by_type ?? null,
            row.partner_hidden_by_id ?? null,
            row.partner_hidden_by_label ?? null,
            row.partner_hidden_was_live ?? null,
            row.consecutive_mint_failures ?? null,
            row.mint_circuit_last_failure_at instanceof Date
              ? row.mint_circuit_last_failure_at.toISOString()
              : null,
            row.mint_circuit_updated_at instanceof Date
              ? row.mint_circuit_updated_at.toISOString()
              : null,
            row.tracking_liveness_skip_auto_hide ?? null,
            nullKeys.length > 0 ? nullKeys : null,
            row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
          ],
        );
      }
    },
    seedDeeplinks: async (rows: readonly SeedRow[]) => {
      const KNOWN = new Set([
        'id',
        'offer_id',
        'merchant_id',
        'user_id',
        'deeplink',
        'click_date',
        'source',
        'destination_url',
        'destination_hash',
        'createdAt',
        'updatedAt',
        '__v',
      ]);
      for (const row of rows) {
        const extra = Object.fromEntries(
          Object.entries(row).filter(([k]) => !KNOWN.has(k)),
        );
        const clickArr = Array.isArray(row.click_date)
          ? row.click_date.map((d) =>
              d instanceof Date ? d.toISOString() : String(d),
            )
          : null;
        await pool.query(
          `INSERT INTO ${deeplinksTable} (
            id, offer_id, offer_id_kind, merchant_id, user_id, user_id_kind,
            deeplink, click_date, click_date_kind, source, source_kind,
            destination_url, destination_url_kind, destination_hash, destination_hash_kind,
            created_at, updated_at, extra, version
          ) VALUES (
            $1, $2, $3, $4, $5, $6,
            $7, $8::timestamptz[], $9, $10, $11,
            $12, $13, $14, $15,
            $16::timestamptz, $17::timestamptz, $18::jsonb, $19
          )`,
          [
            row.id,
            row.offer_id ?? null,
            'offer_id' in row
              ? row.offer_id === null
                ? 'null'
                : 'number'
              : null,
            row.merchant_id ?? null,
            row.user_id ?? null,
            'user_id' in row
              ? row.user_id === null
                ? 'null'
                : 'objectid'
              : null,
            row.deeplink ?? null,
            clickArr,
            'click_date' in row
              ? row.click_date === null
                ? 'null'
                : 'array'
              : null,
            row.source ?? null,
            'source' in row ? (row.source === null ? 'null' : 'string') : null,
            row.destination_url ?? null,
            'destination_url' in row
              ? row.destination_url === null
                ? 'null'
                : 'string'
              : null,
            row.destination_hash ?? null,
            'destination_hash' in row
              ? row.destination_hash === null
                ? 'null'
                : 'string'
              : null,
            row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
            row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
            Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
            typeof row.__v === 'number' ? row.__v : null,
          ],
        );
      }
    },
    storedOffers: async (): Promise<StoredRow[]> => {
      const { rows } = await pool.query<Record<string, unknown>>(
        `SELECT id, source, offer_id, offer_name, offer_name_display,
                tracking_link, provider_offer_id, provider_merchant_id,
                disabled, status, partner_availability, cashback_allowed,
                ${utcCol('partner_last_synced_at')},
                partner_last_sync_state, partner_last_sync_error,
                partner_hidden_reason,
                ${utcCol('partner_hidden_at')},
                partner_hidden_by_type, partner_hidden_by_id,
                partner_hidden_by_label, partner_hidden_was_live,
                consecutive_mint_failures,
                ${utcCol('mint_circuit_last_failure_at')},
                ${utcCol('mint_circuit_updated_at')},
                tracking_liveness_skip_auto_hide, stored_null_keys,
                ${utcCol('updated_at')}
         FROM ${offersTable}
         ORDER BY id ASC`,
      );
      return rows.map((r) => {
        const nullKeys = new Set((r.stored_null_keys as string[] | null) ?? []);
        const out: StoredRow = { _id: String(r.id) };
        const copyScalar = (dbKey: string, outKey = dbKey) => {
          if (r[dbKey] !== null && r[dbKey] !== undefined) {
            out[outKey] = r[dbKey];
          } else if (nullKeys.has(outKey)) {
            out[outKey] = null;
          }
        };
        const copyNum = (dbKey: string) => {
          if (r[dbKey] !== null && r[dbKey] !== undefined) {
            out[dbKey] = Number(r[dbKey]);
          } else if (nullKeys.has(dbKey)) {
            out[dbKey] = null;
          }
        };
        const copyDate = (dbKey: string, outKey = dbKey) => {
          if (r[dbKey] !== null && r[dbKey] !== undefined) {
            out[outKey] = parseIsoDateOrNull(r[dbKey]);
          } else if (nullKeys.has(outKey)) {
            out[outKey] = null;
          }
        };
        copyScalar('source');
        copyNum('offer_id');
        copyScalar('offer_name');
        copyScalar('offer_name_display');
        copyScalar('tracking_link');
        copyNum('provider_offer_id');
        copyNum('provider_merchant_id');
        copyScalar('disabled');
        copyScalar('status');
        copyScalar('partner_availability');
        copyScalar('cashback_allowed');
        copyDate('partner_last_synced_at');
        copyScalar('partner_last_sync_state');
        copyScalar('partner_last_sync_error');
        copyScalar('partner_hidden_reason');
        copyDate('partner_hidden_at');
        copyScalar('partner_hidden_by_type');
        copyScalar('partner_hidden_by_id');
        copyScalar('partner_hidden_by_label');
        copyScalar('partner_hidden_was_live');
        copyNum('consecutive_mint_failures');
        copyDate('mint_circuit_last_failure_at');
        copyDate('mint_circuit_updated_at');
        copyScalar('tracking_liveness_skip_auto_hide');
        copyDate('updated_at', 'updatedAt');
        return out;
      });
    },
    storedDeeplinks: async (): Promise<StoredRow[]> => {
      const { rows } = await pool.query<DeeplinkSqlRow>(
        `SELECT id, offer_id, offer_id_text, offer_id_kind, merchant_id,
                user_id, user_id_kind, deeplink,
                ${utcArrayCol('click_date')}, click_date_kind, click_date_scalar,
                source, source_kind, source_number,
                destination_url, destination_url_kind,
                destination_hash, destination_hash_kind, destination_hash_number,
                ${utcCol('created_at')}, ${utcCol('updated_at')},
                share, extra, NULL::integer AS version
         FROM ${deeplinksTable}
         ORDER BY id ASC`,
      );
      return rows.map((r) => {
        const mapped = mapDeeplinkSqlRowToCachedDestination(r);
        if (mapped.__v === undefined) delete mapped.__v;
        return mapped as StoredRow;
      });
    },
    storedReceipts: async (): Promise<StoredRow[]> => {
      const { rows } = await pool.query<Record<string, unknown>>(
        `SELECT id, user_id, merchant_id, offer_id, network_merchant_id,
                provider_offer_id, provider_merchant_id, catalog_offer_id,
                catalog_offer_source, catalog_max_cap, catalog_currency,
                catalog_policy_version, tracking_days, confirm_days,
                retention_days, source, deeplink,
                to_char(expires_at AT TIME ZONE 'UTC', ${UTC_TIMESTAMP_FORMAT}) AS expires_at,
                to_char(created_at AT TIME ZONE 'UTC', ${UTC_TIMESTAMP_FORMAT}) AS created_at,
                to_char(updated_at AT TIME ZONE 'UTC', ${UTC_TIMESTAMP_FORMAT}) AS updated_at
         FROM ${receiptsTable}
         ORDER BY id ASC`,
      );
      return rows.map((r) => ({
        _id: String(r.id),
        user_id: r.user_id,
        merchant_id: r.merchant_id,
        offer_id: Number(r.offer_id),
        network_merchant_id: Number(r.network_merchant_id),
        provider_offer_id: Number(r.provider_offer_id),
        provider_merchant_id: Number(r.provider_merchant_id),
        catalog_offer_id: Number(r.catalog_offer_id),
        catalog_offer_source: r.catalog_offer_source,
        catalog_max_cap: Number(r.catalog_max_cap),
        catalog_currency: r.catalog_currency,
        catalog_policy_version: Number(r.catalog_policy_version),
        tracking_days: Number(r.tracking_days),
        confirm_days: Number(r.confirm_days),
        retention_days: Number(r.retention_days),
        source: r.source,
        deeplink: r.deeplink,
        expires_at: parseIsoDateOrNull(r.expires_at),
        createdAt: parseIsoDateOrNull(r.created_at),
        updatedAt: parseIsoDateOrNull(r.updated_at),
      }));
    },
  };
}

void pgTable;

describePostgres(
  'PostgresInvolveClickWriteAdapter contract against PostgreSQL (#6465 Part 6)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool(4);
      schema = await server.createSchema('involvecw');
      brokenSchema = await server.createSchema('involvecwbroken');
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    describeInvolveClickWritePortContract('PostgreSQL', () =>
      buildClickWriteHarness(pool, schema, brokenSchema),
    );

    describeZones(`with the database TimeZone ${ZONE}`, () => {
      let zonePool: Pool;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const current = await pool.query<{ name: string }>(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = current.rows[0].name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonePool = server.newPool(4);
        const tzRow = await zonePool.query<{ tz: string }>(
          "SELECT current_setting('TIMEZONE') AS tz",
        );
        expect(tzRow.rows[0].tz).toBe(ZONE);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeInvolveClickWritePortContract('PostgreSQL America/New_York', () =>
        buildClickWriteHarness(zonePool, schema, brokenSchema),
      );
    });

    describe('offers compat-marker cleanup regression (#592)', () => {
      it('clears stale compat markers and preserves unrelated extra keys on saveTrackingRelink and brand mint circuit updates', async () => {
        const offersTable = `"${schema}".offers`;
        const relinkOfferId = 'bbbb00000000000000000001';
        const circuitOfferId = 'bbbb00000000000000000002';
        const listedOfferId = 'bbbb00000000000000000003';
        await pool.query(`TRUNCATE ${offersTable} CASCADE`);
        await pool.query(
          `INSERT INTO ${offersTable} (
            id, source, source_kind, offer_id, offer_id_kind,
            provider_offer_id, provider_offer_id_kind, provider_offer_id_raw,
            provider_merchant_id, provider_merchant_id_kind, provider_merchant_id_raw,
            tracking_link, consecutive_mint_failures,
            stored_null_keys, extra
          ) VALUES
            (
              $1, 'involve', 'string', 2001, 'number',
              111, 'raw', '"111"'::jsonb,
              222, 'string', '"222"'::jsonb,
              NULL, 0,
              ARRAY['tracking_link', 'provider_offer_id', 'partner_last_sync_error', 'updatedAt', 'updated_at']::text[],
              '{"_pg_raw_overrides":{"tracking_link":"old","provider_offer_id":"111","keep_me":1},"_pg_null_fields":["tracking_link","partner_last_sync_error","keep_null"],"_pg_source_is_null":false,"custom_note":"keep","nullable_note":null}'::jsonb
            ),
            (
              $2, 'involve', 'string', 2002, 'number',
              NULL, NULL, NULL,
              NULL, NULL, NULL,
              'https://invl.me/test', 0,
              ARRAY['consecutive_mint_failures', 'mint_circuit_last_failure_at', 'partner_availability', 'updatedAt', 'updated_at']::text[],
              '{"_pg_raw_overrides":{"partner_availability":"stale","keep_override":"ok"},"_pg_null_fields":["consecutive_mint_failures","keep_null"],"custom_obj":{"nested_null":null}}'::jsonb
            ),
            (
              $3, 'involve', 'string', 2003, 'number',
              NULL, NULL, NULL,
              NULL, NULL, NULL,
              'https://invl.me/test2', 1,
              ARRAY['partner_availability', 'partner_hidden_reason', 'updatedAt', 'updated_at']::text[],
              '{"_pg_raw_overrides":{"partner_hidden_was_live":true},"_pg_null_fields":["partner_availability"]}'::jsonb
            )`,
          [relinkOfferId, circuitOfferId, listedOfferId],
        );

        const adapter = new PostgresInvolveClickWriteAdapter(pool, schema);
        const now = new Date('2026-12-07T00:00:00.000Z');
        await adapter.saveTrackingRelink(relinkOfferId, {
          tracking_link: 'https://invl.me/relinked',
          provider_offer_id: 333,
          provider_merchant_id: 444,
          partner_last_sync_state: 'succeeded',
          partner_last_sync_error: null,
          partner_last_synced_at: now,
        });

        const { rows: relinkRows } = await pool.query<Record<string, unknown>>(
          `SELECT provider_offer_id, provider_offer_id_kind, provider_offer_id_raw,
                  provider_merchant_id, provider_merchant_id_kind, provider_merchant_id_raw,
                  stored_null_keys, extra
           FROM ${offersTable} WHERE id = $1`,
          [relinkOfferId],
        );
        expect(Number(relinkRows[0].provider_offer_id)).toBe(333);
        expect(relinkRows[0].provider_offer_id_kind).toBe('number');
        expect(relinkRows[0].provider_offer_id_raw).toBeNull();
        expect(Number(relinkRows[0].provider_merchant_id)).toBe(444);
        expect(relinkRows[0].provider_merchant_id_kind).toBe('number');
        expect(relinkRows[0].provider_merchant_id_raw).toBeNull();
        expect(relinkRows[0].stored_null_keys).toEqual([
          'partner_last_sync_error',
        ]);
        expect(relinkRows[0].extra).toEqual({
          _pg_raw_overrides: { keep_me: 1 },
          _pg_null_fields: ['keep_null'],
          _pg_source_is_null: false,
          custom_note: 'keep',
          nullable_note: null,
        });

        const countRes = await adapter.countBrandMintFailure(
          circuitOfferId,
          now,
        );
        expect(countRes?.consecutive_mint_failures).toBe(1);

        const hidLive = await adapter.hideLiveBrandAfterMintFailures(
          circuitOfferId,
          {
            now,
            actor: { type: 'system', id: 'liveness', label: 'Liveness' },
          },
        );
        expect(hidLive).toBe(true);

        await adapter.closeBrandMintCircuit(circuitOfferId, now);

        const { rows: circuitRows } = await pool.query<Record<string, unknown>>(
          `SELECT stored_null_keys, extra
           FROM ${offersTable} WHERE id = $1`,
          [circuitOfferId],
        );
        expect(circuitRows[0].stored_null_keys).toEqual([
          'partner_last_sync_error',
          'mint_circuit_last_failure_at',
        ]);
        expect(circuitRows[0].extra).toEqual({
          _pg_raw_overrides: { keep_override: 'ok' },
          _pg_null_fields: ['keep_null'],
          custom_obj: { nested_null: null },
        });

        const hidListed = await adapter.hideListedBrandAfterMintFailures(
          listedOfferId,
          {
            now,
            actor: { type: 'system', id: 'liveness', label: 'Liveness' },
          },
        );
        expect(hidListed).toBe(true);
        await adapter.markBrandUnavailableAfterMintFailures(listedOfferId, now);

        const { rows: listedRows } = await pool.query<Record<string, unknown>>(
          `SELECT partner_availability, stored_null_keys, extra
           FROM ${offersTable} WHERE id = $1`,
          [listedOfferId],
        );
        expect(listedRows[0].partner_availability).toBe('unavailable');
        expect(listedRows[0].stored_null_keys).toEqual([
          'partner_last_sync_error',
        ]);
        expect(listedRows[0].extra).toBeNull();
        await pool.query(`TRUNCATE ${offersTable} CASCADE`);
      });
    });
  },
);
