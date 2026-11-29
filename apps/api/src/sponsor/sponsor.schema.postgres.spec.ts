import type { Pool, PoolClient } from 'pg';

import {
  applyAllMigrations,
  type Row,
} from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { AttributionEventSchema } from './schemas/attribution-event.schema';
import { SponsorAccountSchema } from './schemas/sponsor-account.schema';
import {
  SPONSOR_CAMPAIGN_AFFILIATE_SOURCES,
  SponsorCampaignSchema,
} from './schemas/sponsor-campaign.schema';
import { SponsorInvoiceSchema } from './schemas/sponsor-invoice.schema';
import { SponsorLinkSchema } from './schemas/sponsor-link.schema';
import { SponsoredMissionSchema } from './schemas/sponsored-mission.schema';
import {
  ATTRIBUTION_EVENT_TYPES,
  SPONSORED_MISSION_STATUSES,
  SPONSOR_ACCOUNT_STATUSES,
  SPONSOR_CAMPAIGN_STATUSES,
  SPONSOR_CPA_TYPES,
  SPONSOR_INVOICE_KINDS,
  SPONSOR_INVOICE_STATUSES,
  SPONSOR_LINK_DESTINATION_KINDS,
  SPONSOR_PARTNER_TYPES,
  SPONSOR_SKUS,
} from './sponsor.contract';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;

const fixtures = {
  sponsor_accounts: {
    legal_name: 'Fixture Ltd',
    legal_name_th: 'fixture legal name th',
    tax_id: 'fixture tax id',
    billing_email: '  Mixed-Case  ',
    billing_phone: 'fixture billing phone',
    partner_type: 'saas',
    status: 'active',
    merchant_catalog_id: 'fixture catalog id',
    saas_app_id: 'fixture account app',
    dpa_accepted_at: new Date('2026-11-03T05:06:07.891Z'),
  },
  sponsor_campaigns: {
    account_id: '110000000000000000000001',
    quest_id: 'campaign quest',
    month: '2026-11',
    sku: 'launch',
    slot_fee_satang: '9223372036854776000',
    cpa_type: 'fixed_thb',
    cpa_value_satang: '3000000001',
    cpa_percent_bps: '21.25',
    paid_converted_kicker_satang: '39.75',
    attr_window_days: '9.5',
    multiplier_cap: '4.125',
    activated_definition: 'fixture activation',
    margin_worksheet_url: 'https://example.invalid/worksheet',
    status: 'pending_payment',
    slot_exception_unpaid_live: false,
    source: 'impact',
    offer_id: '103.25',
    merchant_id: '207.75',
    deeplink: 'https://example.invalid/deep',
  },
  sponsor_invoices: {
    campaign_id: '220000000000000000000002',
    kind: 'cpa',
    amount_satang: '9223372036854778000',
    vat_satang: '61.75',
    currency: 'THB',
    status: 'pending_signoff',
    promptpay_ref: 'fixture invoice reference',
    prepared_by: 'fixture preparer',
    signed_off_by: 'fixture signoff',
    signed_off_at: new Date('2026-11-07T08:09:10.123Z'),
    entity_legal_name: 'Fixture Invoice Ltd',
    entity_reg: 'fixture entity registration',
    csv_brand_path: 'fixture/brand.csv',
    csv_internal_path: 'fixture/internal.csv',
    due_at: new Date('2026-11-30T16:59:59.999Z'),
  },
  sponsor_links: {
    mission_id: '330000000000000000000003',
    code: 'FixtureCode',
    destination_kind: 'affiliate_wrap',
    affiliate_network: 'involve',
    subid_map_json: {
      network: 'involve',
      click_id_param: 'sub4',
      protected_params: ['sub1', 'sub2'],
      notes: { explanation: 'fixture map' },
    },
    is_active: true,
    row_id: '1',
  },
  sponsored_missions: {
    campaign_id: '440000000000000000000004',
    merchant_id: 'fixture catalog merchant',
    saas_app_id: 'fixture mission app',
    title_th: 'fixture title th',
    title_en: 'fixture title en',
    description_th: 'fixture description th',
    cta_label_th: 'fixture call to action',
    creative_url: 'https://example.invalid/creative',
    destination_url: 'https://example.invalid/destination',
    multiplier: '2.875',
    sponsored_badge_required: true,
    placement: 'sidebar',
    status: 'approved',
  },
  attribution_events: {
    link_id: '550000000000000000000005',
    type: 'confirm',
    quest_id: 'event quest',
    mission_id: '660000000000000000000006',
    sponsor_campaign_id: '770000000000000000000007',
    click_id: 'FixtureClick',
    conversion_id: 'FixtureConversion',
    gmv_satang: '-9223372036854776000',
    gmv_satang_text: null,
    gmv_satang_kind: 'number',
    idempotency_key: 'FixtureIdempotency',
    user_id_internal: 'fixture-owner',
    user_ref: 'fixture-anonymous-ref',
    signature_valid: true,
    billable: true,
    billable_reason: 'confirmed',
    occurred_at: new Date('2026-11-29T16:59:59.123Z'),
    received_at: new Date('2026-11-29T17:00:00.456Z'),
    meta_json: {
      body_sha256: 'fixture-digest',
      key_action: 'subscribe',
      plan: 'fixture-plan',
      source: 'fixture-web',
    },
    sandbox: false,
    row_id: '1',
  },
} satisfies Record<string, Row>;

