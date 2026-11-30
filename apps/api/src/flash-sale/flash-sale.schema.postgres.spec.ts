import type { PoolClient } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[flash-sale schema] skipped: ${skipReason}`);
}

const CAMPAIGNS = 'flash_sale_campaigns';
const LOCKS = 'flash_sale_market_locks';
const SESSION_TIME_ZONES = ['UTC', 'Asia/Bangkok', 'America/New_York'];
const UTC_TEXT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

const CAMPAIGN_ID = '64f000000000000000000001';
const DECOY_ID = '64f000000000000000000002';
const START = new Date('2026-11-29T09:13:24.357+07:00').toISOString();
const END = new Date('2026-11-29T10:27:48.613+07:00').toISOString();
const CREATED = new Date('2026-11-27T23:24:35.461-05:00').toISOString();
const UPDATED = new Date('2026-11-28T13:47:51.729+07:00').toISOString();

const items = [
  { kind: 'offer', ref_id: '64b000000000000000000005', position: 1 },
  { kind: 'coupon', ref_id: '64c000000000000000000006', position: 0 },
];
const preset = { preset: 'blue' };
const custom = {
  preset: 'custom',
  light: { background: '#FAFAFA', text: '#202020', accent: '#335577' },
  dark: { background: '#101010', text: '#EFEFEF', accent: '#AABBDD' },
};
const campaign = {
  id: CAMPAIGN_ID,
  market: 'TH',
  title: 'Daily Flash Sale',
  subtitle: 'Offers for a short window',
  starts_at: START,
  ends_at: END,
  enabled: true,
  items,
  appearance: preset,
  created_by: 'creator-7',
  updated_by: 'editor-8',
  created_at: CREATED,
  updated_at: UPDATED,
  version: 3,
};
type Table = typeof CAMPAIGNS | typeof LOCKS;
type CampaignInput = Record<keyof typeof campaign, unknown>;
const decoy = {
  ...campaign,
  id: DECOY_ID,
  market: 'VN',
  title: 'Another market',
  starts_at: '2026-11-30T02:00:00.000Z',
  ends_at: '2026-11-30T04:00:00.000Z',
  created_by: 'decoy-creator',
  updated_by: 'decoy-editor',
};
const timestampColumns = ['starts_at', 'ends_at', 'created_at', 'updated_at'];

function placeholder(column: string, index: number): string {
  const param = `$${index + 1}`;
  if (timestampColumns.includes(column)) return `${param}::timestamptz`;
  if (column === 'appearance' || column === 'items') return `${param}::jsonb`;
  return param;
}

function bind(column: string, value: unknown): unknown {
  return column === 'appearance' || column === 'items'
    ? JSON.stringify(value)
    : value;
}

function storedCampaign(fields: Partial<CampaignInput>, seq: number) {
  return {
    market: null,
    subtitle: null,
    starts_at: null,
    items: null,
    appearance: null,
    created_at: null,
    updated_at: null,
    version: null,
    ...fields,
    seq: String(seq),
    appearance_stored: fields.appearance !== undefined,
  };
}

describeLive('flash-sale schema on PostgreSQL (#6411 Part 4a)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let client: PoolClient;
  let pool: ReturnType<TestPostgres['newPool']>;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('flashsale');
    pool = server.newPool(1);
    await applyAllMigrations(pool, schema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query("SELECT set_config('search_path', $1, true)", [schema]);
    await client.query(`TRUNCATE ${CAMPAIGNS}, ${LOCKS} RESTART IDENTITY`);
  });

  afterEach(async () => {
    if (!client) return;
    try {
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });

  async function insert(
    table: Table,
    row: Record<string, unknown>,
    overrideIdentity = false,
  ) {
    const columns = Object.keys(row);
    await client.query('SAVEPOINT flash_sale_insert');
    try {
      await client.query(
        `INSERT INTO ${table} (${columns.map((c) => `"${c}"`).join(', ')})
         ${overrideIdentity ? 'OVERRIDING SYSTEM VALUE' : ''}
         VALUES (${columns.map(placeholder).join(', ')})`,
        columns.map((column) => bind(column, row[column])),
      );
      return 'accepted';
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT flash_sale_insert');
      const { code, constraint } = error as {
        code?: string;
        constraint?: string;
      };
      return { code, constraint };
    } finally {
      await client.query('RELEASE SAVEPOINT flash_sale_insert');
    }
  }

  async function expectStored(
    campaigns: ReturnType<typeof storedCampaign>[],
    locks: Array<{ id: string; rev: number }> = [],
  ) {
    const campaignRows = await client.query(
      `SELECT id, seq, market, title, subtitle, enabled, items, appearance,
              appearance IS NOT NULL AS appearance_stored,
              created_by, updated_by, version,
              ${timestampColumns
                .map(
                  (column) =>
                    `to_char(${column} AT TIME ZONE 'UTC', '${UTC_TEXT}') AS ${column}`,
                )
                .join(', ')}
         FROM ${CAMPAIGNS} ORDER BY seq, id`,
    );
    const lockRows = await client.query(
      `SELECT id, rev FROM ${LOCKS} ORDER BY id`,
    );
    expect([campaignRows.rowCount, lockRows.rowCount]).toEqual([
      campaigns.length,
      locks.length,
    ]);
    expect(campaignRows.rows).toEqual(campaigns);
    expect(lockRows.rows).toEqual(locks);
  }

  async function accepted(
    table: Table,
    row: Record<string, unknown>,
    campaigns: ReturnType<typeof storedCampaign>[],
    locks: Array<{ id: string; rev: number }> = [],
  ) {
    expect(await insert(table, row)).toBe('accepted');
    await expectStored(campaigns, locks);
  }

  async function seedDecoy() {
    await accepted(CAMPAIGNS, decoy, [storedCampaign(decoy, 1)]);
  }

  it.each(SESSION_TIME_ZONES)(
    'round-trips every campaign column and JSON array order in %s',
    async (zone) => {
      await client.query("SELECT set_config('TimeZone', $1, true)", [zone]);
      await seedDecoy();
      await accepted(CAMPAIGNS, campaign, [
        storedCampaign(decoy, 1),
        storedCampaign(campaign, 2),
      ]);
      const selected = await client.query(
        `SELECT id FROM ${CAMPAIGNS} WHERE market = $1 ORDER BY seq`,
        ['TH'],
      );
      expect(selected.rows).toEqual([{ id: CAMPAIGN_ID }]);
      const prefix = await client.query(
        `SELECT id FROM ${CAMPAIGNS} WHERE market = $1`,
        ['T'],
      );
      expect(prefix.rows).toEqual([]);
    },
  );

  it('stores custom, explicit JSON null, and missing appearance separately', async () => {
    const customRow = { ...campaign, appearance: custom };
    const nullRow = { ...decoy, appearance: null };
    const legacy = {
      id: '64f000000000000000000003',
      title: 'Legacy',
      ends_at: END,
      enabled: false,
      created_by: 'legacy-creator',
      updated_by: 'legacy-editor',
    };
    await accepted(CAMPAIGNS, customRow, [storedCampaign(customRow, 1)]);
    await accepted(CAMPAIGNS, nullRow, [
      storedCampaign(customRow, 1),
      storedCampaign(nullRow, 2),
    ]);
    await accepted(CAMPAIGNS, legacy, [
      storedCampaign(customRow, 1),
      storedCampaign(nullRow, 2),
      storedCampaign(legacy, 3),
    ]);
    const listed = await client.query(
      `SELECT id FROM ${CAMPAIGNS} ORDER BY starts_at DESC NULLS LAST, id DESC`,
    );
    expect(listed.rows).toEqual([
      { id: DECOY_ID },
      { id: CAMPAIGN_ID },
      { id: legacy.id },
    ]);
  });

  it('keeps insertion order across overlapping enabled campaigns', async () => {
    const first = { ...campaign, id: DECOY_ID, title: 'First inserted' };
    await accepted(CAMPAIGNS, first, [storedCampaign(first, 1)]);
    await accepted(CAMPAIGNS, campaign, [
      storedCampaign(first, 1),
      storedCampaign(campaign, 2),
    ]);
  });

  it('accepts title and subtitle at their limits and supports markets beyond the registry', async () => {
    const atLimits = {
      ...campaign,
      market: 'ZZ',
      title: 'ก'.repeat(40),
      subtitle: 'ข'.repeat(60),
    };
    await seedDecoy();
    await accepted(CAMPAIGNS, atLimits, [
      storedCampaign(decoy, 1),
      storedCampaign(atLimits, 2),
    ]);
  });

  it('keeps blank titles and legacy JSON that the API validates or normalizes', async () => {
    const raw = {
      ...campaign,
      title: '   ',
      subtitle: null,
      items: [null, {}, { kind: 'retired', position: '2' }],
      appearance: { preset: 'legacy' },
      version: -1,
    };
    const empty = { ...decoy, items: [], appearance: {}, version: 0 };
    const nonArray = {
      ...campaign,
      id: '64f000000000000000000003',
      subtitle: '',
      items: { legacy: true },
      appearance: 'retired',
    };
    await accepted(CAMPAIGNS, raw, [storedCampaign(raw, 1)]);
    await accepted(CAMPAIGNS, empty, [
      storedCampaign(raw, 1),
      storedCampaign(empty, 2),
    ]);
    await accepted(CAMPAIGNS, nonArray, [
      storedCampaign(raw, 1),
      storedCampaign(empty, 2),
      storedCampaign(nonArray, 3),
    ]);
  });

  it.each([
    ['id', 'g'.repeat(24), 'id_objectid'],
    ['id', 'a'.repeat(23), 'id_objectid'],
    ['id', 'a'.repeat(25), 'id_objectid'],
    ['id', 'A'.repeat(24), 'id_objectid'],
    ['id', ` ${CAMPAIGN_ID}`, 'id_objectid'],
    ['id', `${CAMPAIGN_ID} `, 'id_objectid'],
    ['id', `x${CAMPAIGN_ID}x`, 'id_objectid'],
    ['market', 'th', 'market_check'],
    ['market', 'T', 'market_check'],
    ['market', 'THA', 'market_check'],
    ['market', '1TH', 'market_check'],
    ['market', 'TH1', 'market_check'],
    ['market', 'T1', 'market_check'],
    ['market', '', 'market_check'],
    ['title', 'x'.repeat(41), 'title_len'],
    ['subtitle', 'x'.repeat(61), 'subtitle_len'],
    ['ends_at', START, 'window_check'],
    ['starts_at', '2026-11-29T04:00:00.000Z', 'window_check'],
  ])(
    'refuses %s=%j with %s and keeps the decoy',
    async (field, value, name) => {
      await seedDecoy();
      expect(await insert(CAMPAIGNS, { ...campaign, [field]: value })).toEqual({
        code: '23514',
        constraint: `${CAMPAIGNS}_${name}`,
      });
      await expectStored([storedCampaign(decoy, 1)]);
    },
  );

  it.each([
    'id',
    'title',
    'ends_at',
    'enabled',
    'created_by',
    'updated_by',
  ] as const)('requires campaign %s and keeps the decoy', async (field) => {
    await seedDecoy();
    const { [field]: omitted, ...incomplete } = campaign;
    expect(omitted).toBeDefined();
    expect(await insert(CAMPAIGNS, incomplete)).toEqual({
      code: '23502',
    });
    await expectStored([storedCampaign(decoy, 1)]);
  });

  it('refuses a duplicate campaign id across markets', async () => {
    await seedDecoy();
    expect(await insert(CAMPAIGNS, { ...campaign, id: DECOY_ID })).toEqual({
      code: '23505',
      constraint: 'flash_sale_campaigns_pkey',
    });
    await expectStored([storedCampaign(decoy, 1)]);
  });

  it('refuses a duplicate write order even with an identity override', async () => {
    await seedDecoy();
    expect(await insert(CAMPAIGNS, { ...campaign, seq: 1 }, true)).toEqual({
      code: '23505',
      constraint: 'flash_sale_campaigns_seq_key',
    });
    await expectStored([storedCampaign(decoy, 1)]);
  });

  it('keeps locks keyed by exact text and refuses only the duplicate key', async () => {
    const zz = { id: 'ZZ', rev: 7 };
    const lower = { id: 'zz', rev: 0 };
    const long = { id: 'synthetic-market', rev: -0.5 };
    await accepted(LOCKS, zz, [], [zz]);
    await accepted(LOCKS, lower, [], [zz, lower]);
    await accepted(LOCKS, long, [], [zz, long, lower]);
    expect(await insert(LOCKS, { id: zz.id, rev: 9 })).toEqual({
      code: '23505',
      constraint: 'flash_sale_market_locks_pkey',
    });
    await expectStored([], [zz, long, lower]);
  });

  it.each([
    ['id', { rev: 1 }],
    ['rev', { id: 'ZZ' }],
  ] as const)('refuses the lock without %s', async (_field, row) => {
    expect(await insert(LOCKS, row)).toEqual({
      code: '23502',
    });
    await expectStored([]);
  });

  it('pins every column type, collation, nullability, identity and default', async () => {
    const columns = await client.query(
      `SELECT c.relname AS table, a.attname AS column,
              format_type(a.atttypid, a.atttypmod) AS type,
              co.collname AS collation, a.attnotnull AS required,
              a.attidentity AS identity,
              pg_get_expr(d.adbin, d.adrelid) AS default
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         LEFT JOIN pg_collation co ON co.oid = a.attcollation
         LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE n.nspname = $1 AND c.relname IN ($2, $3)
          AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY c.relname, a.attname`,
      [schema, CAMPAIGNS, LOCKS],
    );
    const time = 'timestamp with time zone';
    expect(columns.rows.map((row) => Object.values(row))).toEqual([
      [CAMPAIGNS, 'appearance', 'jsonb', null, false, '', null],
      [CAMPAIGNS, 'created_at', time, null, false, '', null],
      [CAMPAIGNS, 'created_by', 'text', 'default', true, '', null],
      [CAMPAIGNS, 'enabled', 'boolean', null, true, '', null],
      [CAMPAIGNS, 'ends_at', time, null, true, '', null],
      [CAMPAIGNS, 'id', 'text', 'C', true, '', null],
      [CAMPAIGNS, 'items', 'jsonb', null, false, '', null],
      [CAMPAIGNS, 'market', 'text', 'C', false, '', null],
      [CAMPAIGNS, 'seq', 'bigint', null, true, 'a', null],
      [CAMPAIGNS, 'starts_at', time, null, false, '', null],
      [CAMPAIGNS, 'subtitle', 'text', 'default', false, '', null],
      [CAMPAIGNS, 'title', 'text', 'default', true, '', null],
      [CAMPAIGNS, 'updated_at', time, null, false, '', null],
      [CAMPAIGNS, 'updated_by', 'text', 'default', true, '', null],
      [CAMPAIGNS, 'version', 'integer', null, false, '', null],
      [LOCKS, 'id', 'text', 'C', true, '', null],
      [LOCKS, 'rev', 'double precision', null, true, '', null],
    ]);
  });

  it('keeps the two _id indexes, the ordered market-window index and the sequence key', async () => {
    const indexes = await client.query(
      `SELECT indexdef FROM pg_indexes
        WHERE schemaname = $1 AND tablename IN ($2, $3)
        ORDER BY indexname`,
      [schema, CAMPAIGNS, LOCKS],
    );
    expect(indexes.rows.map(({ indexdef }) => indexdef)).toEqual([
      `CREATE UNIQUE INDEX flash_sale_campaigns_pkey ON ${schema}.${CAMPAIGNS} USING btree (id)`,
      `CREATE UNIQUE INDEX flash_sale_campaigns_seq_key ON ${schema}.${CAMPAIGNS} USING btree (seq)`,
      `CREATE UNIQUE INDEX flash_sale_market_locks_pkey ON ${schema}.${LOCKS} USING btree (id)`,
      `CREATE INDEX flash_sale_market_window ON ${schema}.${CAMPAIGNS} USING btree (market, enabled, starts_at, ends_at)`,
    ]);
  });
});
