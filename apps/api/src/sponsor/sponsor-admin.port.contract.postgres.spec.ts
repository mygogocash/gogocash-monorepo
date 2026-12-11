import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { type PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PostgresSponsorAdminAdapter } from './sponsor-admin.postgres.adapter';
import {
  describeSponsorAdminPortContract,
  type SponsorAdminContractHarness,
  type SponsorEntity,
} from './sponsor-admin.port.contract';
import {
  UTC_FORMAT,
  parseExactNumber,
  plainJsonRecord,
  toUtcDate,
} from './sponsor-postgres.shared';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[sponsor-admin postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

const ts = (col: string) =>
  `to_char(${col} AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS ${col}`;

async function createFaultViews(pool: Pool, brokenSchema: string) {
  await pool.query(
    `CREATE VIEW "${brokenSchema}".sponsor_accounts AS
     SELECT 'x'::text AS id, 'x'::text AS legal_name, 'x'::text AS legal_name_th,
            'x'::text AS tax_id, 'x'::text AS billing_email, 'x'::text AS billing_phone,
            'ecom'::text AS partner_type, 'prospect'::text AS status,
            'x'::text AS merchant_catalog_id, 'x'::text AS saas_app_id,
            now() AS dpa_accepted_at, 0::integer AS version,
            now() AS created_at, now() AS updated_at
     WHERE (1 / 0) = 0`,
  );
  await pool.query(
    `CREATE VIEW "${brokenSchema}".sponsor_campaigns AS
     SELECT 'x'::text AS id, 'x'::text AS account_id, 'x'::text AS quest_id,
            '2026-11'::text AS month, 'spark'::text AS sku,
            0::numeric AS slot_fee_satang, 'fixed_thb'::text AS cpa_type,
            0::numeric AS cpa_value_satang, 0::numeric AS cpa_percent_bps,
            0::numeric AS paid_converted_kicker_satang, 7::numeric AS attr_window_days,
            1::numeric AS multiplier_cap, 'x'::text AS activated_definition,
            'x'::text AS margin_worksheet_url, 'draft'::text AS status,
            false AS slot_exception_unpaid_live, 'involve'::text AS source,
            1::numeric AS offer_id, 1::numeric AS merchant_id, 'x'::text AS deeplink,
            0::integer AS version, now() AS created_at, now() AS updated_at
     WHERE (1 / 0) = 0`,
  );
  await pool.query(
    `CREATE VIEW "${brokenSchema}".sponsored_missions AS
     SELECT 'x'::text AS id, 'x'::text AS campaign_id, 'x'::text AS merchant_id,
            'x'::text AS saas_app_id, 'x'::text AS title_th, 'x'::text AS title_en,
            'x'::text AS description_th, 'x'::text AS cta_label_th,
            'x'::text AS creative_url, 'x'::text AS destination_url,
            1::numeric AS multiplier, true AS sponsored_badge_required,
            'quest_board'::text AS placement, 'draft'::text AS status,
            0::integer AS version, now() AS created_at, now() AS updated_at
     WHERE (1 / 0) = 0`,
  );
  await pool.query(
    `CREATE VIEW "${brokenSchema}".sponsor_links AS
     SELECT 'x'::text AS id, 'x'::text AS mission_id, 'x'::text AS code,
            'saas_redirect'::text AS destination_kind, 'x'::text AS affiliate_network,
            '{}'::jsonb AS subid_map_json, true AS is_active,
            1::bigint AS row_id, 0::integer AS version,
            now() AS created_at, now() AS updated_at
     WHERE (1 / 0) = 0`,
  );
  await pool.query(
    `CREATE VIEW "${brokenSchema}".sponsor_invoices AS
     SELECT 'x'::text AS id, 'x'::text AS campaign_id, 'slot'::text AS kind,
            0::numeric AS amount_satang, 0::numeric AS vat_satang,
            'THB'::text AS currency, 'draft'::text AS status,
            'x'::text AS promptpay_ref, 'x'::text AS prepared_by,
            'x'::text AS signed_off_by, now() AS signed_off_at,
            'x'::text AS entity_legal_name, 'x'::text AS entity_reg,
            'x'::text AS csv_brand_path, 'x'::text AS csv_internal_path,
            now() AS due_at, 0::integer AS version,
            now() AS created_at, now() AS updated_at
     WHERE (1 / 0) = 0`,
  );
  await pool.query(
    `CREATE VIEW "${brokenSchema}".attribution_events AS
     SELECT 'x'::text AS id, 'x'::text AS link_id, 'click'::text AS type,
            'x'::text AS quest_id, 'x'::text AS mission_id,
            'x'::text AS sponsor_campaign_id, 'x'::text AS click_id,
            'x'::text AS conversion_id, 0::numeric AS gmv_satang,
            NULL::text AS gmv_satang_text, 'number'::text AS gmv_satang_kind,
            'x'::text AS idempotency_key, 'x'::text AS user_id_internal,
            'x'::text AS user_ref, true AS signature_valid,
            false AS billable, 'click'::text AS billable_reason,
            now() AS occurred_at, now() AS received_at,
            '{}'::jsonb AS meta_json, false AS sandbox,
            1::bigint AS row_id, 0::integer AS version,
            now() AS created_at, now() AS updated_at
     WHERE (1 / 0) = 0`,
  );
}

const TABLES: Record<SponsorEntity, string> = {
  account: 'sponsor_accounts',
  campaign: 'sponsor_campaigns',
  mission: 'sponsored_missions',
  link: 'sponsor_links',
  invoice: 'sponsor_invoices',
  event: 'attribution_events',
};

const EXACT_DECIMALS: Record<SponsorEntity, ReadonlySet<string>> = {
  account: new Set(),
  campaign: new Set([
    'slot_fee_satang',
    'cpa_value_satang',
    'cpa_percent_bps',
    'paid_converted_kicker_satang',
    'attr_window_days',
    'multiplier_cap',
    'offer_id',
    'merchant_id',
  ]),
  mission: new Set(['multiplier']),
  link: new Set(),
  invoice: new Set(['amount_satang', 'vat_satang']),
  event: new Set(['gmv_satang']),
};

const TIMESTAMPS: Record<SponsorEntity, ReadonlySet<string>> = {
  account: new Set(['dpa_accepted_at', 'created_at', 'updated_at']),
  campaign: new Set(['created_at', 'updated_at']),
  mission: new Set(['created_at', 'updated_at']),
  link: new Set(['created_at', 'updated_at']),
  invoice: new Set(['signed_off_at', 'due_at', 'created_at', 'updated_at']),
  event: new Set(['occurred_at', 'received_at', 'created_at', 'updated_at']),
};

const IDS: Record<SponsorEntity, ReadonlySet<string>> = {
  account: new Set(['_id']),
  campaign: new Set(['_id', 'account_id']),
  mission: new Set(['_id', 'campaign_id']),
  link: new Set(['_id', 'mission_id']),
  invoice: new Set(['_id', 'campaign_id']),
  event: new Set(['_id', 'link_id', 'mission_id', 'sponsor_campaign_id']),
};

const SELECTS: Record<SponsorEntity, string> = {
  account: `id, legal_name, legal_name_th, tax_id, billing_email, billing_phone,
            partner_type, status, merchant_catalog_id, saas_app_id,
            ${ts('dpa_accepted_at')}, version, ${ts('created_at')}, ${ts('updated_at')}`,
  campaign: `id, account_id, quest_id, month, sku,
             slot_fee_satang::text AS slot_fee_satang,
             cpa_type, cpa_value_satang::text AS cpa_value_satang,
             cpa_percent_bps::text AS cpa_percent_bps,
             paid_converted_kicker_satang::text AS paid_converted_kicker_satang,
             attr_window_days::text AS attr_window_days,
             multiplier_cap::text AS multiplier_cap,
             activated_definition, margin_worksheet_url, status,
             slot_exception_unpaid_live, source,
             offer_id::text AS offer_id, merchant_id::text AS merchant_id,
             deeplink, version, ${ts('created_at')}, ${ts('updated_at')}`,
  mission: `id, campaign_id, merchant_id, saas_app_id, title_th, title_en,
            description_th, cta_label_th, creative_url, destination_url,
            multiplier::text AS multiplier, sponsored_badge_required,
            placement, status, version, ${ts('created_at')}, ${ts('updated_at')}`,
  link: `id, mission_id, code, destination_kind, affiliate_network,
         subid_map_json, is_active, version, ${ts('created_at')}, ${ts('updated_at')}`,
  invoice: `id, campaign_id, kind, amount_satang::text AS amount_satang,
            vat_satang::text AS vat_satang, currency, status, promptpay_ref,
            prepared_by, signed_off_by, ${ts('signed_off_at')},
            entity_legal_name, entity_reg, csv_brand_path, csv_internal_path,
            ${ts('due_at')}, version, ${ts('created_at')}, ${ts('updated_at')}`,
  event: `id, link_id, type, quest_id, mission_id, sponsor_campaign_id,
          click_id, conversion_id, gmv_satang::text AS gmv_satang,
          gmv_satang_text, gmv_satang_kind, idempotency_key,
          user_id_internal, user_ref, signature_valid, billable, billable_reason,
          ${ts('occurred_at')}, ${ts('received_at')}, meta_json, sandbox,
          version, ${ts('created_at')}, ${ts('updated_at')}`,
};

function toWireColumn(key: string): string {
  if (key === '_id') return 'id';
  if (key === 'createdAt') return 'created_at';
  if (key === 'updatedAt') return 'updated_at';
  if (key === '__v') return 'version';
  return key;
}

function decodeStoredRow(
  entity: SponsorEntity,
  row: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { _id: row.id };
  for (const [col, val] of Object.entries(row)) {
    if (
      col === 'id' ||
      col === 'gmv_satang_text' ||
      col === 'gmv_satang_kind'
    ) {
      continue;
    }
    if (col === 'gmv_satang') {
      if (row.gmv_satang_kind === 'number' && val !== null) {
        out.gmv_satang = Number(val);
      } else if (
        row.gmv_satang_kind === 'text' &&
        row.gmv_satang_text !== null
      ) {
        out.gmv_satang = row.gmv_satang_text;
      }
      continue;
    }
    if (val === null) continue;
    if (col === 'created_at') {
      out.createdAt = toUtcDate(val as string);
    } else if (col === 'updated_at') {
      out.updatedAt = toUtcDate(val as string);
    } else if (col === 'version') {
      out.__v = Number(val);
    } else if (TIMESTAMPS[entity].has(col)) {
      out[col] = toUtcDate(val as string);
    } else if (EXACT_DECIMALS[entity].has(col)) {
      out[col] = parseExactNumber(val as string);
    } else if (col === 'subid_map_json' || col === 'meta_json') {
      const rec = plainJsonRecord(val);
      if (rec !== null) out[col] = rec;
    } else {
      out[col] = val;
    }
  }
  return out;
}

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): SponsorAdminContractHarness {
  return {
    port: () => new PostgresSponsorAdminAdapter(pool, schema),
    brokenPort: () => new PostgresSponsorAdminAdapter(pool, brokenSchema),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".sponsor_accounts, "${schema}".sponsor_campaigns, "${schema}".sponsored_missions, "${schema}".sponsor_links, "${schema}".sponsor_invoices, "${schema}".attribution_events RESTART IDENTITY`,
      );
    },
    seed: async (entity, row) => {
      const cols: string[] = [];
      const placeholders: string[] = [];
      const params: unknown[] = [];

      const pushParam = (col: string, val: unknown, cast = '') => {
        cols.push(col);
        params.push(val);
        placeholders.push(`$${params.length}${cast}`);
      };

      for (const [key, value] of Object.entries(row)) {
        if (value === undefined) continue;
        const col = toWireColumn(key);
        if (entity === 'event' && col === 'gmv_satang') {
          if (typeof value === 'number') {
            pushParam('gmv_satang', String(value), '::numeric');
            pushParam('gmv_satang_kind', 'number');
          } else if (typeof value === 'string') {
            pushParam('gmv_satang_text', value);
            pushParam('gmv_satang_kind', 'text');
          }
          continue;
        }
        if (IDS[entity].has(key) && typeof value === 'string') {
          pushParam(col, value.toLowerCase());
        } else if (value instanceof Date) {
          pushParam(col, value.toISOString(), '::timestamptz');
        } else if (EXACT_DECIMALS[entity].has(col)) {
          pushParam(col, String(value), '::numeric');
        } else if (col === 'subid_map_json' || col === 'meta_json') {
          pushParam(col, JSON.stringify(value), '::jsonb');
        } else {
          pushParam(col, value);
        }
      }
      await pool.query(
        `INSERT INTO "${schema}".${TABLES[entity]} (${cols.join(', ')})
         VALUES (${placeholders.join(', ')})`,
        params,
      );
    },
    stored: async (entity, hex) => {
      const res = await pool.query<Record<string, unknown>>(
        `SELECT ${SELECTS[entity]}
         FROM "${schema}".${TABLES[entity]}
         WHERE id = $1`,
        [hex.toLowerCase()],
      );
      return res.rows[0] ? decodeStoredRow(entity, res.rows[0]) : null;
    },
    storedAll: async (entity) => {
      const res = await pool.query<Record<string, unknown>>(
        `SELECT ${SELECTS[entity]}
         FROM "${schema}".${TABLES[entity]}
         ORDER BY id ASC`,
      );
      return res.rows.map((row) => decodeStoredRow(entity, row));
    },
  };
}

describePostgres('PostgresSponsorAdminAdapter on PostgreSQL (#6397)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);
    await createFaultViews(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeSponsorAdminPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as PgConnection;
    expect(() => new PostgresSponsorAdminAdapter(client, 'a"; DROP')).toThrow(
      /schema name/,
    );
  });

  describeZones(`with the database TimeZone ${ZONE}`, () => {
    let zonePool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = (current.rows[0] as { name: string }).name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonePool = server.newPool();
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeSponsorAdminPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});
