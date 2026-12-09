import type { Schema } from 'mongoose';
import type { Pool, PoolClient } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { SESSION_TIME_ZONES } from 'src/test-support/session-time-zone';

import { GototrackActivationEventSchema } from './schemas/gototrack-activation-event.schema';
import { GototrackDetectionEventSchema } from './schemas/gototrack-detection-event.schema';
import { GototrackMerchantSchema } from './schemas/gototrack-merchant.schema';
import { GototrackScreenshotJobSchema } from './schemas/gototrack-screenshot-job.schema';
import { GototrackUserSettingsSchema } from './schemas/gototrack-user-settings.schema';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;

const MERCHANTS = 'gogosense_merchants';
const SETTINGS = 'gogosense_user_settings';
const DETECTIONS = 'gogosense_detection_events';
const ACTIVATIONS = 'gogosense_activation_events';
const SCREENSHOTS = 'gogosense_screenshot_jobs';
const id = (number: number) => number.toString(16).padStart(24, '0');
const member = id(1_001);
const observed = new Date('2099-11-01T18:12:31.123+07:00');
const expiry = new Date('2099-11-02T03:34:52.456+07:00');
const created = new Date('2099-10-31T23:30:01.789-04:00');
const updated = new Date('2099-11-02T04:03:22.901+07:00');

const settingsFlags = [
  'enabled',
  'usage_stats_enabled',
  'notification_listener_enabled',
  'screenshot_recovery_enabled',
  'background_prompts_enabled',
] as const;

type Column = {
  type: string;
  collation: string | null;
  not_null: boolean;
  identity: string;
  default_value: null;
};

function column(
  type: string,
  { exact = false, required = false, identity = '' } = {},
): Column {
  return {
    type,
    collation: exact
      ? 'C'
      : type === 'text' || type === 'text[]'
        ? 'default'
        : null,
    not_null: required,
    identity,
    default_value: null,
  };
}

const key = column('text', { exact: true });
const requiredKey = column('text', { exact: true, required: true });
const text = column('text');
const boolean = column('boolean');
const presence = column('boolean', { required: true });
const array = column('text[]', { exact: true });
const number = column('double precision');
const bigint = column('bigint');
const integer = column('integer');
const decimal = column('exact_decimal');
const time = column('timestamp with time zone');
const extra = column('jsonb');
const common = { version: integer, created_at: time, updated_at: time };

const columns = {
  [MERCHANTS]: {
    id: requiredKey,
    seq: column('bigint', { required: true, identity: 'a' }),
    merchant_id: requiredKey,
    brand_id: requiredKey,
    brand_slug: requiredKey,
    merchant_name: column('text', { required: true }),
    android_packages: array,
    domains: array,
    offer_id: number,
    network_merchant_id: number,
    cashback_rate: text,
    affiliate_network: key,
    supported_platforms: array,
    enabled: boolean,
    confidence_threshold: decimal,
    supply_status: key,
    supply_blocker: text,
    ...common,
  },
  [SETTINGS]: {
    id: requiredKey,
    user_id: requiredKey,
    user_id_kind: requiredKey,
    enabled: boolean,
    enabled_present: presence,
    usage_stats_enabled: boolean,
    usage_stats_enabled_present: presence,
    notification_listener_enabled: boolean,
    notification_listener_enabled_present: presence,
    screenshot_recovery_enabled: boolean,
    screenshot_recovery_enabled_present: presence,
    background_prompts_enabled: boolean,
    background_prompts_enabled_present: presence,
    extra,
    ...common,
    stored_absent_keys: array,
  },
  [DETECTIONS]: {
    id: requiredKey,
    user_id: requiredKey,
    detection_method: column('text', { required: true }),
    merchant_id: key,
    merchant_name: text,
    brand_slug: key,
    offer_id: number,
    network_merchant_id: number,
    cashback_rate: text,
    confidence_score: decimal,
    matched: boolean,
    package_name: text,
    url: text,
    notification_text: text,
    screenshot_job_id: text,
    observed_at: time,
    platform: text,
    app_version: text,
    recommended_action: column('text', { required: true }),
    expires_at: time,
    null_fields: array,
    ...common,
  },
  [ACTIVATIONS]: {
    id: requiredKey,
    user_id: key,
    user_id_kind: key,
    detection_event_id: key,
    merchant_id: key,
    offer_id: number,
    network_merchant_id: number,
    provider_offer_id: number,
    provider_offer_id_text: text,
    provider_merchant_id: number,
    catalog_offer_id: bigint,
    catalog_offer_source: key,
    catalog_max_cap: decimal,
    catalog_currency: text,
    catalog_policy_version: bigint,
    tracking_days: integer,
    confirm_days: integer,
    retention_days: integer,
    source: key,
    deeplink: text,
    expires_at: time,
    expires_at_kind: key,
    expires_at_text: text,
    null_fields: array,
    extra,
    ...common,
  },
  [SCREENSHOTS]: {
    id: requiredKey,
    user_id: requiredKey,
    status: text,
    upload_url: text,
    extracted_text: text,
    merchant_id: text,
    confidence_score: decimal,
    expires_at: column('timestamp with time zone', { required: true }),
    ...common,
  },
};
type Table = keyof typeof columns;
type Row = Record<string, unknown>;
const tables = Object.keys(columns) as Table[];