type Table = keyof typeof fixtures;
const tables = Object.keys(fixtures) as Table[];

const schemas = {
  sponsor_accounts: SponsorAccountSchema,
  sponsor_campaigns: SponsorCampaignSchema,
  sponsor_invoices: SponsorInvoiceSchema,
  sponsor_links: SponsorLinkSchema,
  sponsored_missions: SponsoredMissionSchema,
  attribution_events: AttributionEventSchema,
};

const wholeNumbers = new Set([
  'slot_fee_satang',
  'amount_satang',
  'gmv_satang',
]);
const decimals = new Set([
  'cpa_value_satang',
  'cpa_percent_bps',
  'paid_converted_kicker_satang',
  'attr_window_days',
  'multiplier_cap',
  'offer_id',
  'sponsor_campaigns.merchant_id',
  'vat_satang',
  'multiplier',
]);
const storageOnly = new Set(['row_id', 'gmv_satang_text', 'gmv_satang_kind']);
const isoFormat = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
const firstId = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const secondId = '000000000000000000000002';
const thirdId = 'aaaaaaaaaaaaaaaaaaaaaaa3';
const fourthId = 'aaaaaaaaaaaaaaaaaaaaaaa4';

function fixture(table: Table, id = firstId): Row {
  return {
    id,
    ...fixtures[table],
    version: 17,
    created_at: new Date('2026-11-27T20:21:22.123Z'),
    updated_at: new Date('2026-11-28T22:23:24.567Z'),
  };
}

function columnType(table: Table, column: string, value: unknown): string {
  if (
    wholeNumbers.has(column) ||
    decimals.has(column) ||
    decimals.has(`${table}.${column}`)
  ) {
    return 'exact_decimal';
  }
  if (column === 'row_id') return 'bigint';
  if (column === 'version') return 'integer';
  if (value instanceof Date) return 'timestamp with time zone';
  if (column === 'meta_json' || column === 'subid_map_json') return 'jsonb';
  return typeof value === 'boolean' ? 'boolean' : 'text';
}

function mongoPath(column: string): string {
  switch (column) {
    case 'id':
      return '_id';
    case 'created_at':
      return 'createdAt';
    case 'updated_at':
      return 'updatedAt';
    case 'version':
      return '__v';
    default:
      return column;
  }
}

describe('sponsor field mapping', () => {
  it.each(tables)('%s maps every Mongoose path', (table) => {
    const schema = schemas[table];
    const columns = Object.keys(fixture(table));
    const paths = columns
      .filter((column) => !storageOnly.has(column))
      .map(mongoPath);
    // Mongoose attaches the version key to a model at compilation time.
    expect(paths.sort()).toEqual(
      [
        ...new Set([...Object.keys(schema.paths), schema.options.versionKey]),
      ].sort(),
    );
  });
});

