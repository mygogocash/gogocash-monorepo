import type { Schema } from 'mongoose';
import type { Pool, PoolClient } from 'pg';

import { GoGoPassBillingEventSchema } from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import { GoGoPassEnrollmentPermitSchema } from 'src/customer-billing/schemas/gogopass-enrollment-permit.schema';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { SESSION_TIME_ZONES } from 'src/test-support/session-time-zone';

import { applyAllMigrations } from './money-core.testing';

const EVENTS = 'gogopass_billing_events';
const PERMITS = 'gogopass_enrollment_permits';
type Table = typeof EVENTS | typeof PERMITS;
type Row = Record<string, unknown>;

// The second element is PostgreSQL format_type, with C for exact-text comparisons.
type Column = readonly [name: string, type: string, collation?: 'C'];
const COLUMNS: Record<Table, readonly Column[]> = {
  [EVENTS]: [
    ['id', 'text', 'C'],
    ['provider', 'text', 'C'],
    ['verification', 'text', 'C'],
    ['event_id', 'text', 'C'],
    ['provider_event_type', 'text', 'C'],
    ['event_type', 'text', 'C'],
    ['store', 'text', 'C'],
    ['store_transaction_id', 'text', 'C'],
    ['original_transaction_id', 'text', 'C'],
    ['product_id', 'text', 'C'],
    ['new_product_id', 'text', 'C'],
    ['period_type', 'text', 'C'],
    ['environment', 'text', 'C'],
    ['price_minor', 'exact_decimal'],
    ['currency', 'text', 'C'],
    ['reason', 'text', 'C'],
    ['is_family_share', 'boolean'],
    ['purchased_at', 'timestamp with time zone'],
    ['expires_at', 'timestamp with time zone'],
    ['observed_at', 'timestamp with time zone'],
    ['received_at', 'timestamp with time zone'],
    ['app_user_id', 'text', 'C'],
    ['user_id', 'text', 'C'],
    ['created_at', 'timestamp with time zone'],
    ['version', 'integer'],
    ['user_id_is_null', 'boolean'],
    ['price_minor_is_null', 'boolean'],
    ['environment_is_null', 'boolean'],
    ['purchased_at_is_null', 'boolean'],
  ],
  [PERMITS]: [
    ['id', 'text', 'C'],
    ['slot', 'exact_decimal'],
    ['status', 'text', 'C'],
    ['user_id', 'text', 'C'],
    ['user_id_kind', 'text', 'C'],
    ['app_user_id', 'text', 'C'],
    ['app_user_id_number', 'exact_decimal'],
    ['reserved_until', 'timestamp with time zone'],
    ['reservation_attempt_id', 'text', 'C'],
    ['activated_at', 'timestamp with time zone'],
    ['purchase_started_at', 'timestamp with time zone'],
    ['provider_inactive_observations', 'exact_decimal'],
    ['last_provider_inactive_at', 'timestamp with time zone'],
    ['last_provider_inactive_at_is_null', 'boolean'],
    ['last_provider_status', 'text', 'C'],
    ['reconciliation_history', 'jsonb'],
    ['created_at', 'timestamp with time zone'],
    ['updated_at', 'timestamp with time zone'],
    ['version', 'integer'],
    ['extra_fields', 'jsonb'],
  ],
};
const SCHEMAS: Record<Table, Schema> = {
  [EVENTS]: GoGoPassBillingEventSchema,
  [PERMITS]: GoGoPassEnrollmentPermitSchema,
};
const SHARED_PATHS = { _id: 'id', __v: 'version', createdAt: 'created_at' };
const PATHS: Record<Table, Record<string, string>> = {
  [EVENTS]: {
    ...SHARED_PATHS,
    provider: 'provider',
    verification: 'verification',
    event_id: 'event_id',
    provider_event_type: 'provider_event_type',
    event_type: 'event_type',
    store: 'store',
    store_transaction_id: 'store_transaction_id',
    original_transaction_id: 'original_transaction_id',
    product_id: 'product_id',
    new_product_id: 'new_product_id',
    period_type: 'period_type',
    environment: 'environment',
    price_minor: 'price_minor',
    currency: 'currency',
    reason: 'reason',
    is_family_share: 'is_family_share',
    purchased_at: 'purchased_at',
    expires_at: 'expires_at',
    observed_at: 'observed_at',
    received_at: 'received_at',
    app_user_id: 'app_user_id',
    user_id: 'user_id',
  },
  [PERMITS]: {
    ...SHARED_PATHS,
    updatedAt: 'updated_at',
    slot: 'slot',
    status: 'status',
    user_id: 'user_id',
    app_user_id: 'app_user_id',
    reserved_until: 'reserved_until',
    reservation_attempt_id: 'reservation_attempt_id',
    activated_at: 'activated_at',
    purchase_started_at: 'purchase_started_at',
    provider_inactive_observations: 'provider_inactive_observations',
    last_provider_inactive_at: 'last_provider_inactive_at',
    last_provider_status: 'last_provider_status',
    reconciliation_history: 'reconciliation_history',
  },
};
const TABLES = [EVENTS, PERMITS] as const;
const REQUIRED_COLUMNS: Record<Table, readonly string[]> = {
  [EVENTS]: ['id', 'event_id'],
  [PERMITS]: ['id'],
};