const omittedFlags = Object.fromEntries(
  settingsFlags.map((flag) => [`${flag}_present`, false]),
);
const required: Record<Table, Row> = {
  [MERCHANTS]: {
    merchant_id: 'merchant-synthetic',
    brand_id: 'brand-synthetic',
    brand_slug: 'reusable-slug',
    merchant_name: 'Synthetic Shop',
  },
  [SETTINGS]: { user_id: member, user_id_kind: 'string', ...omittedFlags },
  [DETECTIONS]: {
    user_id: member,
    detection_method: 'synthetic_method',
    observed_at: observed,
    recommended_action: 'synthetic_action',
  },
  [ACTIVATIONS]: {},
  [SCREENSHOTS]: { user_id: member, expires_at: expiry },
};

function row(table: Table, n: number, overrides: Row = {}): Row {
  return { id: id(n), ...required[table], ...overrides };
}

/**
 * A unique key no other row of the table holds, so a refused row is refused
 * only for the property under test, never by `merchant_id_1` or `user_id_1`.
 */
function freshKey(table: Table, n: number): Row {
  if (table === MERCHANTS) return { merchant_id: `merchant-fresh-${n}` };
  if (table === SETTINGS) return { user_id: `member-fresh-${n}` };
  return {};
}

const pdpaExtra = {
  label: 'synthetic PDPA row',
  at: { $date: { $numberLong: String(created.getTime()) } },
  refs: [{ $oid: id(80) }, 'synthetic-ref'],
  nested: { ref: { $oid: id(81) }, note: null },
  meta: { ['__proto__']: 'synthetic stored key' },
};

const fullRows: Record<Table, Row> = {
  [MERCHANTS]: {
    merchant_id: ' Merchant-Wide ',
    brand_id: ' Brand-Mapped ',
    brand_slug: ' MiXeD-Slug ',
    merchant_name: ' Padded Synthetic Shop ',
    android_packages: ['test.synthetic.two', 'test.synthetic.one'],
    domains: ['two.example.test', 'one.example.test'],
    offer_id: 116_955_730_846_111,
    network_merchant_id: 3_234_567_890.25,
    cashback_rate: '7.25%',
    affiliate_network: 'synthetic-network',
    supported_platforms: ['web', 'android', 'test'],
    enabled: true,
    confidence_threshold: '0.875',
    supply_status: 'partner_required',
    supply_blocker: ' Synthetic reason ',
  },
  [SETTINGS]: {
    enabled: true,
    enabled_present: true,
    usage_stats_enabled: false,
    usage_stats_enabled_present: true,
    notification_listener_enabled: true,
    notification_listener_enabled_present: true,
    screenshot_recovery_enabled: false,
    screenshot_recovery_enabled_present: true,
    background_prompts_enabled: true,
    background_prompts_enabled_present: true,
    extra: pdpaExtra,
  },
  [DETECTIONS]: {
    merchant_id: 'merchant-other',
    merchant_name: 'Other Synthetic Shop',
    brand_slug: 'other-brand',
    offer_id: 3_345_678_902.5,
    network_merchant_id: 4_345_678_903,
    cashback_rate: '6.5%',
    confidence_score: '0.925',
    matched: true,
    package_name: 'org.example.synthetic',
    url: 'https://example.test/detection',
    notification_text: 'Synthetic detection text',
    screenshot_job_id: 'screenshot-synthetic',
    platform: 'synthetic_platform',
    app_version: '0.0.19',
    expires_at: expiry,
  },
  [ACTIVATIONS]: {
    user_id: member,
    user_id_kind: 'string',
    detection_event_id: 'detection-17',
    merchant_id: 'merchant-synthetic',
    offer_id: 116_955_730_846_111,
    network_merchant_id: 3_456_789_012,
    provider_offer_id: 81_001,
    provider_merchant_id: 81_002,
    catalog_offer_id: '116955730846113',
    catalog_offer_source: 'manual',
    catalog_max_cap: '71.25',
    catalog_currency: 'tHb',
    catalog_policy_version: '1793509200000',
    tracking_days: 7,
    confirm_days: 19,
    retention_days: 27,
    source: 'shop_detail_manual',
    deeplink: 'https://example.test/activation',
    expires_at: expiry,
    expires_at_kind: 'date',
    extra: { ...pdpaExtra, label: 'synthetic receipt' },
  },
  [SCREENSHOTS]: {
    status: 'synthetic_status',
    upload_url: 'https://example.test/screenshot',
    extracted_text: 'Synthetic screenshot text',
    merchant_id: 'merchant-for-screenshot',
    confidence_score: '0.695',
  },
};

const badIds = [
  'g'.repeat(24),
  'a'.repeat(23),
  'a'.repeat(25),
  'A'.repeat(24),
  ` ${'a'.repeat(24)}`,
  `${'a'.repeat(24)} `,
  `x${'a'.repeat(24)}y`,
];

const SCHEMAS: Record<Table, Schema> = {
  [MERCHANTS]: GototrackMerchantSchema,
  [SETTINGS]: GototrackUserSettingsSchema,
  [DETECTIONS]: GototrackDetectionEventSchema,
  [ACTIVATIONS]: GototrackActivationEventSchema,
  [SCREENSHOTS]: GototrackScreenshotJobSchema,
};

/** Every stored path of a schema and its Mongoose type, the version key
 * included. None of the five has a sub-document: a string array is one path. */