const enums = [
  ['sponsor_accounts', 'partner_type', SPONSOR_PARTNER_TYPES],
  ['sponsor_accounts', 'status', SPONSOR_ACCOUNT_STATUSES],
  ['sponsor_campaigns', 'sku', SPONSOR_SKUS],
  ['sponsor_campaigns', 'cpa_type', SPONSOR_CPA_TYPES],
  ['sponsor_campaigns', 'status', SPONSOR_CAMPAIGN_STATUSES],
  ['sponsor_campaigns', 'source', SPONSOR_CAMPAIGN_AFFILIATE_SOURCES],
  ['sponsor_invoices', 'kind', SPONSOR_INVOICE_KINDS],
  ['sponsor_invoices', 'status', SPONSOR_INVOICE_STATUSES],
  ['sponsor_links', 'destination_kind', SPONSOR_LINK_DESTINATION_KINDS],
  ['sponsored_missions', 'status', SPONSORED_MISSION_STATUSES],
  ['attribution_events', 'type', ATTRIBUTION_EVENT_TYPES],
] as const;

const objectIds = [
  ...tables.map((table) => [table, 'id'] as const),
  ['sponsor_campaigns', 'account_id'],
  ['sponsor_invoices', 'campaign_id'],
  ['sponsor_links', 'mission_id'],
  ['sponsored_missions', 'campaign_id'],
  ['attribution_events', 'link_id'],
  ['attribution_events', 'mission_id'],
  ['attribution_events', 'sponsor_campaign_id'],
] as const;

const indexes = [
  [
    'sponsor_links',
    'uniq_sponsor_link_code',
    true,
    true,
    '(code) NULLS NOT DISTINCT',
  ],
  [
    'attribution_events',
    'uniq_attribution_conversion_confirm',
    true,
    true,
    "(conversion_id) NULLS NOT DISTINCT WHERE ((type = 'confirm'::text) AND (conversion_id IS NOT NULL))",
  ],
  ['attribution_events', 'attribution_click_id_1', false, false, '(click_id)'],
  [
    'attribution_events',
    'attribution_user_mission_occurred',
    false,
    false,
    '(user_id_internal, mission_id, occurred_at DESC)',
  ],
  [
    'attribution_events',
    'uniq_attribution_saas_idempotency',
    true,
    true,
    "(idempotency_key) NULLS NOT DISTINCT WHERE ((type = ANY (ARRAY['trial_started'::text, 'activated'::text, 'paid_converted'::text])) AND (idempotency_key IS NOT NULL))",
  ],
  [
    'sponsor_invoices',
    'sponsor_invoice_campaign_kind',
    false,
    false,
    '(campaign_id, kind)',
  ],
  ['sponsor_links', 'uniq_sponsor_links_row_id', true, false, '(row_id)'],
  [
    'attribution_events',
    'uniq_attribution_events_row_id',
    true,
    false,
    '(row_id)',
  ],
] as const;