describe('GoGoPass MongoDB schema coverage', () => {
  it.each(TABLES)('maps every path of %s to exactly one column', (table) => {
    const schema = SCHEMAS[table];
    const paths = new Set<string>([schema.get('versionKey') as string]);
    schema.eachPath((name) => paths.add(name));
    expect(Object.keys(PATHS[table]).sort()).toEqual([...paths].sort());
    const mapped = Object.values(PATHS[table]);
    expect(new Set(mapped).size).toBe(mapped.length);
    expect(COLUMNS[table].map(([name]) => name)).toEqual(
      expect.arrayContaining(mapped),
    );
    expect(schema.get('autoIndex')).toBe(false);
  });

  it('pins the API setters, ledger immutability, and permit defaults', () => {
    for (const [field, max] of [
      ['event_id', 255],
      ['provider_event_type', 128],
      ['store_transaction_id', 262],
      ['original_transaction_id', 255],
      ['product_id', 255],
      ['new_product_id', 255],
      ['app_user_id', 255],
    ] as const) {
      expect(GoGoPassBillingEventSchema.path(field).options).toMatchObject({
        trim: true,
        maxlength: max,
      });
    }
    const immutable = Object.keys(PATHS[EVENTS]).filter(
      (field) => GoGoPassBillingEventSchema.path(field)?.options.immutable,
    );
    expect(immutable.sort()).toEqual(
      Object.keys(PATHS[EVENTS])
        .filter(
          (field) => !['_id', '__v', 'app_user_id', 'user_id'].includes(field),
        )
        .sort(),
    );
    for (const field of ['app_user_id', 'reservation_attempt_id']) {
      expect(GoGoPassEnrollmentPermitSchema.path(field).options).toMatchObject({
        trim: true,
        lowercase: true,
      });
    }
    expect(GoGoPassEnrollmentPermitSchema.path('status').options.default).toBe(
      'available',
    );
    expect(
      GoGoPassEnrollmentPermitSchema.path('reconciliation_history').options
        .default,
    ).toEqual([]);
  });
});

const id = (n: number) => n.toString(16).padStart(24, '0');
const OWNER = 'abcdef000000000000000001';
const OTHER_OWNER = 'abcdef000000000000000002';
const UTC_TEXT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
const date = (day: number) =>
  new Date(`2026-11-${day}T05:13:24.357+07:00`).toISOString();

const EVENT = {
  id: id(2),
  provider: 'revenuecat',
  verification: 'reported',
  event_id: 'Event-2',
  provider_event_type: 'INITIAL_PURCHASE',
  event_type: 'initial',
  store: 'app_store',
  store_transaction_id: 'Transaction-2',
  original_transaction_id: 'original-2',
  product_id: 'monthly',
  new_product_id: 'yearly',
  period_type: 'intro',
  environment: 'sandbox',
  price_minor: '-9007199254740991',
  currency: 'THB',
  reason: 'customer_support',
  is_family_share: true,
  purchased_at: date(10),
  expires_at: date(11),
  observed_at: date(12),
  received_at: date(13),
  app_user_id: 'ledger-app-id',
  user_id: OWNER,
  created_at: date(14),
  version: 7,
};

const HISTORY = [
  {
    action: 'released_after_provider_inactive',
    at: date(20),
    eligible_after: date(19),
    inactive_observations: 12,
    provider_status: 'expired',
  },
  { action: 'released_on_account_purge', at: date(21) },
  { action: 'look', n: 4 },
];