function storedPaths(schema: Schema): Array<[string, string]> {
  const paths: Array<[string, string]> = [];
  schema.eachPath((path, type) => {
    paths.push([path, (type as unknown as { instance: string }).instance]);
  });
  const versionKey: unknown = schema.get('versionKey');
  if (typeof versionKey === 'string') paths.push([versionKey, 'Number']);
  return paths;
}

const PATH_COLUMN: Record<string, string> = {
  _id: 'id',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  __v: 'version',
};
const columnOf = (path: string): string => PATH_COLUMN[path] ?? path;

/** Columns that hold no Mongoose path: write order and the shape markers. */
const NOT_PATHS: Record<Table, string[]> = {
  [MERCHANTS]: ['seq'],
  [SETTINGS]: [
    'user_id_kind',
    ...settingsFlags.map((flag) => `${flag}_present`),
    'extra',
    'stored_absent_keys',
  ],
  [DETECTIONS]: ['null_fields'],
  [ACTIVATIONS]: [
    'user_id_kind',
    'provider_offer_id_text',
    'expires_at_kind',
    'expires_at_text',
    'null_fields',
    'extra',
  ],
  [SCREENSHOTS]: [],
};

/** The column types that hold each Mongoose type. */
const HOLDS: Record<string, string[]> = {
  ObjectId: [requiredKey.type],
  String: [text.type],
  Boolean: [boolean.type],
  Date: [time.type],
  Array: [array.type],
  Number: [number.type, bigint.type, integer.type, decimal.type],
};

describe('the five GoGoSense schemas mapped to their tables (#6413 Part 2b)', () => {
  it.each(tables)(
    'gives every stored path of %s one column, __v included, and every other column a named marker',
    (table) => {
      const mapped = storedPaths(SCHEMAS[table]).map(([path]) =>
        columnOf(path),
      );
      expect(new Set(mapped).size).toBe(mapped.length);
      expect([...mapped, ...NOT_PATHS[table]].sort()).toEqual(
        Object.keys(columns[table]).sort(),
      );
    },
  );

  it('walks the declared paths the schemas hold, plus _id, the two timestamps and __v', () => {
    expect(
      Object.fromEntries(
        tables.map((table) => [table, storedPaths(SCHEMAS[table]).length]),
      ),
    ).toEqual({
      [MERCHANTS]: 15 + 4,
      [SETTINGS]: 6 + 4,
      [DETECTIONS]: 19 + 4,
      [ACTIVATIONS]: 18 + 4,
      [SCREENSHOTS]: 7 + 4,
    });
  });

  it.each(tables)(
    'gives every path of %s a column type that holds its Mongoose type',
    (table) => {
      const declared: Record<string, Column> = columns[table];
      const misfits = storedPaths(SCHEMAS[table])
        .map(([path, type]) => ({
          path,
          type,
          column: declared[columnOf(path)]?.type,
        }))
        .filter(({ type, column }) => !(HOLDS[type] ?? []).includes(column));
      expect(misfits).toEqual([]);
    },
  );
});

type Answer = 'accepted' | { code: unknown; constraint: unknown };

async function answer(work: Promise<unknown>): Promise<Answer> {
  return work.then(
    () => 'accepted',
    (error: { code?: unknown; constraint?: unknown }) => ({
      code: error.code,
      constraint: error.constraint,
    }),
  );
}