describeLive('sponsor PostgreSQL schema (#6412 Part 3a)', () => {
  jest.setTimeout(120_000);

  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let client: PoolClient;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('sponsorddl');
    pool = server.newPool(2);
    await applyAllMigrations(pool, schema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query(
      "SELECT set_config('search_path', quote_ident($1), true)",
      [schema],
    );
  });

  afterEach(async () => {
    if (client) {
      try {
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
    }
  });

  function relation(table: Table): string {
    return `"${schema}"."${table}"`;
  }

  function selection(table: Table): string {
    return Object.entries(fixture(table))
      .map(([column, value]) => {
        if (value instanceof Date) {
          return `to_char(${column} AT TIME ZONE 'UTC', '${isoFormat}') AS ${column}`;
        }
        return column;
      })
      .join(', ');
  }

  async function expectRows(table: Table, rows: Row[]): Promise<void> {
    const empty = Object.fromEntries(
      Object.keys(fixture(table)).map((column) => [column, null]),
    );
    const expected = rows.map((row) =>
      Object.fromEntries(
        Object.entries({ ...empty, ...row }).map(([column, value]) => [
          column,
          value instanceof Date ? value.toISOString() : value,
        ]),
      ),
    );
    const order = 'row_id' in fixtures[table] ? 'row_id' : 'id';
    const result = await client.query(
      `SELECT ${selection(table)} FROM ${relation(table)} ORDER BY ${order}`,
    );
    expect(result.rowCount).toBe(expected.length);
    expect(result.rows).toEqual(expected);
  }

  async function insert(
    table: Table,
    row: Row,
    overrideIdentity = false,
  ): Promise<'accepted' | { code?: string; constraint?: string }> {
    const fields = Object.entries(row);
    await client.query('SAVEPOINT candidate');
    try {
      await client.query(
        `INSERT INTO ${relation(table)} (${fields.map(([key]) => key).join(', ')})
         ${overrideIdentity ? 'OVERRIDING SYSTEM VALUE' : ''}
         VALUES (${fields.map(([, value], index) => `$${index + 1}${value instanceof Date ? '::timestamptz' : ''}`).join(', ')})`,
        fields.map(([, value]) =>
          value instanceof Date ? value.toISOString() : value,
        ),
      );
      return 'accepted';
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT candidate');
      const { code, constraint } = error as {
        code?: string;
        constraint?: string;
      };
      return { code, constraint };
    } finally {
      await client.query('RELEASE SAVEPOINT candidate');
    }
  }

  async function accepted(
    table: Table,
    row: Row,
    expected: Row[],
  ): Promise<void> {
    await expect(insert(table, row)).resolves.toBe('accepted');
    await expectRows(table, expected);
  }

  async function refused(
    table: Table,
    row: Row,
    code: string,
    constraint: string,
    expected: Row[],
    overrideIdentity = false,
  ): Promise<void> {
    await expect(insert(table, row, overrideIdentity)).resolves.toEqual({
      code,
      constraint,
    });
    await expectRows(table, expected);
  }

  it.each(tables)(
    '%s pins every column type, collation, nullability and default',
    async (table) => {
      const result = await client.query(
        `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
              co.collname AS collation, a.attnotnull AS not_null,
              a.attidentity::text AS identity, pg_get_expr(d.adbin, d.adrelid) AS default_expr
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         LEFT JOIN pg_collation co ON co.oid = a.attcollation
         LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attname COLLATE "C"`,
        [schema, table],
      );
      const expected = Object.entries(fixture(table)).sort(([a], [b]) =>
        a < b ? -1 : a > b ? 1 : 0,
      );
      expect(result.rows).toEqual(
        expected.map(([name, value]) => {
          const type = columnType(table, name, value);
          return {
            name,
            type,
            collation: type === 'text' ? 'C' : null,
            not_null: name === 'id' || name === 'row_id',
            identity: name === 'row_id' ? 'a' : '',
            default_expr: null,
          };
        }),
      );
    },
  );

  describe.each(['Asia/Bangkok', 'UTC'])(
    'with database TimeZone %s',
    (zone) => {
      it.each(tables)(
        '%s stores every field and leaves omitted fields absent',
        async (table) => {
          await client.query("SELECT set_config('TimeZone', $1, true)", [zone]);
          await client.query(`TRUNCATE ${relation(table)} RESTART IDENTITY`);
          const { row_id, ...complete } = fixture(table);
          const sparse = { id: secondId };
          const ordered = row_id !== undefined;
          const full = ordered ? { ...complete, row_id } : complete;
          const absent = ordered ? { ...sparse, row_id: '2' } : sparse;
          await accepted(table, complete, [full]);
          await accepted(
            table,
            sparse,
            ordered ? [full, absent] : [absent, full],
          );
          await refused(
            table,
            complete,
            '23505',
            `${table}_pkey`,
            ordered ? [full, absent] : [absent, full],
          );
        },
      );
    },
  );

  it.each(tables)(
    '%s preserves raw text for the API setters',
    async (table) => {
      const { row_id, ...full } = fixture(table);
      const columns = Object.entries(schemas[table].paths)
        .filter(
          ([name, path]) => name !== 'month' && path.options.trim === true,
        )
        .map(([name]) => name);
      const padded = Object.fromEntries(
        columns.map((name) => [name, `  ${String(full[name]).trim()}  `]),
      );
      const input = { ...full, ...padded };
      await client.query(`TRUNCATE ${relation(table)} RESTART IDENTITY`);
      await accepted(table, input, [row_id ? { ...input, row_id } : input]);
    },
  );

  it.each(enums)(
    '%s.%s keeps each enum member and refuses neighbours',
    async (table, column, options) => {
      await client.query(`TRUNCATE ${relation(table)} RESTART IDENTITY`);
      const stored: Row[] = [];
      const ordered = 'row_id' in fixtures[table];
      for (const [index, value] of options.entries()) {
        const row = {
          id: (index + 1).toString(16).padStart(24, '0'),
          [column]: value,
        };
        // The link code fence treats omitted values as equal.
        if (table === 'sponsor_links')
          Object.assign(row, { code: `code-${index}` });
        stored.push(ordered ? { ...row, row_id: String(index + 1) } : row);
        await accepted(table, row, stored);
      }
      for (const value of [
        options[0].toUpperCase(),
        `${options[0]}-other`,
        '',
      ]) {
        await refused(
          table,
          { id: thirdId, [column]: value },
          '23514',
          `${table}_${column}_enum`,
          stored,
        );
      }
    },
  );

  it.each(objectIds)(
    '%s.%s refuses non-ObjectId shapes',
    async (table, column) => {
      await client.query(`TRUNCATE ${relation(table)} RESTART IDENTITY`);
      const good = 'abcdef0123456789abcdef01';
      const row = { id: firstId, [column]: good };
      const stored =
        'row_id' in fixtures[table] ? { ...row, row_id: '1' } : row;
      await accepted(table, row, [stored]);
      for (const invalid of [
        good.slice(1),
        `f${good}`,
        good.toUpperCase(),
        ` ${good} `,
        `prefix-${good}-suffix`,
        `g${good.slice(1)}`,
        '',
      ]) {
        await refused(
          table,
          { id: secondId, [column]: invalid },
          '23514',
          `${table}_${column}_objectid`,
          [stored],
        );
      }
    },
  );

  it('keeps the month shape without narrowing it to calendar-valid input', async () => {
    const first = { id: firstId, month: '2026-11' };
    const second = { id: secondId, month: '2026-99' };
    await accepted('sponsor_campaigns', first, [first]);
    await accepted('sponsor_campaigns', second, [second, first]);
    for (const month of [
      '2026-1',
      '2026-001',
      '26-11',
      'xx26-11',
      'x2026-11',
      '2026-11 ',
      '2026/11',
    ]) {
      await refused(
        'sponsor_campaigns',
        { id: thirdId, month },
        '23514',
        'sponsor_campaigns_month_shape',
        [second, first],
      );
    }
  });

  it.each([
    ['sponsor_campaigns', 'slot_fee_satang'],
    ['sponsor_invoices', 'amount_satang'],
  ] as const)(
    '%s.%s accepts whole non-negative satang and refuses negative or fractional satang',
    async (table, column) => {
      const zero = { id: firstId, [column]: '0' };
      const large = { id: secondId, [column]: '100000000000000000000' };
      await accepted(table, zero, [zero]);
      await accepted(table, large, [large, zero]);
      for (const amount of ['-1', '0.5']) {
        await refused(
          table,
          { id: thirdId, [column]: amount },
          '23514',
          `${table}_${column}_whole_nonnegative`,
          [large, zero],
        );
      }
    },
  );

  it('keeps numeric GMV, nonnumeric text and absent GMV apart', async () => {
    const table = 'attribution_events';
    await client.query(`TRUNCATE ${relation(table)} RESTART IDENTITY`);
    const numeric = {
      id: firstId,
      gmv_satang_kind: 'number',
      gmv_satang: '-12',
    };
    const text = {
      id: secondId,
      gmv_satang_kind: 'text',
      gmv_satang_text: 'not-a-number',
    };
    const absent = { id: thirdId };
    const rows = [numeric, text, absent].map((row, index) => ({
      ...row,
      row_id: String(index + 1),
    }));
    await accepted(table, numeric, rows.slice(0, 1));
    await accepted(table, text, rows.slice(0, 2));
    await accepted(table, absent, rows);
    for (const extra of [
      { gmv_satang: '0' },
      { gmv_satang_text: 'stray' },
      { gmv_satang_kind: 'number' },
      { gmv_satang_kind: 'number', gmv_satang: '0', gmv_satang_text: 'stray' },
      { gmv_satang_kind: 'number', gmv_satang: '1.5' },
      { gmv_satang_kind: 'text' },
      { gmv_satang_kind: 'text', gmv_satang: '0', gmv_satang_text: '0' },
      { gmv_satang_kind: 'unexpected', gmv_satang: '0' },
    ]) {
      await refused(
        table,
        { id: fourthId, ...extra },
        '23514',
        'attribution_events_gmv_satang_shape',
        rows,
      );
    }
  });

  it('keeps a zero-day window and round-trips Mixed payloads through JSONB', async () => {
    const campaign = { id: firstId, attr_window_days: '0' };
    await accepted('sponsor_campaigns', campaign, [campaign]);
    const table = 'attribution_events';
    await client.query(`TRUNCATE ${relation(table)} RESTART IDENTITY`);
    const object = { id: firstId, meta_json: {} };
    const array = { id: secondId, meta_json: '[]' };
    await accepted(table, object, [{ ...object, row_id: '1' }]);
    await accepted(table, array, [
      { ...object, row_id: '1' },
      { ...array, meta_json: [], row_id: '2' },
    ]);
    const link = {
      id: firstId,
      subid_map_json: {
        nested: { when: new Date('2026-11-02T03:04:05.678Z') },
      },
    };
    await client.query(
      `TRUNCATE ${relation('sponsor_links')} RESTART IDENTITY`,
    );
    await accepted('sponsor_links', link, [
      {
        id: firstId,
        subid_map_json: { nested: { when: '2026-11-02T03:04:05.678Z' } },
        row_id: '1',
      },
    ]);
  });

  it('pins the six MongoDB index twins and the two insertion-order indexes', async () => {
    const result = await client.query(
      `SELECT i.relname AS name, x.indisunique AS unique, x.indnullsnotdistinct AS nulls_not_distinct,
              replace(pg_get_indexdef(i.oid), format('%I.', n.nspname), '') AS definition
         FROM pg_index x
         JOIN pg_class i ON i.oid = x.indexrelid
         JOIN pg_class c ON c.oid = x.indrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = ANY($2) AND NOT x.indisprimary
        ORDER BY i.relname COLLATE "C"`,
      [schema, tables],
    );
    expect(result.rows).toEqual(
      [...indexes]
        .sort((a, b) => (a[1] < b[1] ? -1 : 1))
        .map(([table, name, unique, nulls_not_distinct, definition]) => ({
          name,
          unique,
          nulls_not_distinct,
          definition: `CREATE ${unique ? 'UNIQUE ' : ''}INDEX ${name} ON ${table} USING btree ${definition}`,
        })),
    );
  });

  it('fences only exact confirm conversion IDs and preserves other types and missing IDs', async () => {
    const table = 'attribution_events';
    await client.query(`TRUNCATE ${relation(table)} RESTART IDENTITY`);
    const stored: Row[] = [];
    for (const [index, [type, conversion_id]] of [
      ['track', 'Order-A'],
      ['reject', 'Order-A'],
      ['confirm', 'Order-AB'],
      ['confirm', 'order-a'],
      ['confirm', 'Order-A'],
      ['confirm', null],
      ['confirm', null],
      ['confirm', ''],
    ].entries()) {
      const row = {
        id: (index + 1).toString(16).padStart(24, '0'),
        type,
        conversion_id,
        user_id_internal: 'stored owner',
        occurred_at: new Date('2026-11-28T00:00:00Z'),
      };
      stored.push({ ...row, row_id: String(index + 1) });
      await accepted(table, row, stored);
    }
    await refused(
      table,
      {
        id: firstId,
        type: 'confirm',
        conversion_id: 'Order-A',
        user_id_internal: 'other owner',
        occurred_at: new Date('2026-11-29T00:00:00Z'),
      },
      '23505',
      'uniq_attribution_conversion_confirm',
      stored,
    );
    await refused(
      table,
      { id: firstId, type: 'confirm', conversion_id: '' },
      '23505',
      'uniq_attribution_conversion_confirm',
      stored,
    );
  });

  it('fences a SaaS key across all three types while allowing exact-case, prefix and click decoys', async () => {
    const table = 'attribution_events';
    await client.query(`TRUNCATE ${relation(table)} RESTART IDENTITY`);
    const stored: Row[] = [];
    for (const [index, [type, idempotency_key]] of [
      ['click', 'Event-A'],
      ['activated', 'Event-AB'],
      ['trial_started', 'event-a'],
      ['paid_converted', 'Event-A'],
      ['trial_started', null],
      ['activated', null],
      ['activated', ''],
    ].entries()) {
      const row = {
        id: (index + 1).toString(16).padStart(24, '0'),
        type,
        idempotency_key,
        user_id_internal: 'stored owner',
        occurred_at: new Date('2026-11-28T00:00:00Z'),
      };
      stored.push({ ...row, row_id: String(index + 1) });
      await accepted(table, row, stored);
    }
    for (const type of ['activated', 'trial_started', 'paid_converted']) {
      await refused(
        table,
        {
          id: firstId,
          type,
          idempotency_key: 'Event-A',
          user_id_internal: 'other owner',
          occurred_at: new Date('2026-11-29T00:00:00Z'),
        },
        '23505',
        'uniq_attribution_saas_idempotency',
        stored,
      );
    }
    await refused(
      table,
      { id: firstId, type: 'trial_started', idempotency_key: '' },
      '23505',
      'uniq_attribution_saas_idempotency',
      stored,
    );
  });

  it('fences link codes without prefix or case folding and keeps the first link stored first', async () => {
    const table = 'sponsor_links';
    await client.query(`TRUNCATE ${relation(table)} RESTART IDENTITY`);
    const mission_id = fixtures.sponsor_links.mission_id;
    const first = { id: firstId, code: 'Click', mission_id };
    const second = { id: secondId, code: 'click', mission_id };
    const third = { id: thirdId, code: 'Click-next', mission_id };
    const stored = [first, second, third].map((row, index) => ({
      ...row,
      row_id: String(index + 1),
    }));
    await accepted(table, first, stored.slice(0, 1));
    await accepted(table, second, stored.slice(0, 2));
    await accepted(table, third, stored);
    await refused(
      table,
      { id: fourthId, code: 'Click' },
      '23505',
      'uniq_sponsor_link_code',
      stored,
    );
    await refused(
      table,
      { ...third, id: fourthId, code: 'unused', row_id: '1' },
      '23505',
      'uniq_sponsor_links_row_id',
      stored,
      true,
    );
  });

  it('indexes a missing link code once, like the non-sparse MongoDB fence', async () => {
    const table = 'sponsor_links';
    await client.query(`TRUNCATE ${relation(table)} RESTART IDENTITY`);
    const row = { id: firstId };
    const stored = [{ ...row, row_id: '1' }];
    await accepted(table, row, stored);
    await refused(
      table,
      { id: secondId, code: null },
      '23505',
      'uniq_sponsor_link_code',
      stored,
    );
  });

  it('orders campaign events by insertion even when timestamps and ids sort in reverse', async () => {
    const table = 'attribution_events';
    await client.query(`TRUNCATE ${relation(table)} RESTART IDENTITY`);
    const { mission_id, sponsor_campaign_id } = fixtures.attribution_events;
    const first = {
      id: firstId,
      mission_id,
      sponsor_campaign_id,
      quest_id: 'first quest',
      user_id_internal: 'first owner',
      occurred_at: new Date('2026-11-03T00:00:00Z'),
    };
    const second = {
      id: secondId,
      mission_id,
      sponsor_campaign_id,
      quest_id: 'second quest',
      user_id_internal: 'second owner',
      occurred_at: new Date('2026-11-02T00:00:00Z'),
    };
    const stored = [
      { ...first, row_id: '1' },
      { ...second, row_id: '2' },
    ];
    await accepted(table, first, stored.slice(0, 1));
    await accepted(table, second, stored);
    await refused(
      table,
      { id: thirdId, row_id: '1' },
      '23505',
      'uniq_attribution_events_row_id',
      stored,
      true,
    );
  });
});