// The PDPA contract keeps undeclared fields including an own __proto__ key.
const EXTRA_FIELDS = {
  label: 'synthetic permit',
  at: date(22),
  refs: [{ $oid: OTHER_OWNER }, 'legacy-text'],
  nested: { ref: { $oid: OWNER }, when: date(23), note: null },
  meta: { ['__proto__']: { own: true } },
};
const PERMIT = {
  id: id(2),
  slot: '2',
  status: 'purchase_started',
  user_id: OWNER,
  user_id_kind: 'objectid',
  app_user_id: 'Permit-App',
  reserved_until: date(15),
  reservation_attempt_id: 'attempt-key',
  activated_at: date(16),
  purchase_started_at: date(17),
  provider_inactive_observations: '29',
  last_provider_inactive_at: date(18),
  last_provider_status: 'expired',
  reconciliation_history: HISTORY,
  extra_fields: EXTRA_FIELDS,
  created_at: date(24),
  updated_at: date(25),
  version: 9,
};
const decoys: Record<Table, Row> = {
  [EVENTS]: {
    ...EVENT,
    id: id(1),
    event_id: 'another-event',
    store_transaction_id: 'another-transaction',
    observed_at: date(26),
    price_minor: '9007199254740991',
    user_id: OTHER_OWNER,
  },
  [PERMITS]: {
    ...PERMIT,
    id: id(1),
    slot: '1',
    status: 'reserved',
    user_id: OTHER_OWNER,
    app_user_id: 'another-app',
    purchase_started_at: date(27),
  },
};
const fixtures: Record<Table, Row> = { [EVENTS]: EVENT, [PERMITS]: PERMIT };

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null)
  console.warn(`[GoGoPass schema] skipped: ${skipReason}`);