describeLive('the five GoGoSense tables on PostgreSQL (#6413 Part 2b)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(3);
    schema = await server.createSchema('gogosense');
    await applyAllMigrations(pool, schema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  it.each(tables)(
    'declares every column, type, collation and default on %s',
    async (table) => {
      const result = await pool.query(
        `SELECT a.attname::text AS name,
              replace(format_type(a.atttypid, a.atttypmod), quote_ident($1) || '.', '') AS type,
              co.collname::text AS collation, a.attnotnull AS not_null,
              a.attidentity::text AS identity, pg_get_expr(d.adbin, d.adrelid) AS default_value
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         LEFT JOIN pg_collation co ON co.oid = a.attcollation
         LEFT JOIN pg_attrdef d ON d.adrelid = t.oid AND d.adnum = a.attnum
        WHERE n.nspname = $1 AND t.relname = $2
          AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attnum`,
        [schema, table],
      );
      expect(result.rows).toEqual(
        Object.entries(columns[table]).map(([name, definition]) => ({
          name,
          ...definition,
        })),
      );
    },
  );

  it('builds the serving indexes over the MongoDB keys', async () => {
    const result = await pool.query(
      `SELECT i.relname::text AS name, am.amname::text AS method,
              ARRAY(SELECT pg_get_indexdef(i.oid, k, false)
                      FROM generate_series(1, ix.indnkeyatts) AS k) AS keys,
              ARRAY(SELECT k FROM generate_series(1, ix.indnkeyatts) AS k
                     WHERE pg_index_column_has_property(i.oid, k, 'desc')
                       AND pg_index_column_has_property(i.oid, k, 'nulls_last')) AS desc_nulls_last,
              ix.indisunique AS unique, ix.indnullsnotdistinct AS nulls_equal,
              pg_get_expr(ix.indpred, ix.indrelid) AS predicate
         FROM pg_index ix
         JOIN pg_class i ON i.oid = ix.indexrelid
         JOIN pg_class t ON t.oid = ix.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_am am ON am.oid = i.relam
        WHERE n.nspname = $1 AND t.relname::text = ANY($2)
        ORDER BY i.relname`,
      [schema, tables],
    );
    const index = (
      name: string,
      keys: string[],
      {
        method = 'btree',
        unique = false,
        nulls_equal = false,
        predicate = null as string | null,
        desc_nulls_last = [] as number[],
      } = {},
    ) => ({
      name,
      method,
      keys,
      unique,
      nulls_equal,
      predicate,
      desc_nulls_last,
    });
    expect(result.rows).toEqual(
      [
        ...tables.map((table) =>
          index(`${table}_pkey`, ['id'], { unique: true }),
        ),
        index('gogosense_merchants_seq_key', ['seq'], { unique: true }),
        index('merchant_id_1', ['merchant_id'], { unique: true }),
        index('user_id_1', ['user_id', 'user_id_kind'], { unique: true }),
        index(
          'user_id_1_detection_event_id_1',
          ['user_id', 'user_id_kind', 'detection_event_id'],
          {
            unique: true,
            nulls_equal: true,
            predicate: '(detection_event_id IS NOT NULL)',
          },
        ),
        index('gogosense_merchants_enabled_seq_idx', ['enabled', 'seq']),
        index(
          'gogosense_merchants_android_packages_idx',
          ['android_packages'],
          { method: 'gin' },
        ),
        index('gogosense_merchants_domains_idx', ['domains'], {
          method: 'gin',
        }),
        index(
          'gogosense_detections_member_timeline_idx',
          ['user_id', 'observed_at'],
          { desc_nulls_last: [2] },
        ),
        index('gogosense_detections_merchant_idx', ['merchant_id']),
        index('gogosense_detections_member_merchant_idx', [
          'user_id',
          'merchant_id',
        ]),
        index(
          'gogosense_activations_member_timeline_idx',
          ['user_id', 'user_id_kind', 'created_at'],
          { desc_nulls_last: [3] },
        ),
        index('gogosense_activations_detection_idx', ['detection_event_id']),
        index('gogosense_activations_merchant_idx', ['merchant_id']),
        index(
          'gogosense_screenshots_member_timeline_idx',
          ['user_id', 'created_at'],
          { desc_nulls_last: [2] },
        ),
        index('gogosense_screenshots_member_expiry_idx', [
          'user_id',
          'expires_at',
        ]),
      ].sort((a, b) => (a.name < b.name ? -1 : 1)),
    );
  });

  describe('stored rows', () => {
    let client: PoolClient;
    let expected: Map<Table, Row[]>;

    beforeEach(async () => {
      client = await pool.connect();
      await client.query('BEGIN');
      // Restart only the identity this spec reads. The transaction restores it.
      await client.query(`TRUNCATE "${schema}".${MERCHANTS} RESTART IDENTITY`);
      expected = new Map(tables.map((table) => [table, []]));
    });

    afterEach(async () => {
      if (!client) return;
      try {
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
    });

    function fields(table: Table): Record<string, Column> {
      return columns[table];
    }

    function insert(table: Table, value: Row): Promise<unknown> {
      const names = Object.keys(value);
      const binds = names.map((name, index) => {
        if (!Object.prototype.hasOwnProperty.call(fields(table), name)) {
          throw new Error(`unknown test column ${table}.${name}`);
        }
        return `$${index + 1}${fields(table)[name].type === time.type ? '::timestamptz' : ''}`;
      });
      return client.query(
        `INSERT INTO "${schema}".${table} (${names.join(', ')}) VALUES (${binds.join(', ')})`,
        names.map((name) => {
          const field = value[name];
          return field instanceof Date ? field.toISOString() : field;
        }),
      );
    }

    async function expectRows(table: Table): Promise<void> {
      const select = Object.entries(fields(table)).map(([name, definition]) =>
        definition.type === time.type
          ? `to_char(${name} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${name}`
          : name,
      );
      const stored = await client.query(
        `SELECT ${select.join(', ')} FROM "${schema}".${table} ORDER BY id`,
      );
      const rows = [...expected.get(table)!].sort((a, b) =>
        String(a.id) < String(b.id) ? -1 : 1,
      );
      expect(stored.rowCount).toBe(rows.length);
      expect(stored.rows).toEqual(rows);
    }

    async function accepted(table: Table, value: Row): Promise<void> {
      expect(await answer(insert(table, value))).toBe('accepted');
      const rows = expected.get(table)!;
      const stored = Object.fromEntries(
        Object.keys(fields(table)).map((name) => {
          const field = value[name];
          return [
            name,
            field instanceof Date ? field.toISOString() : (field ?? null),
          ];
        }),
      );
      if (table === MERCHANTS) stored.seq = String(rows.length + 1);
      rows.push(stored);
      await expectRows(table);
    }

    async function refused(
      table: Table,
      value: Row,
      constraint?: string,
      code = '23514',
    ): Promise<void> {
      await client.query('SAVEPOINT candidate');
      const result = await answer(insert(table, value));
      await client.query('ROLLBACK TO SAVEPOINT candidate');
      await client.query('RELEASE SAVEPOINT candidate');
      expect(result).toEqual({ code, constraint });
      await expectRows(table);
    }

    it.each(tables)(
      'round-trips every field and leaves omitted fields absent on %s',
      async (table) => {
        await accepted(
          table,
          row(table, 21, {
            ...fullRows[table],
            version: 7,
            created_at: created,
            updated_at: updated,
          }),
        );
        await accepted(
          table,
          row(table, 22, {
            ...(table === MERCHANTS ? { merchant_id: 'merchant-legacy' } : {}),
            ...(table === SETTINGS ? { user_id: 'member-legacy' } : {}),
          }),
        );
        await accepted(
          table,
          row(table, 23, {
            version: 0,
            ...(table === MERCHANTS
              ? { merchant_id: 'merchant-zero-version' }
              : {}),
            ...(table === SETTINGS ? { user_id: 'member-zero-version' } : {}),
          }),
        );
      },
    );

    it.each(tables)(
      'refuses a null in each required input of %s',
      async (table) => {
        await accepted(table, row(table, 24));
        for (const [name, definition] of Object.entries(fields(table))) {
          if (definition.not_null && definition.identity === '') {
            await refused(
              table,
              row(table, 25, { ...freshKey(table, 25), [name]: null }),
              undefined,
              '23502',
            );
          }
        }
      },
    );

    it.each(tables)(
      'checks lowercase ObjectId shape and primary-key uniqueness on %s',
      async (table) => {
        const valid = row(table, 31, { id: '0a'.repeat(12) });
        await accepted(table, valid);
        for (const invalid of badIds) {
          await refused(
            table,
            { ...valid, ...freshKey(table, 32), id: invalid },
            `${table}_id_objectid`,
          );
        }
        await refused(
          table,
          { ...valid, ...freshKey(table, 33) },
          `${table}_pkey`,
          '23505',
        );
      },
    );

    it('keys merchants by exact merchant_id, accepts shared slugs, and preserves enabled write order', async () => {
      await accepted(
        MERCHANTS,
        row(MERCHANTS, 45, { merchant_id: 'merchant-a-next', enabled: true }),
      );
      await accepted(
        MERCHANTS,
        row(MERCHANTS, 44, {
          merchant_id: 'Merchant-a',
          enabled: true,
          domains: [],
        }),
      );
      await accepted(
        MERCHANTS,
        row(MERCHANTS, 43, {
          merchant_id: 'merchant-a',
          enabled: true,
          android_packages: [],
          supported_platforms: [],
        }),
      );
      await accepted(
        MERCHANTS,
        row(MERCHANTS, 42, { merchant_id: 'merchant-off', enabled: false }),
      );
      await refused(
        MERCHANTS,
        row(MERCHANTS, 41, {
          merchant_id: 'merchant-a',
          brand_slug: 'other-slug',
        }),
        'merchant_id_1',
        '23505',
      );
      const stored = await client.query(
        `SELECT merchant_id FROM "${schema}".${MERCHANTS} WHERE enabled = true ORDER BY seq`,
      );
      expect(stored.rows).toEqual([
        { merchant_id: 'merchant-a-next' },
        { merchant_id: 'Merchant-a' },
        { merchant_id: 'merchant-a' },
      ]);
    });

    it('accepts both merchant supply values and refuses unknown or case-folded values', async () => {
      await accepted(
        MERCHANTS,
        row(MERCHANTS, 51, { supply_status: 'catalog_offer' }),
      );
      await accepted(
        MERCHANTS,
        row(MERCHANTS, 52, {
          merchant_id: 'merchant-second',
          supply_status: 'partner_required',
        }),
      );
      for (const supply_status of ['unknown', 'CATALOG_OFFER']) {
        await refused(
          MERCHANTS,
          row(MERCHANTS, 53, { merchant_id: 'merchant-third', supply_status }),
          'gogosense_merchants_supply_status',
        );
      }
    });

    it('keys settings by member text and BSON kind', async () => {
      await accepted(
        SETTINGS,
        row(SETTINGS, 61, { user_id: `${member}-other` }),
      );
      await accepted(SETTINGS, row(SETTINGS, 62, { user_id_kind: 'objectid' }));
      await accepted(SETTINGS, row(SETTINGS, 63));
      await accepted(
        SETTINGS,
        row(SETTINGS, 64, { user_id: member.toUpperCase() }),
      );
      await refused(SETTINGS, row(SETTINGS, 65), 'user_id_1', '23505');
      await refused(
        SETTINGS,
        row(SETTINGS, 66, { user_id_kind: 'objectid' }),
        'user_id_1',
        '23505',
      );
    });

    it.each(settingsFlags)(
      'keeps a stored null %s apart from a missing boolean',
      async (flag) => {
        const marker = `${flag}_present`;
        await accepted(SETTINGS, row(SETTINGS, 71, { user_id: 'absent' }));
        await accepted(
          SETTINGS,
          row(SETTINGS, 72, { user_id: 'null', [marker]: true, [flag]: null }),
        );
        await accepted(
          SETTINGS,
          row(SETTINGS, 73, {
            user_id: 'false',
            [marker]: true,
            [flag]: false,
          }),
        );
        await accepted(
          SETTINGS,
          row(SETTINGS, 74, { user_id: 'true', [marker]: true, [flag]: true }),
        );
        for (const value of [true, false]) {
          await refused(
            SETTINGS,
            row(SETTINGS, 75, { user_id: 'invalid', [flag]: value }),
            `gogosense_settings_${flag}_presence`,
          );
        }
        const { [marker]: _missing, ...noMarker } = row(SETTINGS, 76, {
          user_id: 'undefined-marker',
        });
        await refused(SETTINGS, noMarker, undefined, '23502');
      },
    );

    it.each([SETTINGS, ACTIVATIONS] as const)(
      'requires a consistent BSON owner kind on %s',
      async (table) => {
        await accepted(
          table,
          row(table, 81, {
            user_id: 'u1',
            user_id_kind: 'string',
          }),
        );
        await accepted(
          table,
          row(table, 82, { user_id: member, user_id_kind: 'objectid' }),
        );
        const constraint =
          table === SETTINGS
            ? 'gogosense_settings_user_id_kind'
            : 'gogosense_activations_user_id_kind';
        for (const bad of badIds) {
          await refused(
            table,
            row(table, 83, { user_id: bad, user_id_kind: 'objectid' }),
            constraint,
          );
        }
        await refused(
          table,
          row(table, 83, { user_id: 'u2', user_id_kind: 'STRING' }),
          constraint,
        );
        if (table === ACTIVATIONS) {
          await accepted(table, row(table, 84));
          await refused(table, row(table, 85, { user_id: member }), constraint);
          await refused(
            table,
            row(table, 86, { user_id_kind: 'string' }),
            constraint,
          );
          await refused(
            table,
            row(table, 87, { user_id_kind: 'objectid' }),
            constraint,
          );
        }
      },
    );

    it('fences activations only for equal member kind, member id and populated detection text', async () => {
      const textOwner = { user_id: member, user_id_kind: 'string' };
      const detected = { ...textOwner, detection_event_id: 'detection-a' };
      await accepted(ACTIVATIONS, row(ACTIVATIONS, 91, textOwner));
      await accepted(
        ACTIVATIONS,
        row(ACTIVATIONS, 92, {
          ...textOwner,
          null_fields: ['detection_event_id'],
        }),
      );
      await accepted(
        ACTIVATIONS,
        row(ACTIVATIONS, 93, { ...detected, user_id: 'other' }),
      );
      await accepted(
        ACTIVATIONS,
        row(ACTIVATIONS, 94, { ...detected, user_id_kind: 'objectid' }),
      );
      await accepted(
        ACTIVATIONS,
        row(ACTIVATIONS, 95, {
          ...detected,
          detection_event_id: 'detection-a-next',
        }),
      );
      await accepted(
        ACTIVATIONS,
        row(ACTIVATIONS, 96, {
          ...detected,
          detection_event_id: 'Detection-a',
        }),
      );
      await accepted(
        ACTIVATIONS,
        row(ACTIVATIONS, 97, { ...detected, user_id: member.toUpperCase() }),
      );
      await accepted(ACTIVATIONS, row(ACTIVATIONS, 98, detected));
      await accepted(
        ACTIVATIONS,
        row(ACTIVATIONS, 99, { ...detected, detection_event_id: '' }),
      );
      await accepted(
        ACTIVATIONS,
        row(ACTIVATIONS, 100, { detection_event_id: 'detection-a' }),
      );
      for (const duplicate of [
        detected,
        { ...detected, user_id_kind: 'objectid' },
        { ...detected, detection_event_id: '' },
        { detection_event_id: 'detection-a' },
      ]) {
        await refused(
          ACTIVATIONS,
          row(ACTIVATIONS, 101, duplicate),
          'user_id_1_detection_event_id_1',
          '23505',
        );
      }
    });

    it.each([
      ['catalog_offer_source', ['manual'], ['MANUAL', 'unknown']],
      ['catalog_max_cap', ['0', '0.25'], ['-0.01']],
      ['catalog_currency', ['THB', 'AbCdEfGh'], ['TH', 'ABCDEFGHI']],
      ['catalog_policy_version', ['1', '1793509200000'], ['0']],
      ['tracking_days', [1, 365], [0, 366]],
      ['confirm_days', [1, 365], [0, 366]],
      ['retention_days', [1, 730], [0, 731]],
    ] as const)(
      'checks the closed activation bounds for %s',
      async (field, good, bad) => {
        await accepted(ACTIVATIONS, row(ACTIVATIONS, 110));
        for (const [index, value] of good.entries()) {
          await accepted(
            ACTIVATIONS,
            row(ACTIVATIONS, 111 + index, { [field]: value }),
          );
        }
        for (const value of bad) {
          await refused(
            ACTIVATIONS,
            row(ACTIVATIONS, 114, { [field]: value }),
            `gogosense_activations_${field}`,
          );
        }
      },
    );

    it('keeps activation date expiry, date-looking text, explicit null and absence distinct', async () => {
      await accepted(
        ACTIVATIONS,
        row(ACTIVATIONS, 121, {
          expires_at_kind: 'text',
          expires_at_text: expiry.toISOString(),
        }),
      );
      await accepted(
        ACTIVATIONS,
        row(ACTIVATIONS, 122, { expires_at_kind: 'null' }),
      );
      await accepted(ACTIVATIONS, row(ACTIVATIONS, 123));
      await accepted(
        ACTIVATIONS,
        row(ACTIVATIONS, 124, { expires_at_kind: 'date', expires_at: expiry }),
      );
      await accepted(
        ACTIVATIONS,
        row(ACTIVATIONS, 125, { expires_at_kind: 'text', expires_at_text: '' }),
      );
      for (const invalid of [
        { expires_at: expiry },
        { expires_at_text: expiry.toISOString() },
        { expires_at_kind: 'date' },
        {
          expires_at_kind: 'date',
          expires_at: expiry,
          expires_at_text: expiry.toISOString(),
        },
        { expires_at_kind: 'text' },
        {
          expires_at_kind: 'text',
          expires_at: expiry,
          expires_at_text: expiry.toISOString(),
        },
        { expires_at_kind: 'null', expires_at: expiry },
        { expires_at_kind: 'null', expires_at_text: expiry.toISOString() },
        { expires_at_kind: 'DATE', expires_at: expiry },
      ]) {
        await refused(
          ACTIVATIONS,
          row(ACTIVATIONS, 126, invalid),
          'gogosense_activations_expires_at_kind',
        );
      }
      const live = await client.query(
        `SELECT id FROM "${schema}".${ACTIVATIONS} WHERE expires_at > $1::timestamptz`,
        [observed.toISOString()],
      );
      expect(live.rows).toEqual([{ id: id(124) }]);
    });

    it('keeps raw activation nulls apart from absent fields', async () => {
      const keys = [
        'detection_event_id',
        'offer_id',
        'provider_offer_id',
        'source',
      ] as const;
      await accepted(ACTIVATIONS, row(ACTIVATIONS, 131));
      await accepted(ACTIVATIONS, row(ACTIVATIONS, 132, { null_fields: keys }));
      const values = {
        detection_event_id: 'detection-present',
        offer_id: 12,
        provider_offer_id: 19,
        source: 'gototrack',
      };
      await accepted(ACTIVATIONS, row(ACTIVATIONS, 133, values));
      for (const key of keys) {
        await refused(
          ACTIVATIONS,
          // Its own owner: the stored row 133 holds the same detection id.
          row(ACTIVATIONS, 134, {
            user_id: 'owner-of-the-refused-row',
            user_id_kind: 'string',
            [key]: values[key],
            null_fields: [key],
          }),
          'gogosense_activations_null_fields',
        );
      }
      // A known key beside an unknown one: the list must hold only known keys.
      for (const null_fields of [['unknown'], [null], ['source', 'unknown']]) {
        await refused(
          ACTIVATIONS,
          row(ACTIVATIONS, 135, { null_fields }),
          'gogosense_activations_null_fields',
        );
      }
      await refused(
        ACTIVATIONS,
        row(ACTIVATIONS, 136, {
          provider_offer_id_text: '4400',
          null_fields: ['provider_offer_id'],
        }),
        'gogosense_activations_null_fields',
      );
    });

    it('keeps a detection null apart from a missing field: the detect route stores a null packageName, screenshotJobId or appVersion, and the retention backfill reads the others', async () => {
      const values = {
        observed_at: observed,
        expires_at: expiry,
        package_name: 'org.example.backfill',
        url: 'https://example.test/detection-backfill',
        notification_text: 'Synthetic redaction example',
        screenshot_job_id: 'screenshot-backfill',
        app_version: '0.0.23',
      };
      const keys = Object.keys(values) as Array<keyof typeof values>;
      await accepted(
        DETECTIONS,
        row(DETECTIONS, 181, { observed_at: null, matched: false }),
      );
      await accepted(
        DETECTIONS,
        row(DETECTIONS, 182, {
          observed_at: null,
          matched: false,
          null_fields: keys,
        }),
      );
      await accepted(
        DETECTIONS,
        row(DETECTIONS, 183, { ...values, matched: false }),
      );
      for (const key of keys) {
        await refused(
          DETECTIONS,
          row(DETECTIONS, 184, {
            observed_at: null,
            [key]: values[key],
            null_fields: [key],
          }),
          'gogosense_detections_null_fields',
        );
      }
      // A known key beside an unknown one: the list must hold only known keys.
      for (const null_fields of [['unknown'], [null], ['url', 'unknown']]) {
        await refused(
          DETECTIONS,
          row(DETECTIONS, 185, { null_fields }),
          'gogosense_detections_null_fields',
        );
      }
      const unstamped = await client.query(
        `SELECT id FROM "${schema}".${DETECTIONS}
          WHERE expires_at IS NULL AND NOT coalesce('expires_at' = ANY(null_fields), false)`,
      );
      expect(unstamped.rows).toEqual([{ id: id(181) }]);
      const carryingObservations = await client.query(
        `SELECT id FROM "${schema}".${DETECTIONS} WHERE matched = false AND (
           package_name IS NOT NULL OR url IS NOT NULL OR notification_text IS NOT NULL
           OR null_fields && ARRAY['package_name', 'url', 'notification_text']::text[]
         ) ORDER BY id`,
      );
      expect(carryingObservations.rows).toEqual([
        { id: id(182) },
        { id: id(183) },
      ]);
    });

    it('keeps a numeric-looking partner offer string out of an owned numeric receipt lookup', async () => {
      const liveReceipt = {
        user_id: member,
        user_id_kind: 'string',
        source: 'shop_detail_manual',
        expires_at: expiry,
        expires_at_kind: 'date',
      };
      await accepted(
        ACTIVATIONS,
        row(ACTIVATIONS, 137, {
          ...liveReceipt,
          provider_offer_id_text: '4400',
        }),
      );
      await accepted(
        ACTIVATIONS,
        row(ACTIVATIONS, 138, { ...liveReceipt, provider_offer_id: 4400 }),
      );
      await refused(
        ACTIVATIONS,
        row(ACTIVATIONS, 139, {
          ...liveReceipt,
          provider_offer_id_text: '4400',
          provider_offer_id: 4400,
        }),
        'gogosense_activations_provider_offer_id_kind',
      );
      const live = await client.query(
        `SELECT id FROM "${schema}".${ACTIVATIONS}
          WHERE user_id = $1 AND user_id_kind = 'string' AND source = 'shop_detail_manual'
            AND provider_offer_id = $2 AND expires_at > $3::timestamptz`,
        [member, 4400, observed.toISOString()],
      );
      expect(live.rows).toEqual([{ id: id(138) }]);
    });

    it.each([SETTINGS, ACTIVATIONS] as const)(
      'keeps undeclared fields in an object on %s',
      async (table) => {
        await accepted(table, row(table, 141, { extra: {} }));
        const constraint =
          table === SETTINGS
            ? 'gogosense_settings_extra_object'
            : 'gogosense_activations_extra_object';
        for (const invalid of ['[]', 'null', '"text"']) {
          await refused(
            table,
            row(table, 142, {
              user_id: member,
              user_id_kind: 'string',
              ...freshKey(table, 142),
              extra: invalid,
            }),
            constraint,
          );
        }
      },
    );

    it.each(SESSION_TIME_ZONES)(
      'preserves instant and timeline member scope in a %s SQL session',
      async (zone) => {
        await client.query("SELECT set_config('TimeZone', $1, true)", [zone]);
        const newer = new Date(observed.getTime() + 86_400_000);
        const owner = { user_id: member, user_id_kind: 'string' };
        await accepted(
          DETECTIONS,
          row(DETECTIONS, 154, {
            user_id: `${member}a`,
            observed_at: newer,
            expires_at: expiry,
          }),
        );
        await accepted(
          DETECTIONS,
          row(DETECTIONS, 153, {
            user_id: member.toUpperCase(),
            observed_at: newer,
            expires_at: expiry,
          }),
        );
        await accepted(
          DETECTIONS,
          row(DETECTIONS, 152, {
            expires_at: expiry,
            created_at: created,
            updated_at: updated,
          }),
        );
        await accepted(
          DETECTIONS,
          row(DETECTIONS, 151, {
            observed_at: newer,
            created_at: updated,
            updated_at: newer,
          }),
        );
        const { observed_at: _missing, ...undated } = row(DETECTIONS, 150);
        await accepted(DETECTIONS, undated);
        await accepted(
          ACTIVATIONS,
          row(ACTIVATIONS, 165, {
            ...owner,
            user_id: `${member}a`,
            created_at: newer,
          }),
        );
        await accepted(
          ACTIVATIONS,
          row(ACTIVATIONS, 164, {
            ...owner,
            user_id_kind: 'objectid',
            created_at: newer,
          }),
        );
        await accepted(
          ACTIVATIONS,
          row(ACTIVATIONS, 163, {
            ...owner,
            user_id: member.toUpperCase(),
            created_at: newer,
          }),
        );
        await accepted(
          ACTIVATIONS,
          row(ACTIVATIONS, 162, {
            ...owner,
            created_at: created,
            updated_at: updated,
          }),
        );
        await accepted(
          ACTIVATIONS,
          row(ACTIVATIONS, 161, {
            ...owner,
            expires_at: expiry,
            expires_at_kind: 'date',
            created_at: updated,
          }),
        );
        await accepted(ACTIVATIONS, row(ACTIVATIONS, 160, owner));
        for (const [table, filter, order, ids] of [
          [DETECTIONS, 'user_id = $1', 'observed_at', [151, 152, 150]],
          [
            ACTIVATIONS,
            "user_id = $1 AND user_id_kind = 'string'",
            'created_at',
            [161, 162, 160],
          ],
        ] as const) {
          const timeline = await client.query(
            `SELECT id FROM "${schema}".${table} WHERE ${filter} ORDER BY ${order} DESC NULLS LAST`,
            [member],
          );
          expect(timeline.rows).toEqual(ids.map((n) => ({ id: id(n) })));
        }
      },
    );

    it('scopes a live screenshot to its exact id, member and expiry boundary', async () => {
      const checkpoint = new Date(expiry.getTime() - 1);
      await accepted(
        SCREENSHOTS,
        row(SCREENSHOTS, 171, { user_id: member.toUpperCase() }),
      );
      await accepted(
        SCREENSHOTS,
        row(SCREENSHOTS, 172, { user_id: `${member}a` }),
      );
      await accepted(
        SCREENSHOTS,
        row(SCREENSHOTS, 173, { expires_at: checkpoint }),
      );
      await accepted(
        SCREENSHOTS,
        row(SCREENSHOTS, 174, { expires_at: observed }),
      );
      await accepted(SCREENSHOTS, row(SCREENSHOTS, 175));
      await accepted(SCREENSHOTS, row(SCREENSHOTS, 176));
      for (const n of [171, 172, 173, 174, 175]) {
        const found = await client.query(
          `SELECT id FROM "${schema}".${SCREENSHOTS}
           WHERE id = $1 AND user_id = $2 AND expires_at > $3::timestamptz`,
          [id(n), member, checkpoint.toISOString()],
        );
        expect(found.rows).toEqual(n === 175 ? [{ id: id(n) }] : []);
      }
    });
  });
});
