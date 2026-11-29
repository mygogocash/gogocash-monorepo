import type { Schema } from 'mongoose';
import type { PoolClient } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { NotificationCampaignSchema } from './schemas/notification-campaign.schema';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[notification campaigns schema] skipped: ${skipReason}`);
}

const COLUMN_TYPES = {
  id: 'text',
  name: 'text',
  market: 'text',
  status: 'text',
  copy: 'jsonb',
  audience: 'jsonb',
  channels: 'text[]',
  path: 'text',
  scheduled_at: 'timestamp with time zone',
  scheduled_at_is_null: 'boolean',
  scheduled_recipient_count: 'exact_decimal',
  schedule_actual_recipient_count: 'bigint',
  schedule_review_reason: 'text',
  schedule_lease_token: 'text',
  schedule_lease_expires_at: 'timestamp with time zone',
  schedule_lease_expires_at_is_null: 'boolean',
  schedule_attempts: 'bigint',
  send_token: 'text',
  send_started_at: 'timestamp with time zone',
  send_started_at_is_null: 'boolean',
  sent_at: 'timestamp with time zone',
  sent_at_is_null: 'boolean',
  cancelled_at: 'timestamp with time zone',
  cancelled_at_is_null: 'boolean',
  recipient_count: 'bigint',
  dispatched_count: 'bigint',
  sent_by: 'text',
  category: 'text',
  expires_at: 'timestamp with time zone',
  retracted_at: 'timestamp with time zone',
  retracted_at_is_null: 'boolean',
  retracted_by: 'text',
  retract_reason: 'text',
  created_by: 'text',
  updated_by: 'text',
  approved_by: 'text',
  approved_at: 'timestamp with time zone',
  approved_content_hash: 'text',
  send_back_note: 'text',
  send_back_by: 'text',
  send_back_at: 'timestamp with time zone',
  approval_required: 'boolean',
  audience_audit: 'jsonb',
  created_at: 'timestamp with time zone',
  updated_at: 'timestamp with time zone',
  version: 'integer',
} as const;

type Column = keyof typeof COLUMN_TYPES;
type Row = Partial<Record<Column, unknown>>;
type Answer = 'accepted' | { code?: string; constraint?: string };

const COLUMNS = Object.keys(COLUMN_TYPES) as Column[];
const BYTE_ORDER: readonly Column[] = [
  'id',
  'market',
  'status',
  'channels',
  'schedule_review_reason',
  'schedule_lease_token',
  'send_token',
  'sent_by',
  'category',
  'retracted_by',
  'created_by',
  'updated_by',
  'approved_by',
  'approved_content_hash',
  'send_back_by',
];
const MARKED_TIMES = [
  'scheduled_at',
  'schedule_lease_expires_at',
  'send_started_at',
  'sent_at',
  'cancelled_at',
  'retracted_at',
] as const;
const MAPPED_PATHS: Partial<Record<Column, string>> = {
  id: '_id',
  created_at: 'createdAt',
  updated_at: 'updatedAt',
  version: '__v',
  send_back_note: 'send_back.note',
  send_back_by: 'send_back.by',
  send_back_at: 'send_back.at',
};

function storedPaths(schema: Schema, prefix = ''): string[] {
  const paths: string[] = [];
  schema.eachPath((name, type) => {
    const nested = (type as { schema?: Schema }).schema;
    if (type.instance === 'Embedded' && nested) {
      paths.push(...storedPaths(nested, `${prefix}${name}.`));
    } else {
      paths.push(`${prefix}${name}`);
    }
  });
  return paths;
}

describe('notification campaign paths', () => {
  it('maps every stored Mongoose path and its version key exactly once', () => {
    expect(
      COLUMNS.filter((column) => !column.endsWith('_is_null'))
        .map((column) => MAPPED_PATHS[column] ?? column)
        .sort(),
    ).toEqual(
      [
        ...storedPaths(NotificationCampaignSchema),
        NotificationCampaignSchema.get('versionKey'),
      ].sort(),
    );
  });
});

const hexId = (n: number) => `64c0${n.toString(16).padStart(20, '0')}`;
const at = (hour: number) =>
  new Date(Date.UTC(2026, 10, 28, hour, 33, 21, 456)).toISOString();
const FULL_ID = hexId(10);
const NEXT_ID = hexId(11);
const FULL = {
  id: FULL_ID,
  name: '  Synthetic campaign  ',
  market: ' th ',
  status: 'quarantined',
  copy: {
    en: { title: 'Example', body: 'Example body', cta_label: 'Open' },
    th: { title: 'ตัวอย่าง', body: 'ข้อความทดสอบ', cta_label: 'เปิด' },
    vi: { title: 'Ví dụ', body: 'Nội dung mẫu' },
  },
  audience: {
    markets: ['TH'],
    countries: ['VN'],
    membership_tiers: ['gold', 'silver'],
  },
  channels: ['inbox', 'push', 'email'],
  path: '  /wallet  ',
  scheduled_at: at(17),
  scheduled_recipient_count: '101',
  schedule_actual_recipient_count: '102',
  schedule_review_reason: 'drift',
  schedule_lease_token: 'Lease-A',
  schedule_lease_expires_at: at(18),
  schedule_attempts: '3',
  send_token: 'Send-B',
  send_started_at: at(19),
  sent_at: at(20),
  cancelled_at: at(21),
  recipient_count: '103',
  dispatched_count: '104',
  sent_by: 'operator-send',
  category: 'promotional',
  expires_at: at(22),
  retracted_at: at(23),
  retracted_by: 'operator-retract',
  retract_reason: '  Synthetic reason  ',
  created_by: 'operator-create',
  updated_by: 'operator-update',
  approved_by: 'operator-approve',
  approved_at: at(16),
  approved_content_hash: 'CaseSensitiveHash',
  send_back_note: '  Synthetic note  ',
  send_back_by: 'operator-send-back',
  send_back_at: at(14),
  approval_required: true,
  audience_audit: {
    audience_count: 17,
    cross_check_count: 16,
    counts_match: false,
    by_market: [{ value: 'TH', count: 15 }],
    by_country: [{ value: 'VN', count: 14 }],
    by_membership_tier: [{ value: 'gold', count: 13 }],
    audited_at: at(15),
  },
  created_at: at(12),
  updated_at: at(13),
  version: 7,
} satisfies Row;

const EMPTY_ROW = Object.fromEntries(COLUMNS.map((column) => [column, null]));
const UTC_INSTANT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
const SELECT_COLUMNS = COLUMNS.map((column) => {
  switch (COLUMN_TYPES[column]) {
    case 'timestamp with time zone':
      return `to_char(${column} AT TIME ZONE 'UTC', '${UTC_INSTANT}') AS ${column}`;
    case 'exact_decimal':
    case 'bigint':
      return `${column}::text AS ${column}`;
    default:
      return column;
  }
}).join(', ');
const COUNTERS = [
  'scheduled_recipient_count',
  'schedule_actual_recipient_count',
  'schedule_attempts',
  'recipient_count',
  'dispatched_count',
] as const;

describeLive('notification_campaigns on PostgreSQL (#6415 Part 7a)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let client: PoolClient;
  let schema: string;
  let table: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('campaigns');
    table = `"${schema}".notification_campaigns`;
    const pool = server.newPool(2);
    await applyAllMigrations(pool, schema);
    client = await pool.connect();
  });

  afterAll(async () => {
    client?.release();
    await server?.stop();
  });

  beforeEach(async () => {
    await client.query('BEGIN');
  });

  afterEach(async () => {
    await client?.query('ROLLBACK');
  });

  async function stored(expected: Row[]): Promise<void> {
    const { rows, rowCount } = await client.query(
      `SELECT ${SELECT_COLUMNS} FROM ${table} ORDER BY id`,
    );
    expect(rows).toStrictEqual(
      expected.map((row) => ({ ...EMPTY_ROW, ...row })),
    );
    expect(rowCount).toBe(expected.length);
  }

  async function insert(row: Row): Promise<Answer> {
    const columns = Object.keys(row) as Column[];
    const values = columns.map((column) =>
      COLUMN_TYPES[column] === 'jsonb'
        ? JSON.stringify(row[column])
        : row[column],
    );
    const placeholders = columns.map((column, i) =>
      COLUMN_TYPES[column] === 'timestamp with time zone'
        ? `$${i + 1}::timestamptz`
        : `$${i + 1}`,
    );
    await client.query('SAVEPOINT campaign_insert');
    try {
      await client.query(
        `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders.join(', ')})`,
        values,
      );
      return 'accepted';
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT campaign_insert');
      const { code, constraint } = error as {
        code?: string;
        constraint?: string;
      };
      return { code, constraint };
    } finally {
      await client.query('RELEASE SAVEPOINT campaign_insert');
    }
  }

  async function accepted(row: Row, earlier: Row[] = []): Promise<void> {
    expect(await insert(row)).toBe('accepted');
    await stored([...earlier, row]);
  }

  async function refused(row: Row, answer: Answer): Promise<void> {
    await accepted(FULL);
    expect(await insert(row)).toStrictEqual(answer);
    await stored([FULL]);
  }

  it('pins the type, collation, nullability and lack of a default for every column', async () => {
    await client.query(`SELECT set_config('search_path', $1, true)`, [schema]);
    const { rows } = await client.query(
      `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
              c.collname AS collation, a.attnotnull AS not_null,
              pg_get_expr(d.adbin, d.adrelid) AS default_expr
         FROM pg_attribute a
         LEFT JOIN pg_collation c ON c.oid = a.attcollation
         LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attname COLLATE "C"`,
      [table],
    );
    expect(rows).toStrictEqual(
      [...COLUMNS].sort().map((name) => ({
        name,
        type: COLUMN_TYPES[name],
        collation: BYTE_ORDER.includes(name)
          ? 'C'
          : COLUMN_TYPES[name] === 'text'
            ? 'default'
            : null,
        not_null: name === 'id',
        default_expr: null,
      })),
    );
  });

  it('pins the primary key and the two non-unique campaign indexes by ordered keys', async () => {
    const { rows } = await client.query(
      `SELECT replace(pg_get_indexdef(indexrelid), $2, '') AS definition
         FROM pg_index WHERE indrelid = $1::regclass
        ORDER BY indexrelid::regclass::text COLLATE "C"`,
      [table, `${schema}.`],
    );
    expect(rows.map(({ definition }) => definition)).toStrictEqual([
      'CREATE INDEX notification_campaigns_market_recent ON notification_campaigns USING btree (market, created_at DESC NULLS LAST)',
      'CREATE UNIQUE INDEX notification_campaigns_pkey ON notification_campaigns USING btree (id)',
      'CREATE INDEX notification_campaigns_schedule_due ON notification_campaigns USING btree (status, scheduled_at, schedule_lease_expires_at)',
    ]);
  });

  it.each(['UTC', 'Asia/Bangkok'])(
    'round-trips every column and missing optional field with session TimeZone %s',
    async (zone) => {
      await client.query(`SELECT set_config('TimeZone', $1, true)`, [zone]);
      await accepted(FULL);
      await accepted({ id: NEXT_ID }, [FULL]);
    },
  );

  it('distinguishes omitted fields from explicit null times, empty values and version zero', async () => {
    const sparse = { id: FULL_ID };
    await accepted(sparse);
    await accepted(
      {
        id: NEXT_ID,
        channels: [],
        copy: {},
        audience: {},
        version: 0,
        ...Object.fromEntries(
          MARKED_TIMES.map((time) => [`${time}_is_null`, true]),
        ),
      },
      [sparse],
    );
  });

  it('orders exact market rows newest first, with missing creation time last', async () => {
    const byMarket = [
      { id: hexId(1), market: 'TH', created_at: at(1) },
      { id: hexId(2), market: 'TH' },
      { id: hexId(3), market: 'TH', created_at: at(2) },
      { id: hexId(4), market: 'th', created_at: at(3) },
      { id: hexId(5), market: 'THX', created_at: at(4) },
    ];
    for (const [i, row] of byMarket.entries()) {
      await accepted(row, byMarket.slice(0, i));
    }
    const { rows } = await client.query(
      `SELECT id FROM ${table} WHERE market = $1 ORDER BY created_at DESC NULLS LAST`,
      ['TH'],
    );
    expect(rows).toStrictEqual([
      { id: hexId(3) },
      { id: hexId(1) },
      { id: hexId(2) },
    ]);
  });

  it('keeps absent, stored-null, due and live lease expiries distinct', async () => {
    const states = [
      { id: hexId(1), status: 'scheduled', scheduled_at: at(4) },
      {
        id: hexId(2),
        status: 'scheduled',
        scheduled_at: at(4),
        schedule_lease_expires_at_is_null: true,
      },
      {
        id: hexId(3),
        status: 'scheduled',
        scheduled_at: at(5),
        schedule_lease_expires_at: at(5),
      },
      {
        id: hexId(4),
        status: 'scheduled',
        scheduled_at: at(5),
        schedule_lease_expires_at: at(6),
      },
      { id: hexId(5), status: 'scheduled', scheduled_at: at(6) },
      { id: hexId(6), status: 'Scheduled', scheduled_at: at(4) },
      { id: hexId(7), status: 'scheduled-extra', scheduled_at: at(4) },
    ];
    for (const [i, row] of states.entries()) {
      await accepted(row, states.slice(0, i));
    }
    const { rows } = await client.query(
      `SELECT id FROM ${table}
        WHERE status = 'scheduled' AND scheduled_at <= $1::timestamptz
          AND (schedule_lease_expires_at <= $1::timestamptz
           OR (schedule_lease_expires_at IS NULL AND schedule_lease_expires_at_is_null IS NULL))
        ORDER BY id`,
      [at(5)],
    );
    expect(rows).toStrictEqual([{ id: hexId(1) }, { id: hexId(3) }]);
  });

  it('accepts the legacy blank status and text beyond the save DTOs', async () => {
    await accepted(FULL);
    await accepted(
      {
        ...FULL,
        id: NEXT_ID,
        status: '',
        name: 'n'.repeat(121),
        path: `/${'p'.repeat(512)}`,
        retract_reason: 'r'.repeat(201),
        send_back_note: 's'.repeat(201),
      },
      [FULL],
    );
  });

  it.each(['push', 'email', 'inbox'])('accepts channel %s', async (channel) => {
    await accepted({ id: FULL_ID, channels: [channel] });
  });

  it.each(['service', 'promotional'])(
    'accepts category %s',
    async (category) => {
      await accepted({ id: FULL_ID, category });
    },
  );

  it('accepts zero in all five counters', async () => {
    await accepted({
      id: FULL_ID,
      ...Object.fromEntries(COUNTERS.map((column) => [column, '0'])),
    });
  });

  it.each(['9223372036854776000', '10000000000000000000'])(
    'round-trips scheduled recipient count %s past bigint',
    async (count) => {
      await accepted({ id: FULL_ID, scheduled_recipient_count: count });
    },
  );

  it('refuses a duplicate ObjectId by primary key', async () => {
    await refused(
      { ...FULL, market: 'VN' },
      {
        code: '23505',
        constraint: 'notification_campaigns_pkey',
      },
    );
  });

  it('refuses a missing ObjectId', async () => {
    await refused({ name: 'no id' }, { code: '23502', constraint: undefined });
  });

  it.each([
    ['23 hex characters', 'a'.repeat(23)],
    ['25 hex characters', 'a'.repeat(25)],
    ['non-hex', `g${'a'.repeat(23)}`],
    ['uppercase', 'A'.repeat(24)],
    ['padding', ` ${NEXT_ID} `],
    ['leading extra text', `x${NEXT_ID}`],
    ['trailing extra text', `${NEXT_ID}x`],
  ])('refuses an ObjectId with %s', async (_name, id) => {
    await refused(
      { id },
      { code: '23514', constraint: 'notification_campaigns_id_objectid' },
    );
  });

  it.each(['Push', 'pus', 'push-extra', null])(
    'refuses invalid channel element %s in a mixed array',
    async (channel) => {
      await refused(
        { id: NEXT_ID, channels: ['inbox', channel] },
        {
          code: '23514',
          constraint: 'notification_campaigns_channels_valid',
        },
      );
    },
  );

  it.each(['Service', 'serv', 'service-extra', 'Promotional', 'promotion'])(
    'refuses invalid category %s',
    async (category) => {
      await refused(
        { id: NEXT_ID, category },
        {
          code: '23514',
          constraint: 'notification_campaigns_category_valid',
        },
      );
    },
  );

  it.each(COUNTERS)('refuses negative %s', async (column) => {
    await refused(
      { id: NEXT_ID, [column]: '-1' },
      {
        code: '23514',
        constraint: `notification_campaigns_${column}_min`,
      },
    );
  });

  it('refuses a fractional scheduled recipient count', async () => {
    await refused(
      { id: NEXT_ID, scheduled_recipient_count: '1.5' },
      {
        code: '23514',
        constraint: 'notification_campaigns_scheduled_recipient_count_whole',
      },
    );
  });

  it.each(['NaN', 'Infinity', '-Infinity'])(
    'refuses a scheduled recipient count of %s at the exact-decimal domain',
    async (scheduled_recipient_count) => {
      await refused(
        { id: NEXT_ID, scheduled_recipient_count },
        {
          code: '23514',
          constraint: 'exact_decimal_finite',
        },
      );
    },
  );

  describe.each(MARKED_TIMES)('%s stored-null marker', (column) => {
    const marker = `${column}_is_null`;
    const answer = {
      code: '23514',
      constraint: `notification_campaigns_${column}_null_marker`,
    };

    it('refuses a false marker', async () => {
      await refused({ id: NEXT_ID, [marker]: false }, answer);
    });

    it('refuses a stored-null marker together with a timestamp', async () => {
      await refused({ id: NEXT_ID, [marker]: true, [column]: at(13) }, answer);
    });
  });
});