describeLive(
  'GoGoPass billing and permit schema on PostgreSQL (#6419 Part 4a)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let client: PoolClient;
    let expected: Record<Table, Row[]>;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('gogopassbilling');
      pool = server.newPool(1);
      await applyAllMigrations(pool, schema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    beforeEach(async () => {
      client = await pool.connect();
      await client.query('BEGIN');
      await client.query("SELECT set_config('search_path', $1, true)", [
        schema,
      ]);
      expected = { [EVENTS]: [], [PERMITS]: [] };
    });

    afterEach(async () => {
      try {
        await client?.query('ROLLBACK');
      } finally {
        client?.release();
      }
    });

    function sqlValue(
      table: Table,
      name: string,
      index: number,
      value: unknown,
    ) {
      const type = COLUMNS[table].find(([column]) => column === name)?.[1];
      const parameter = `$${index + 1}`;
      if (type === 'jsonb')
        return [`${parameter}::jsonb`, JSON.stringify(value)];
      if (type === 'timestamp with time zone') {
        return [`${parameter}::timestamptz`, value];
      }
      return [parameter, value];
    }

    async function outcome(sql: string, values: unknown[]) {
      await client.query('SAVEPOINT gogopass_write');
      try {
        await client.query(sql, values);
        return 'accepted';
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT gogopass_write');
        const { code, constraint } = error as {
          code?: string;
          constraint?: string;
        };
        return { code, constraint };
      } finally {
        await client.query('RELEASE SAVEPOINT gogopass_write');
      }
    }

    function insert(table: Table, row: Row) {
      const entries = Object.entries(row);
      const parameters = entries.map(([name, value], i) =>
        sqlValue(table, name, i, value),
      );
      return outcome(
        `INSERT INTO ${table} (${entries.map(([name]) => name).join(', ')})
       VALUES (${parameters.map(([param]) => param).join(', ')})`,
        parameters.map(([, value]) => value),
      );
    }

    async function assertRows(table: Table) {
      const fields = COLUMNS[table].map(([name, type]) => {
        if (type === 'timestamp with time zone') {
          return `to_char(${name} AT TIME ZONE 'UTC', '${UTC_TEXT}') AS ${name}`;
        }
        if (type === 'exact_decimal') return `${name}::text AS ${name}`;
        return name;
      });
      if (table === PERMITS) {
        fields.push('jsonb_typeof(reconciliation_history) AS history_type');
      }
      const rows = expected[table];
      const actual = await client.query(
        `SELECT ${fields.join(', ')} FROM ${table} ORDER BY id`,
      );
      expect(actual.rowCount).toBe(rows.length);
      expect(actual.rows).toStrictEqual(
        rows.map((row) => {
          const result = Object.fromEntries(
            COLUMNS[table].map(([name]) => [name, row[name] ?? null]),
          );
          if (table === PERMITS) {
            const history = row.reconciliation_history;
            result.history_type =
              history === undefined
                ? null
                : history === null
                  ? 'null'
                  : 'array';
          }
          return result;
        }),
      );
    }

    async function accepted(table: Table, row: Row) {
      expect(await insert(table, row)).toBe('accepted');
      expected[table].push(row);
      expected[table].sort((a, b) => String(a.id).localeCompare(String(b.id)));
      await assertRows(table);
    }

    async function refused(
      table: Table,
      row: Row,
      code: string,
      constraint?: string,
    ) {
      await assertRows(table);
      expect(await insert(table, row)).toStrictEqual({ code, constraint });
      await assertRows(table);
    }

    it.each(TABLES)(
      'pins every column, collation, required field and default on %s',
      async (table) => {
        const { rows } = await client.query(
          `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
              CASE WHEN c.collname <> 'default' THEN c.collname END AS collation,
              a.attnotnull AS required, pg_get_expr(d.adbin, d.adrelid) AS default
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         LEFT JOIN pg_collation c ON c.oid = a.attcollation
         LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE n.nspname = $1 AND t.relname = $2 AND a.attnum > 0
          AND NOT a.attisdropped
        ORDER BY a.attnum`,
          [schema, table],
        );
        expect(rows).toStrictEqual(
          COLUMNS[table].map(([name, type, collation]) => ({
            name,
            type,
            collation: collation ?? null,
            required: REQUIRED_COLUMNS[table].includes(name),
            default: null,
          })),
        );
      },
    );

    it.each(SESSION_TIME_ZONES)(
      'round-trips every column and the Mixed history in %s',
      async (zone) => {
        await client.query("SELECT set_config('TimeZone', $1, true)", [zone]);
        await accepted(EVENTS, decoys[EVENTS]);
        await accepted(EVENTS, EVENT);
        await accepted(EVENTS, {
          id: id(3),
          event_id: 'sparse-event',
          price_minor: '12.5',
          event_type: 'INITIAL',
          environment: 'Production',
        });
        await accepted(PERMITS, decoys[PERMITS]);
        await accepted(PERMITS, PERMIT);
        await accepted(PERMITS, {
          id: id(3),
          slot: '101',
          status: 'activated',
        });
        await accepted(PERMITS, { id: id(4), extra_fields: EXTRA_FIELDS });
        await accepted(PERMITS, {
          id: id(5),
          slot: '102',
          reconciliation_history: [],
        });
        await accepted(PERMITS, {
          id: id(6),
          slot: '103',
          reconciliation_history: null,
        });
      },
    );

    it('preserves raw text without trim, lowercase or maxlength and leaves ledger immutability to the writer', async () => {
      await accepted(EVENTS, decoys[EVENTS]);
      const raw = {
        ...EVENT,
        event_id: ' E'.repeat(130),
        provider_event_type: ' P'.repeat(70),
        store_transaction_id: ' T'.repeat(135),
        original_transaction_id: ' O'.repeat(130),
        product_id: ' M'.repeat(130),
        new_product_id: ' Y'.repeat(130),
        app_user_id: ' A'.repeat(130),
      };
      await accepted(EVENTS, raw);
      expect(
        await outcome(`UPDATE ${EVENTS} SET product_id = $1 WHERE id = $2`, [
          'changed via SQL',
          raw.id,
        ]),
      ).toBe('accepted');
      expected[EVENTS][1] = { ...raw, product_id: 'changed via SQL' };
      await assertRows(EVENTS);
      await accepted(PERMITS, decoys[PERMITS]);
      await accepted(PERMITS, {
        ...PERMIT,
        app_user_id: ' Mixed Case App ',
        reservation_attempt_id: ' Mixed Case Attempt ',
      });
    });

    it('preserves stored null beside missing values and refuses contradictory markers', async () => {
      await accepted(EVENTS, decoys[EVENTS]);
      await accepted(EVENTS, { id: id(2), event_id: 'missing-fields' });
      const hasNulls = {
        id: id(3),
        event_id: 'explicit-nulls',
        user_id_is_null: true,
        price_minor_is_null: true,
        environment_is_null: true,
        purchased_at_is_null: true,
      };
      await accepted(EVENTS, hasNulls);
      for (const field of [
        'user_id',
        'price_minor',
        'environment',
        'purchased_at',
      ] as const) {
        await refused(
          EVENTS,
          { ...EVENT, id: id(4), [`${field}_is_null`]: true },
          '23514',
          'gogopass_billing_null_fields',
        );
        await refused(
          EVENTS,
          { id: id(4), event_id: 'false-marker', [`${field}_is_null`]: false },
          '23514',
          'gogopass_billing_null_fields',
        );
      }

      await accepted(PERMITS, decoys[PERMITS]);
      await accepted(PERMITS, { id: id(2), slot: '2' });
      await accepted(PERMITS, {
        id: id(3),
        slot: '3',
        user_id_kind: 'null',
        last_provider_inactive_at_is_null: true,
      });
      await refused(
        PERMITS,
        { ...PERMIT, id: id(4), last_provider_inactive_at_is_null: true },
        '23514',
        'gogopass_permit_last_inactive_null',
      );
      await refused(
        PERMITS,
        { id: id(4), slot: '4', last_provider_inactive_at_is_null: false },
        '23514',
        'gogopass_permit_last_inactive_null',
      );
    });

    it.each(TABLES)(
      'accepts exact ObjectIds and refuses malformed, duplicate and missing ids on %s',
      async (table) => {
        const valid = 'abcdef000000000000000090';
        await accepted(table, decoys[table]);
        await accepted(table, { ...fixtures[table], id: valid });
        for (const malformed of [
          'not-hex',
          valid.slice(1),
          valid + '0',
          valid.toUpperCase(),
          ` ${valid}`,
          `${valid} `,
          `x${valid}x`,
        ]) {
          await refused(
            table,
            { ...fixtures[table], id: malformed },
            '23514',
            table === EVENTS
              ? 'gogopass_billing_id_objectid'
              : 'gogopass_permit_id_objectid',
          );
        }
        const twin =
          table === EVENTS
            ? { id: valid, event_id: 'different-event' }
            : { id: valid, slot: '3' };
        await refused(table, twin, '23505', `${table}_pkey`);
        await refused(table, { ...twin, id: null }, '23502');
        await accepted(table, { ...twin, id: id(3) });
      },
    );

    it('requires the event identifier and checks only closed billing value sets', async () => {
      await accepted(EVENTS, decoys[EVENTS]);
      await accepted(EVENTS, EVENT);
      await refused(EVENTS, { id: id(3) }, '23502');

      for (const [i, period] of [
        'trial',
        'intro',
        'normal',
        'promotional',
        'prepaid',
      ].entries()) {
        await accepted(EVENTS, {
          id: id(10 + i),
          event_id: `period-${i}`,
          period_type: period,
        });
      }
      for (const [field, value] of [
        ['provider', 'not-revenuecat'],
        ['provider', 'RevenueCat'],
        ['verification', 'verified'],
        ['verification', 'Reported'],
        ['period_type', 'bonus'],
        ['period_type', 'Trial'],
      ]) {
        await refused(
          EVENTS,
          { ...EVENT, id: id(3), [field]: value },
          '23514',
          `gogopass_billing_${field}_check`,
        );
      }
    });

    it.each([
      ['store', 32, 'a0_', ['A', 'a!', '!a', ' a', 'a ', 'a\n']],
      ['reason', 64, 'z9_', ['Z', 'z!', '!z', ' z', 'z ', 'z\n']],
      [
        'currency',
        3,
        'AZT',
        ['thb', 'AB', 'ABCD', 'A0B', ' THB', 'THB ', 'THB\n'],
      ],
    ] as const)(
      'pins both length and alphabet of %s',
      async (field, limit, sample, shapes) => {
        await accepted(EVENTS, decoys[EVENTS]);
        const max = sample.repeat(limit).slice(0, limit);
        const acceptedField = { ...EVENT, [field]: max };
        await accepted(EVENTS, acceptedField);
        if (field !== 'currency') {
          await accepted(EVENTS, {
            id: id(3),
            event_id: 'one-character-key',
            [field]: sample[0],
          });
        }
        for (const value of ['', max + sample[0], ...shapes]) {
          await refused(
            EVENTS,
            { ...acceptedField, id: id(4), [field]: value },
            '23514',
            `gogopass_billing_${field}_check`,
          );
        }
      },
    );

    it('requires the ObjectId shape for a ledger link', async () => {
      await accepted(EVENTS, decoys[EVENTS]);
      await accepted(EVENTS, EVENT);
      for (const user_id of [
        'free-text',
        OWNER.slice(1),
        OWNER.toUpperCase(),
        OWNER + '0',
        ` ${OWNER}`,
        `${OWNER} `,
      ]) {
        await refused(
          EVENTS,
          { ...EVENT, id: id(3), user_id },
          '23514',
          'gogopass_billing_user_id_objectid',
        );
      }
    });

    it('pins all permit statuses, a lower slot bound and flexible JSON history', async () => {
      await accepted(PERMITS, decoys[PERMITS]);
      for (const [i, status] of [
        'available',
        'reserved',
        'purchase_started',
        'activated',
      ].entries()) {
        await accepted(PERMITS, { id: id(i + 2), slot: String(i + 2), status });
      }
      const twin = { id: id(6), slot: '101', status: 'activated' };
      await accepted(PERMITS, twin);
      for (const row of [
        { slot: '0', code: 'slot_min' },
        { slot: '0.999', code: 'slot_min' },
        { status: 'Activated', code: 'status_check' },
        { status: 'retired', code: 'status_check' },
        { reconciliation_history: {}, code: 'history_array' },
        { reconciliation_history: 'history', code: 'history_array' },
        { extra_fields: [], code: 'extra_object' },
        { extra_fields: 'fields', code: 'extra_object' },
      ]) {
        const { code, ...fields } = row;
        await refused(
          PERMITS,
          { ...twin, id: id(7), slot: '102', ...fields },
          '23514',
          `gogopass_permit_${code}`,
        );
      }
      await accepted(PERMITS, {
        id: id(7),
        slot: '104',
        provider_inactive_observations: '9999999999999999999',
      });
    });

    it('refuses each inconsistent permit link kind and validates only ObjectId text', async () => {
      await accepted(PERMITS, decoys[PERMITS]);
      await accepted(PERMITS, PERMIT);
      const twin = { id: id(3), slot: '3' };
      await accepted(PERMITS, {
        ...twin,
        user_id: 'free-text',
        user_id_kind: 'string',
      });
      await accepted(PERMITS, { id: id(4), slot: '4', user_id_kind: 'null' });
      for (const fields of [
        { user_id: OWNER, user_id_kind: null },
        { user_id: null, user_id_kind: 'objectid' },
        { user_id: null, user_id_kind: 'string' },
        { user_id: OWNER, user_id_kind: 'null' },
        { user_id: null, user_id_kind: 'other' },
        { user_id: OWNER, user_id_kind: 'other' },
      ]) {
        await refused(
          PERMITS,
          { id: id(5), slot: '5', ...fields },
          '23514',
          'gogopass_permit_user_id_kind',
        );
      }
      for (const user_id of [
        'bad',
        OWNER.toUpperCase(),
        OWNER.slice(1),
        OWNER + '0',
        ` ${OWNER}`,
        `${OWNER} `,
      ]) {
        await refused(
          PERMITS,
          { id: id(5), slot: '5', user_id, user_id_kind: 'objectid' },
          '23514',
          'gogopass_permit_user_id_objectid',
        );
      }
    });

    it('checks finite decimals without rounding fractional or signed amounts', async () => {
      await accepted(EVENTS, decoys[EVENTS]);
      await accepted(EVENTS, { ...EVENT, price_minor: '12.5' });
      await accepted(PERMITS, decoys[PERMITS]);
      for (const value of ['NaN', 'Infinity', '-Infinity']) {
        await refused(
          EVENTS,
          { ...EVENT, id: id(3), price_minor: value },
          '23514',
          'exact_decimal_finite',
        );
        for (const column of [
          'slot',
          'provider_inactive_observations',
          'app_user_id_number',
        ]) {
          await refused(
            PERMITS,
            { id: id(2), slot: '2', [column]: value },
            '23514',
            'exact_decimal_finite',
          );
        }
      }
    });

    it('fences an event id byte for byte across stores, owners and days', async () => {
      await accepted(EVENTS, decoys[EVENTS]);
      await accepted(EVENTS, EVENT);
      const candidate = {
        id: id(3),
        event_id: EVENT.event_id,
        store: 'play_store',
        user_id: OTHER_OWNER,
        observed_at: date(28),
      };
      await refused(
        EVENTS,
        candidate,
        '23505',
        'uniq_gogopass_billing_event_id',
      );
      await accepted(EVENTS, { ...candidate, event_id: 'event-2' });
      await accepted(EVENTS, { ...candidate, id: id(4), event_id: 'Event-2 ' });
      await accepted(EVENTS, { ...candidate, id: id(5), event_id: 'Event' });
    });

    it.each(['initial', 'renewal', 'refund', 'refund_reversed'])(
      'fences only the exact store and transaction for %s',
      async (event_type) => {
        await accepted(EVENTS, decoys[EVENTS]);
        await accepted(EVENTS, { ...EVENT, event_type });
        const candidate = {
          ...EVENT,
          id: id(3),
          event_id: 'candidate',
          event_type,
          user_id: OTHER_OWNER,
          observed_at: date(28),
        };
        await refused(
          EVENTS,
          candidate,
          '23505',
          'uniq_gogopass_billing_store_transaction_event',
        );
        await accepted(EVENTS, { ...candidate, store: 'play_store' });
        for (const [i, term] of [
          'transaction-2',
          'Transaction-2 ',
          'Transaction',
        ].entries()) {
          await accepted(EVENTS, {
            ...candidate,
            id: id(4 + i),
            event_id: `transaction-decoy-${i}`,
            store_transaction_id: term,
          });
        }
        await accepted(EVENTS, {
          ...candidate,
          id: id(8),
          event_id: 'another-money-type',
          event_type: event_type === 'renewal' ? 'initial' : 'renewal',
        });
      },
    );

    it('keeps the billing predicate case-sensitive and leaves cancellations and plan changes out of it', async () => {
      await accepted(EVENTS, decoys[EVENTS]);
      await accepted(EVENTS, { ...EVENT, event_type: 'renewal' });
      for (const [i, event_type] of [
        'Renewal',
        'Renewal',
        'renew',
        'renewal ',
        'cancel',
        'cancel',
        'product_change',
        'product_change',
      ].entries()) {
        await accepted(EVENTS, {
          ...EVENT,
          id: id(3 + i),
          event_id: `non-money-${i}`,
          event_type,
        });
      }
    });

    it('fences missing components of indexed transaction keys as equal', async () => {
      await accepted(EVENTS, decoys[EVENTS]);
      await accepted(EVENTS, {
        id: id(2),
        event_id: 'missing-store',
        event_type: 'refund',
        store_transaction_id: 'missing',
      });
      await refused(
        EVENTS,
        {
          id: id(3),
          event_id: 'same-missing-store',
          event_type: 'refund',
          store_transaction_id: 'missing',
        },
        '23505',
        'uniq_gogopass_billing_store_transaction_event',
      );
      await accepted(EVENTS, {
        id: id(3),
        event_id: 'missing-transaction',
        event_type: 'refund',
        store: 'app_store',
      });
      await refused(
        EVENTS,
        {
          id: id(4),
          event_id: 'same-missing-transaction',
          event_type: 'refund',
          store: 'app_store',
        },
        '23505',
        'uniq_gogopass_billing_store_transaction_event',
      );
    });

    it('fences occupied slots across statuses, including the single missing slot', async () => {
      await accepted(PERMITS, decoys[PERMITS]);
      await accepted(PERMITS, PERMIT);
      await refused(
        PERMITS,
        { id: id(3), slot: '2', status: 'available' },
        '23505',
        'uniq_gogopass_permit_slot',
      );
      await accepted(PERMITS, { id: id(3), slot: '3', status: 'available' });
      await accepted(PERMITS, { id: id(4), status: 'activated' });
      await refused(
        PERMITS,
        { id: id(5), status: 'reserved' },
        '23505',
        'uniq_gogopass_permit_slot',
      );
    });

    it('fences an ObjectId member link and leaves the identical text kind outside it', async () => {
      await accepted(PERMITS, decoys[PERMITS]);
      await accepted(PERMITS, PERMIT);
      const candidate = {
        id: id(3),
        slot: '3',
        user_id: OWNER,
        user_id_kind: 'objectid',
      };
      await refused(PERMITS, candidate, '23505', 'uniq_gogopass_permit_user');
      await accepted(PERMITS, { ...candidate, user_id_kind: 'string' });
      await accepted(PERMITS, {
        ...candidate,
        id: id(4),
        slot: '4',
        user_id_kind: 'string',
      });
      await accepted(PERMITS, {
        ...candidate,
        id: id(5),
        slot: '5',
        user_id: 'abcdef000000000000000003',
      });
      await accepted(PERMITS, { id: id(6), slot: '6', status: 'activated' });
      await accepted(PERMITS, { id: id(7), slot: '7', status: 'activated' });
    });

    it('fences only non-empty string app ids with exact case, spaces and type', async () => {
      await accepted(PERMITS, decoys[PERMITS]);
      await accepted(PERMITS, PERMIT);
      const candidate = {
        id: id(3),
        slot: '3',
        app_user_id: PERMIT.app_user_id,
      };
      await refused(
        PERMITS,
        candidate,
        '23505',
        'uniq_gogopass_permit_app_user',
      );
      for (const [i, app_user_id] of [
        'permit-app',
        'Permit-App ',
        'Permit',
        '',
        '',
        ' ',
        '5',
      ].entries()) {
        await accepted(PERMITS, {
          id: id(3 + i),
          slot: String(3 + i),
          app_user_id,
        });
      }
      await refused(
        PERMITS,
        { id: id(10), slot: '10', app_user_id: ' ' },
        '23505',
        'uniq_gogopass_permit_app_user',
      );
      await accepted(PERMITS, {
        id: id(10),
        slot: '10',
        app_user_id_number: '5',
      });
      await accepted(PERMITS, {
        id: id(11),
        slot: '11',
        app_user_id_number: '5',
      });
      await refused(
        PERMITS,
        {
          id: id(12),
          slot: '12',
          app_user_id: 'mixed',
          app_user_id_number: '5',
        },
        '23514',
        'gogopass_permit_app_user_type',
      );
    });

    it('returns case-sensitive billing rows in MongoDB order for a member and its exact decoys', async () => {
      await accepted(EVENTS, decoys[EVENTS]);
      await accepted(EVENTS, { ...EVENT, event_type: 'renewal' });
      await accepted(EVENTS, {
        id: id(3),
        event_id: 'no-observation',
        user_id: OWNER,
        event_type: 'renewal',
      });
      await accepted(EVENTS, {
        id: id(4),
        event_id: 'same-instant',
        user_id: OWNER,
        event_type: 'renewal',
        store_transaction_id: 'tied-time-transaction',
        observed_at: EVENT.observed_at,
      });
      await accepted(EVENTS, {
        id: id(5),
        event_id: 'wrong-case',
        user_id: OWNER,
        event_type: 'Renewal',
        observed_at: date(28),
      });

      const filter = `FROM ${EVENTS} WHERE user_id = $1 AND event_type = 'renewal'`;
      const oldest = await client.query(
        `SELECT id ${filter} ORDER BY observed_at ASC NULLS FIRST, id ASC`,
        [OWNER],
      );
      const newest = await client.query(
        `SELECT id ${filter} ORDER BY observed_at DESC NULLS LAST, id DESC`,
        [OWNER],
      );
      expect(oldest.rows).toEqual(
        [id(3), id(2), id(4)].map((value) => ({ id: value })),
      );
      expect(newest.rows).toEqual(
        [id(4), id(2), id(3)].map((value) => ({ id: value })),
      );
    });

    it('builds exactly the named indexes with their key order, predicates and null handling', async () => {
      const { rows } = await client.query(
        `SELECT c.relname AS name, pg_get_indexdef(i.indexrelid) AS definition
         FROM pg_index i
         JOIN pg_class t ON t.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_class c ON c.oid = i.indexrelid
        WHERE n.nspname = $1 AND t.relname IN ($2, $3)
        ORDER BY c.relname`,
        [schema, EVENTS, PERMITS],
      );
      const index = (name: string, definition: string) => ({
        name,
        definition,
      });
      expect(rows).toStrictEqual(
        [
          index(
            `${EVENTS}_pkey`,
            `CREATE UNIQUE INDEX ${EVENTS}_pkey ON ${schema}.${EVENTS} USING btree (id)`,
          ),
          index(
            'gogopass_billing_app_user',
            `CREATE INDEX gogopass_billing_app_user ON ${schema}.${EVENTS} USING btree (app_user_id) WHERE (app_user_id IS NOT NULL)`,
          ),
          index(
            'gogopass_billing_user_events',
            `CREATE INDEX gogopass_billing_user_events ON ${schema}.${EVENTS} USING btree (user_id, event_type, observed_at NULLS FIRST) WHERE (user_id IS NOT NULL)`,
          ),
          index(
            `${PERMITS}_pkey`,
            `CREATE UNIQUE INDEX ${PERMITS}_pkey ON ${schema}.${PERMITS} USING btree (id)`,
          ),
          index(
            'gogopass_permit_status_expiry',
            `CREATE INDEX gogopass_permit_status_expiry ON ${schema}.${PERMITS} USING btree (status, reserved_until NULLS FIRST)`,
          ),
          index(
            'gogopass_purchase_started_reconciliation',
            `CREATE INDEX gogopass_purchase_started_reconciliation ON ${schema}.${PERMITS} USING btree (status, purchase_started_at NULLS FIRST, id)`,
          ),
          index(
            'uniq_gogopass_billing_event_id',
            `CREATE UNIQUE INDEX uniq_gogopass_billing_event_id ON ${schema}.${EVENTS} USING btree (event_id) NULLS NOT DISTINCT`,
          ),
          index(
            'uniq_gogopass_billing_store_transaction_event',
            `CREATE UNIQUE INDEX uniq_gogopass_billing_store_transaction_event ON ${schema}.${EVENTS} USING btree (store, store_transaction_id, event_type) NULLS NOT DISTINCT WHERE (event_type = ANY (ARRAY['initial'::text, 'renewal'::text, 'refund'::text, 'refund_reversed'::text]))`,
          ),
          index(
            'uniq_gogopass_permit_app_user',
            `CREATE UNIQUE INDEX uniq_gogopass_permit_app_user ON ${schema}.${PERMITS} USING btree (app_user_id) NULLS NOT DISTINCT WHERE (app_user_id > ''::text)`,
          ),
          index(
            'uniq_gogopass_permit_slot',
            `CREATE UNIQUE INDEX uniq_gogopass_permit_slot ON ${schema}.${PERMITS} USING btree (slot) NULLS NOT DISTINCT`,
          ),
          index(
            'uniq_gogopass_permit_user',
            `CREATE UNIQUE INDEX uniq_gogopass_permit_user ON ${schema}.${PERMITS} USING btree (user_id, user_id_kind) NULLS NOT DISTINCT WHERE (user_id_kind = 'objectid'::text)`,
          ),
        ].sort((a, b) => (a.name < b.name ? -1 : Number(a.name !== b.name))),
      );
    });
  },
);
