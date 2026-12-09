import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

/**
 * #6412 Part 5i: the `mission_orders` table, DDL only.
 *
 * Every CHECK, partial unique key and default is pinned by an answer: the
 * SQLSTATE, the constraint name, and the rows still stored. The ids are
 * synthetic. No member, message or contact from production is used.
 *
 * Times are bound as `toISOString()::timestamptz` and read with `to_char`
 * in UTC, so a `Date` from node-pg never carries the instant. The same
 * strings are required under `TZ=Asia/Bangkok` and `TZ=UTC`.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[mission orders schema] skipped: ${skipReason}`);
}

type Row = Record<string, unknown>;

const TIME_COLUMNS = new Set([
  'purchase_date',
  'resolved_at',
  'source_updated_at',
  'migrated_at',
  'tap_occurred_at',
  'partner_submitted_at',
  'partner_record_linked_at',
  'created_at',
  'updated_at',
]);

const JSON_COLUMNS = new Set([
  'customer_snapshot',
  'offer_snapshot',
  'notes',
  'user_id_raw',
  'offer_id_raw',
  'tap_id_raw',
  'purchase_date_raw',
  'partner_submitted_at_raw',
  'created_at_raw',
  'evidence_refs_raw',
  'partner_record_conversion_ids_raw',
  'extra',
]);

const INSTANT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

/** 24 hex characters. Numeric order and byte order agree. */
const idAt = (n: number): string => n.toString(16).padStart(24, '0');

/**
 * What an id-only insert stores. The table has no SQL default, so an omitted
 * column is null: a field the document does not have.
 */
function bare(id: string): Row {
  return {
    id,
    user_id: null,
    user_id_kind: null,
    user_id_raw: null,
    offer_id: null,
    offer_id_kind: null,
    offer_id_raw: null,
    customer_snapshot: null,
    offer_snapshot: null,
    order_id: null,
    purchase_date: null,
    purchase_date_kind: null,
    purchase_date_raw: null,
    order_amount: null,
    currency: null,
    remarks: null,
    evidence_refs: null,
    evidence_refs_kind: null,
    evidence_refs_raw: null,
    notes: null,
    assigned_to: null,
    resolution_note: null,
    rejection_reason: null,
    rejection_reason_type: null,
    resolved_at: null,
    schema_version: null,
    legacy_collection: null,
    legacy_id: null,
    dedupe_key: null,
    migration_checksum: null,
    source_updated_at: null,
    migrated_at: null,
    seed_marker: null,
    seed_record_key: null,
    attachments: null,
    order_id_legacy: null,
    purchase_date_legacy: null,
    note: null,
    tap_id: null,
    tap_id_kind: null,
    tap_id_raw: null,
    tap_occurred_at: null,
    tap_partner: null,
    tap_flow: null,
    tap_client_platform: null,
    tap_client_version: null,
    status: null,
    amount: null,
    partner_submitted_at: null,
    partner_submitted_at_kind: null,
    partner_submitted_at_raw: null,
    partner_submitted_by: null,
    partner_submitted_by_name: null,
    partner_submitted_to: null,
    partner_record_conversion_ids: null,
    partner_record_conversion_ids_kind: null,
    partner_record_conversion_ids_raw: null,
    partner_record_status: null,
    partner_record_linked_at: null,
    resolved_by: null,
    created_at: null,
    created_at_kind: null,
    created_at_raw: null,
    updated_at: null,
    offer_name: null,
    extra: null,
  };
}

function ident(name: string): string {
  if (!/^[a-z_]+$/.test(name)) throw new Error(`not a column: ${name}`);
  return `"${name}"`;
}

function castFor(column: string): string {
  if (JSON_COLUMNS.has(column)) return '::jsonb';
  if (TIME_COLUMNS.has(column)) return '::timestamptz';
  return '';
}

function fieldsOf(error: unknown): { code?: string; constraint?: string } {
  if (typeof error !== 'object' || error === null) return {};
  const record = error as { code?: unknown; constraint?: unknown };
  return {
    code: typeof record.code === 'string' ? record.code : undefined,
    constraint:
      typeof record.constraint === 'string' ? record.constraint : undefined,
  };
}

describeLive('mission_orders on PostgreSQL (#6412 Part 5i)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(2);
    schema = await server.createSchema('missionorders');
    await applyAllMigrations(pool, schema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  function qSchema(): string {
    if (!/^[a-z0-9_]+$/.test(schema)) throw new Error('unexpected schema name');
    return `"${schema}"`;
  }

  async function insert(row: Row): Promise<void> {
    const columns = Object.keys(row);
    const params = columns.map((column) => {
      const value = row[column];
      if (JSON_COLUMNS.has(column) && value !== null)
        return JSON.stringify(value);
      return value;
    });
    const placeholders = columns.map(
      (column, index) => `$${index + 1}${castFor(column)}`,
    );
    await pool.query(
      `INSERT INTO ${qSchema()}.mission_orders (${columns.map(ident).join(', ')})
       VALUES (${placeholders.join(', ')})`,
      params,
    );
  }

  async function count(): Promise<number> {
    const result = await pool.query(
      `SELECT count(*)::int AS n FROM ${qSchema()}.mission_orders`,
    );
    return (result.rows[0] as { n: number }).n;
  }

  async function rows(): Promise<Row[]> {
    const columns = Object.keys(bare('x'));
    const select = columns
      .map((column) =>
        TIME_COLUMNS.has(column)
          ? `to_char(${ident(column)} AT TIME ZONE 'UTC', '${INSTANT}') AS ${ident(column)}`
          : ident(column),
      )
      .join(', ');
    const result = await pool.query(
      `SELECT ${select} FROM ${qSchema()}.mission_orders ORDER BY id`,
    );
    return result.rows as Row[];
  }

  /**
   * The refused insert stores nothing. The rows already stored, decoys
   * included, are the answer.
   */
  async function expectRefused(
    row: Row,
    code: string,
    constraint: string | undefined,
  ): Promise<void> {
    const before = await rows();
    let failure: { code?: string; constraint?: string } = {};
    try {
      await insert(row);
    } catch (error) {
      failure = fieldsOf(error);
    }
    expect(failure.code).toBe(code);
    expect(failure.constraint).toBe(constraint);
    expect(await count()).toBe(before.length);
    expect(await rows()).toEqual(before);
  }

  /** A kept insert that the store refuses fails by the SQLSTATE, not a throw. */
  async function expectKept(row: Row): Promise<void> {
    let failure: { code?: string; constraint?: string } = {};
    try {
      await insert(row);
    } catch (error) {
      failure = fieldsOf(error);
    }
    expect(failure).toEqual({});
  }

  beforeEach(async () => {
    await pool.query(`TRUNCATE ${qSchema()}.mission_orders`);
    // The decoy: another id, null unique keys, the defaults. Later writes
    // must leave it in place.
    await insert({ id: idAt(1) });
  });

  it('stores the command time zone on the server, so a zone run is that zone', async () => {
    const tz = process.env.TZ;
    if (tz === undefined || tz === '') return;
    const result = await pool.query(
      `SELECT current_setting('TimeZone') AS zone`,
    );
    expect((result.rows[0] as { zone: string }).zone).toBe(tz);
  });

  it('stores two id-only rows, counts both, and keeps the null keys apart', async () => {
    await insert({ id: idAt(2) });

    expect(await count()).toBe(2);
    expect(await rows()).toEqual([bare(idAt(1)), bare(idAt(2))]);
  });

  it('has no column default, so an omitted field stays null', async () => {
    const result = await pool.query(
      `SELECT a.attname AS name
         FROM pg_attrdef d
         JOIN pg_attribute a
           ON a.attrelid = d.adrelid AND a.attnum = d.adnum
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = 'mission_orders'
        ORDER BY a.attname`,
      [schema],
    );
    expect(result.rows).toEqual([]);
    expect(await rows()).toEqual([bare(idAt(1))]);
  });

  it('reads every column back, each with a value no neighbour holds, and keeps every instant', async () => {
    const note = {
      admin_id: 'admin-id-sentinel',
      admin_name: 'admin-name-sentinel',
      text: 'note-text-sentinel',
      created_at: '2024-02-03T04:05:06.007Z',
    };
    const written: Row = {
      id: idAt(2),
      user_id: idAt(20),
      user_id_kind: 'objectid',
      user_id_raw: null,
      offer_id: idAt(21),
      offer_id_kind: 'objectid',
      offer_id_raw: null,
      customer_snapshot: {
        name: 'name-sentinel',
        email: 'email-sentinel',
        phone: 'phone-sentinel',
      },
      offer_snapshot: {
        source: 'source-sentinel',
        provider_offer_id: 424242,
        name: 'offer-name-sentinel',
      },
      order_id: 'order-id-sentinel',
      purchase_date: '2024-01-02T03:04:05.006Z',
      purchase_date_kind: 'date',
      purchase_date_raw: null,
      order_amount: '010.50',
      currency: 'ZZZ',
      remarks: 'remarks-sentinel',
      evidence_refs: ['evidence-sentinel'],
      evidence_refs_kind: 'array',
      evidence_refs_raw: null,
      notes: [note],
      assigned_to: 'assigned-sentinel',
      resolution_note: 'resolution-sentinel',
      rejection_reason: 'rejection-sentinel',
      rejection_reason_type: 'reason-type-sentinel',
      resolved_at: '2024-03-04T05:06:07.008Z',
      schema_version: 7,
      legacy_collection: 'legacy-collection-sentinel',
      legacy_id: 'legacy-id-sentinel',
      dedupe_key: 'dedupe-sentinel',
      migration_checksum: 'checksum-sentinel',
      source_updated_at: '2024-04-05T06:07:08.009Z',
      migrated_at: '2024-05-06T07:08:09.011Z',
      seed_marker: 'seed-marker-sentinel',
      seed_record_key: 'seed-key-sentinel',
      attachments: ['attachment-sentinel'],
      order_id_legacy: 'orderId-sentinel',
      purchase_date_legacy: 'purchaseDate-sentinel',
      note: 'note-sentinel',
      tap_id: idAt(22),
      tap_id_kind: 'objectid',
      tap_id_raw: null,
      tap_occurred_at: '2024-06-07T08:09:10.012Z',
      tap_partner: 'tap-partner-sentinel',
      tap_flow: 'tap-flow-sentinel',
      tap_client_platform: 'tap-platform-sentinel',
      tap_client_version: 'tap-version-sentinel',
      status: 'approved',
      amount: 'amount-sentinel',
      partner_submitted_at: '2024-07-08T09:10:11.013Z',
      partner_submitted_at_kind: 'date',
      partner_submitted_at_raw: null,
      partner_submitted_by: 'submitted-by-sentinel',
      partner_submitted_by_name: 'submitted-by-name-sentinel',
      partner_submitted_to: 'submitted-to-sentinel',
      partner_record_conversion_ids: ['conversion-sentinel'],
      partner_record_conversion_ids_kind: 'array',
      partner_record_conversion_ids_raw: null,
      partner_record_status: 'rejected',
      partner_record_linked_at: '2024-08-09T10:11:12.014Z',
      resolved_by: 'resolved-by-sentinel',
      created_at: '2024-09-10T11:12:13.015Z',
      created_at_kind: 'date',
      created_at_raw: null,
      updated_at: '2024-10-11T12:13:14.016Z',
      offer_name: 'top-offer-name-sentinel',
      extra: { extraKey: 'extra-sentinel' },
    };
    await insert(written);
    await insert({ id: idAt(3), order_amount: '10.10' });

    expect(await count()).toBe(3);
    expect(await rows()).toEqual([
      bare(idAt(1)),
      written,
      { ...bare(idAt(3)), order_amount: '10.10' },
    ]);
  });

  it('stores a partial snapshot and a note with no date', async () => {
    await insert({
      id: idAt(2),
      customer_snapshot: { name: 'only-name', email: null },
      offer_snapshot: { source: 'involve' },
      notes: [{ admin_id: 'admin-1', admin_name: 'Ada', text: 'hello' }],
    });

    expect(await count()).toBe(2);
    expect(await rows()).toEqual([
      bare(idAt(1)),
      {
        ...bare(idAt(2)),
        customer_snapshot: { name: 'only-name', email: null },
        offer_snapshot: { source: 'involve' },
        notes: [{ admin_id: 'admin-1', admin_name: 'Ada', text: 'hello' }],
      },
    ]);
  });

  describe('the three partial unique keys', () => {
    it('refuses a second provenance pair with 23505 missionorder_migration_provenance_unique', async () => {
      await insert({
        id: idAt(2),
        legacy_collection: 'shops',
        legacy_id: 'legacy-1',
      });
      expect(await count()).toBe(2);
      await expectRefused(
        { id: idAt(3), legacy_collection: 'shops', legacy_id: 'legacy-1' },
        '23505',
        'missionorder_migration_provenance_unique',
      );
    });

    it('keeps a provenance pair that differs in only one column', async () => {
      await expectKept({
        id: idAt(2),
        legacy_collection: 'shops',
        legacy_id: 'legacy-1',
      });
      await expectKept({
        id: idAt(3),
        legacy_collection: 'shops',
        legacy_id: 'legacy-2',
      });
      await expectKept({
        id: idAt(4),
        legacy_collection: 'claims',
        legacy_id: 'legacy-1',
      });

      expect(await count()).toBe(4);
      expect(
        (await rows()).map((row) => [row.legacy_collection, row.legacy_id]),
      ).toEqual([
        [null, null],
        ['shops', 'legacy-1'],
        ['shops', 'legacy-2'],
        ['claims', 'legacy-1'],
      ]);
    });

    it('keeps rows that set only one provenance column, and two empty pairs collide', async () => {
      await expectKept({ id: idAt(2), legacy_collection: 'shops' });
      await expectKept({ id: idAt(3), legacy_collection: 'shops' });
      await expectKept({ id: idAt(4), legacy_id: 'legacy-1' });
      await expectKept({ id: idAt(5), legacy_id: 'legacy-1' });
      await expectKept({ id: idAt(6), legacy_collection: '', legacy_id: '' });
      expect(await count()).toBe(6);
      await expectRefused(
        { id: idAt(7), legacy_collection: '', legacy_id: '' },
        '23505',
        'missionorder_migration_provenance_unique',
      );
      expect(
        (await rows()).map((row) => [
          row.id,
          row.legacy_collection,
          row.legacy_id,
        ]),
      ).toEqual([
        [idAt(1), null, null],
        [idAt(2), 'shops', null],
        [idAt(3), 'shops', null],
        [idAt(4), null, 'legacy-1'],
        [idAt(5), null, 'legacy-1'],
        [idAt(6), '', ''],
      ]);
    });

    it('keeps a case look-alike provenance pair as a second value', async () => {
      await expectKept({
        id: idAt(2),
        legacy_collection: 'Shops',
        legacy_id: 'Legacy-1',
      });
      await expectKept({
        id: idAt(3),
        legacy_collection: 'shops',
        legacy_id: 'legacy-1',
      });

      expect(await count()).toBe(3);
      expect(
        (await rows()).map((row) => [row.legacy_collection, row.legacy_id]),
      ).toEqual([
        [null, null],
        ['Shops', 'Legacy-1'],
        ['shops', 'legacy-1'],
      ]);
    });

    it('refuses a second dedupe_key with 23505 missionorder_dedupe_key_unique', async () => {
      await insert({ id: idAt(2), dedupe_key: 'key-1' });
      expect(await count()).toBe(2);
      await expectRefused(
        { id: idAt(3), dedupe_key: 'key-1' },
        '23505',
        'missionorder_dedupe_key_unique',
      );
    });

    it('keeps null dedupe keys apart, and refuses a second empty one', async () => {
      await expectKept({ id: idAt(2) });
      await expectKept({ id: idAt(3), dedupe_key: '' });
      expect(await count()).toBe(3);
      await expectRefused(
        { id: idAt(4), dedupe_key: '' },
        '23505',
        'missionorder_dedupe_key_unique',
      );
      expect((await rows()).map((row) => row.dedupe_key)).toEqual([
        null,
        null,
        '',
      ]);
    });

    it('keeps a case look-alike and a prefix look-alike dedupe_key as further values', async () => {
      await expectKept({ id: idAt(2), dedupe_key: 'Key-1' });
      await expectKept({ id: idAt(3), dedupe_key: 'key-1' });
      await expectKept({ id: idAt(4), dedupe_key: 'key-1-extra' });

      expect(await count()).toBe(4);
      expect((await rows()).map((row) => row.dedupe_key)).toEqual([
        null,
        'Key-1',
        'key-1',
        'key-1-extra',
      ]);
    });

    it('refuses a second seed_record_key with 23505 missionorder_seed_record_key_unique', async () => {
      await insert({ id: idAt(2), seed_record_key: 'seed-1' });
      expect(await count()).toBe(2);
      await expectRefused(
        { id: idAt(3), seed_record_key: 'seed-1' },
        '23505',
        'missionorder_seed_record_key_unique',
      );
    });

    it('keeps null seed keys apart, refuses a second empty one, and keeps a case look-alike', async () => {
      await expectKept({ id: idAt(2) });
      await expectKept({ id: idAt(3), seed_record_key: '' });
      await expectKept({ id: idAt(4), seed_record_key: 'Seed-1' });
      await expectKept({ id: idAt(5), seed_record_key: 'seed-1' });
      expect(await count()).toBe(5);
      await expectRefused(
        { id: idAt(6), seed_record_key: '' },
        '23505',
        'missionorder_seed_record_key_unique',
      );
      expect((await rows()).map((row) => row.seed_record_key)).toEqual([
        null,
        null,
        '',
        'Seed-1',
        'seed-1',
      ]);
    });
  });

  describe('ids', () => {
    it('refuses a null id with 23502 and leaves the decoy', async () => {
      // PostgreSQL 19 reports the primary-key NOT NULL as 23502 and does not
      // put a constraint name on that error. The catalog pins the name.
      await expectRefused({ id: null }, '23502', undefined);
    });

    it('names id mission_orders_pkey and mission_orders_id_not_null', async () => {
      const result = await pool.query(
        `SELECT c.relname AS pkey, a.attnotnull AS not_null, nn.conname AS not_null_name
           FROM pg_attribute a
           JOIN pg_class t ON t.oid = a.attrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
           JOIN pg_index i ON i.indrelid = t.oid AND i.indisprimary
           JOIN pg_class c ON c.oid = i.indexrelid
           LEFT JOIN pg_constraint nn
             ON nn.conrelid = t.oid
            AND nn.conname = 'mission_orders_id_not_null'
          WHERE n.nspname = $1
            AND t.relname = 'mission_orders'
            AND a.attname = 'id'`,
        [schema],
      );
      expect(result.rows).toEqual([
        {
          pkey: 'mission_orders_pkey',
          not_null: true,
          not_null_name: 'mission_orders_id_not_null',
        },
      ]);
    });

    it('refuses a second copy of an id with 23505 mission_orders_pkey', async () => {
      await expectRefused({ id: idAt(1) }, '23505', 'mission_orders_pkey');
    });

    it.each([
      'aaaaaaaaaaaaaaaaaaaaaaa',
      'aaaaaaaaaaaaaaaaaaaaaaaaa',
      'AAAAAAAAAAAAAAAAAAAAAAAA',
      'zzzzzzzzzzzzzzzzzzzzzzzz',
    ])('refuses id %s with 23514 mission_orders_id_objectid', async (id) => {
      await expectRefused({ id }, '23514', 'mission_orders_id_objectid');
    });

    it('keeps an absent mixed id, a stored null, an object id, and the same hex as text apart', async () => {
      const columns = ['offer_id', 'user_id', 'tap_id'] as const;
      const expected: Row[] = [bare(idAt(1))];
      let n = 2;
      for (const column of columns) {
        const hex = idAt(40 + n);
        const cases: Array<[string, string | null]> = [
          ['null', null],
          ['objectid', hex],
          ['string', hex],
          ['string', 'not-an-object-id'],
        ];
        for (const [kind, value] of cases) {
          const id = idAt(n);
          n += 1;
          await insert({
            id,
            [column]: value,
            [`${column}_kind`]: kind,
          });
          expected.push({
            ...bare(id),
            [column]: value,
            [`${column}_kind`]: kind,
          });
          expect(await count()).toBe(expected.length);
        }
      }

      expect(await rows()).toEqual(expected);
    });

    it.each([
      ['offer_id', 'objectid', 'not-an-object-id'],
      ['offer_id', 'objectid', 'AAAAAAAAAAAAAAAAAAAAAAAA'],
      ['offer_id', 'string', null],
      ['offer_id', 'null', idAt(50)],
      ['offer_id', 'nope', null],
      ['offer_id', null, idAt(52)],
      ['user_id', 'objectid', 'not-an-object-id'],
      ['user_id', 'objectid', 'BBBBBBBBBBBBBBBBBBBBBBBB'],
      ['user_id', 'string', null],
      ['user_id', 'null', idAt(51)],
      ['user_id', null, idAt(53)],
      ['tap_id', 'objectid', 'not-an-object-id'],
      ['tap_id', 'objectid', 'CCCCCCCCCCCCCCCCCCCCCCCC'],
      ['tap_id', 'string', null],
      ['tap_id', 'null', idAt(54)],
      ['tap_id', null, idAt(55)],
      ['tap_id', 'nope', 'text'],
    ] as const)(
      'refuses %s kind %s value %s with 23514 on its shape check',
      async (column, kind, value) => {
        await expectRefused(
          {
            id: idAt(90),
            [column]: value,
            [`${column}_kind`]: kind,
          },
          '23514',
          `mission_orders_${column}_shape`,
        );
      },
    );
  });

  describe('checks', () => {
    it.each([
      'pending',
      'under_review',
      'approved',
      'rejected',
      'investigating',
      'open',
      'Pending',
      '',
    ])('stores status %s', async (status) => {
      await expectKept({ id: idAt(2), status });
      expect(await count()).toBe(2);
      expect((await rows())[1].status).toBe(status);
    });

    it.each(['pending', 'approved', 'rejected', 'confirmed', 'Approved', ''])(
      'stores partner_record_status %s',
      async (partner_record_status) => {
        await expectKept({ id: idAt(2), partner_record_status });
        expect(await count()).toBe(2);
        expect((await rows())[1].partner_record_status).toBe(
          partner_record_status,
        );
      },
    );

    it.each([
      'Infinity',
      'NaN',
      '1e2',
      '',
      '1,250.50',
      '+10',
      '10.10.10',
      ' 10',
    ])(
      'refuses order_amount %s with 23514 mission_orders_order_amount_text',
      async (order_amount) => {
        await expectRefused(
          { id: idAt(90), order_amount },
          '23514',
          'mission_orders_order_amount_text',
        );
      },
    );

    it('stores a negative order_amount as the same text', async () => {
      await expectKept({ id: idAt(2), order_amount: '-12.50' });
      expect((await rows())[1].order_amount).toBe('-12.50');
    });

    it('stores a bare fraction order_amount as the same text', async () => {
      await expectKept({ id: idAt(2), order_amount: '.5' });
      expect((await rows())[1].order_amount).toBe('.5');
    });

    it('refuses a customer_snapshot whose known keys have the wrong type, with 23514 mission_orders_customer_snapshot_object', async () => {
      await expectRefused(
        { id: idAt(90), customer_snapshot: ['name-sentinel'] },
        '23514',
        'mission_orders_customer_snapshot_object',
      );
      await expectRefused(
        { id: idAt(90), customer_snapshot: { name: 1 } },
        '23514',
        'mission_orders_customer_snapshot_object',
      );
      await expectRefused(
        { id: idAt(90), customer_snapshot: { email: 1 } },
        '23514',
        'mission_orders_customer_snapshot_object',
      );
      await expectRefused(
        { id: idAt(90), customer_snapshot: { phone: 1 } },
        '23514',
        'mission_orders_customer_snapshot_object',
      );
    });

    it('stores a customer snapshot of nulls, and one with an extra key', async () => {
      const nulls = { name: null, email: null, phone: null };
      const extra = { name: 'n', extra: 'x' };
      await expectKept({ id: idAt(2), customer_snapshot: nulls });
      await expectKept({ id: idAt(3), customer_snapshot: extra });
      const stored = await rows();
      expect(stored[1].customer_snapshot).toEqual(nulls);
      expect(stored[2].customer_snapshot).toEqual(extra);
    });

    it('refuses an offer_snapshot whose known keys have the wrong type, with 23514 mission_orders_offer_snapshot_object', async () => {
      await expectRefused(
        { id: idAt(90), offer_snapshot: 'involve' },
        '23514',
        'mission_orders_offer_snapshot_object',
      );
      await expectRefused(
        { id: idAt(90), offer_snapshot: { provider_offer_id: '501' } },
        '23514',
        'mission_orders_offer_snapshot_object',
      );
      await expectRefused(
        { id: idAt(90), offer_snapshot: { source: 1 } },
        '23514',
        'mission_orders_offer_snapshot_object',
      );
      await expectRefused(
        { id: idAt(90), offer_snapshot: { name: 1 } },
        '23514',
        'mission_orders_offer_snapshot_object',
      );
    });

    it('stores an offer snapshot that also has logo and commission', async () => {
      const snapshot = {
        source: 'involve',
        name: 'Shop',
        provider_offer_id: 501,
        logo: 'logo-sentinel',
        commission: '9%',
      };
      await expectKept({ id: idAt(2), offer_snapshot: snapshot });
      expect((await rows())[1].offer_snapshot).toEqual(snapshot);
    });

    it('stores notes that are a string, the shape a recording seeds', async () => {
      await expectKept({ id: idAt(2), notes: 'not a list' });
      expect((await rows())[1].notes).toBe('not a list');
    });

    it('stores the mixed id, list and date shapes the reader contracts seed', async () => {
      const userObject = { _id: idAt(70) };
      const offerPair = [idAt(71), idAt(72)];
      const offerObject = { _id: idAt(73) };
      const offerOther = { a: 1 };
      await expectKept({
        id: idAt(2),
        user_id_kind: 'json',
        user_id_raw: userObject,
      });
      await expectKept({
        id: idAt(3),
        offer_id_kind: 'json',
        offer_id_raw: offerPair,
      });
      await expectKept({
        id: idAt(4),
        offer_id_kind: 'json',
        offer_id_raw: [],
      });
      await expectKept({
        id: idAt(5),
        offer_id_kind: 'json',
        offer_id_raw: offerObject,
      });
      await expectKept({
        id: idAt(6),
        offer_id_kind: 'json',
        offer_id_raw: offerOther,
      });
      await expectKept({
        id: idAt(7),
        evidence_refs: null,
        evidence_refs_kind: 'json',
        evidence_refs_raw: 'not a list',
      });
      await expectKept({
        id: idAt(8),
        partner_record_conversion_ids_kind: 'json',
        partner_record_conversion_ids_raw: 'not a list',
      });
      await expectKept({
        id: idAt(9),
        purchase_date_kind: 'text',
        purchase_date_raw: 'not a date',
      });
      await expectKept({
        id: idAt(10),
        purchase_date_kind: 'text',
        purchase_date_raw: '2026-10-30T05:00:00.000Z',
      });
      await expectKept({
        id: idAt(11),
        purchase_date_kind: 'number',
        purchase_date_raw: 1762836000000,
      });
      await expectKept({
        id: idAt(12),
        partner_submitted_at_kind: 'text',
        partner_submitted_at_raw: 'a long time ago',
      });
      await expectKept({
        id: idAt(13),
        partner_submitted_at_kind: 'text',
        partner_submitted_at_raw: '2026-01-01T00:00:00.000Z',
      });
      await expectKept({
        id: idAt(14),
        created_at_kind: 'text',
        created_at_raw: 'not a date',
      });

      const stored = await rows();
      expect(stored).toHaveLength(14);
      expect(stored[1].user_id).toBeNull();
      expect(stored[1].user_id_raw).toEqual(userObject);
      expect(stored[2].offer_id_raw).toEqual(offerPair);
      expect(stored[3].offer_id_raw).toEqual([]);
      expect(stored[4].offer_id_raw).toEqual(offerObject);
      expect(stored[5].offer_id_raw).toEqual(offerOther);
      expect(stored[6].evidence_refs).toBeNull();
      expect(stored[6].evidence_refs_raw).toBe('not a list');
      expect(stored[7].partner_record_conversion_ids).toBeNull();
      expect(stored[7].partner_record_conversion_ids_raw).toBe('not a list');
      expect(stored[8].purchase_date).toBeNull();
      expect(stored[8].purchase_date_raw).toBe('not a date');
      expect(stored[9].purchase_date).toBeNull();
      expect(stored[9].purchase_date_raw).toBe('2026-10-30T05:00:00.000Z');
      expect(stored[10].purchase_date).toBeNull();
      expect(stored[10].purchase_date_raw).toBe(1762836000000);
      expect(stored[11].partner_submitted_at).toBeNull();
      expect(stored[11].partner_submitted_at_raw).toBe('a long time ago');
      expect(stored[12].partner_submitted_at).toBeNull();
      expect(stored[12].partner_submitted_at_raw).toBe(
        '2026-01-01T00:00:00.000Z',
      );
      expect(stored[13].created_at).toBeNull();
      expect(stored[13].created_at_raw).toBe('not a date');
    });

    const DATE_PATHS = [
      'purchase_date',
      'partner_submitted_at',
      'created_at',
    ] as const;
    const INSTANT_TEXT = '2024-01-02T03:04:05.006Z';

    it.each(
      DATE_PATHS.flatMap((column) => [
        {
          column,
          why: 'text with no raw value',
          row: { [`${column}_kind`]: 'text' },
        },
        {
          column,
          why: 'number with no raw value',
          row: { [`${column}_kind`]: 'number' },
        },
        {
          column,
          why: 'text with a number',
          row: { [`${column}_kind`]: 'text', [`${column}_raw`]: 5 },
        },
        {
          column,
          why: 'number with text',
          row: { [`${column}_kind`]: 'number', [`${column}_raw`]: 'x' },
        },
        {
          column,
          why: 'date with no instant',
          row: { [`${column}_kind`]: 'date' },
        },
        {
          column,
          why: 'date that also keeps a raw value',
          row: {
            [`${column}_kind`]: 'date',
            [column]: INSTANT_TEXT,
            [`${column}_raw`]: 'x',
          },
        },
        {
          column,
          why: 'an instant with no kind',
          row: { [column]: INSTANT_TEXT },
        },
        {
          column,
          why: 'an unknown kind',
          row: { [`${column}_kind`]: 'nope' },
        },
        {
          column,
          why: 'null kind with an instant',
          row: { [`${column}_kind`]: 'null', [column]: INSTANT_TEXT },
        },
      ]),
    )(
      'refuses $column $why with 23514 mission_orders_$column_shape',
      async ({ column, row }) => {
        await expectRefused(
          { id: idAt(90), ...row },
          '23514',
          `mission_orders_${column}_shape`,
        );
      },
    );

    it.each([
      {
        why: 'array that also keeps a raw value',
        row: {
          evidence_refs: ['a'],
          evidence_refs_kind: 'array',
          evidence_refs_raw: 'x',
        },
      },
      {
        why: 'json that also keeps a list',
        row: {
          evidence_refs: ['a'],
          evidence_refs_kind: 'json',
          evidence_refs_raw: 'x',
        },
      },
      {
        why: 'json with no raw value',
        row: { evidence_refs: null, evidence_refs_kind: 'json' },
      },
      {
        why: 'null kind with a list',
        row: { evidence_refs: ['a'], evidence_refs_kind: 'null' },
      },
      {
        why: 'no kind with a list',
        row: { evidence_refs: ['a'] },
      },
    ])(
      'refuses evidence_refs $why with 23514 mission_orders_evidence_refs_shape',
      async ({ row }) => {
        await expectRefused(
          { id: idAt(90), ...row },
          '23514',
          'mission_orders_evidence_refs_shape',
        );
      },
    );

    it.each([
      {
        why: 'array that also keeps a raw value',
        row: {
          partner_record_conversion_ids: ['a'],
          partner_record_conversion_ids_kind: 'array',
          partner_record_conversion_ids_raw: 'x',
        },
      },
      {
        why: 'json that also keeps a list',
        row: {
          partner_record_conversion_ids: ['a'],
          partner_record_conversion_ids_kind: 'json',
          partner_record_conversion_ids_raw: 'x',
        },
      },
      {
        why: 'json with no raw value',
        row: { partner_record_conversion_ids_kind: 'json' },
      },
    ])(
      'refuses partner_record_conversion_ids $why with 23514 mission_orders_partner_record_conversion_ids_shape',
      async ({ row }) => {
        await expectRefused(
          { id: idAt(90), ...row },
          '23514',
          'mission_orders_partner_record_conversion_ids_shape',
        );
      },
    );

    it.each([
      {
        column: 'user_id',
        why: 'json that also keeps a text id',
        row: {
          user_id: idAt(3),
          user_id_kind: 'json',
          user_id_raw: { a: 1 },
        },
      },
      {
        column: 'user_id',
        why: 'json with no raw value',
        row: { user_id_kind: 'json' },
      },
      {
        column: 'user_id',
        why: 'json that holds text',
        row: { user_id_kind: 'json', user_id_raw: 'abc' },
      },
      {
        column: 'user_id',
        why: 'string that also keeps a raw value',
        row: { user_id: 'abc', user_id_kind: 'string', user_id_raw: { a: 1 } },
      },
      {
        column: 'user_id',
        why: 'objectid that also keeps a raw value',
        row: {
          user_id: idAt(3),
          user_id_kind: 'objectid',
          user_id_raw: { a: 1 },
        },
      },
      {
        column: 'offer_id',
        why: 'json with no raw value',
        row: { offer_id_kind: 'json' },
      },
      {
        column: 'tap_id',
        why: 'json with no raw value',
        row: { tap_id_kind: 'json' },
      },
    ])(
      'refuses $column $why with 23514 mission_orders_$column_shape',
      async ({ column, row }) => {
        await expectRefused(
          { id: idAt(90), ...row },
          '23514',
          `mission_orders_${column}_shape`,
        );
      },
    );
  });

  it('lists every column, with its type, null rule and collation', async () => {
    const result = await pool.query(
      `SELECT a.attname AS name,
              format_type(a.atttypid, a.atttypmod) AS type,
              a.attnotnull AS not_null,
              co.collname AS collation
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_type ty ON ty.oid = a.atttypid
         LEFT JOIN pg_collation co ON co.oid = a.attcollation
        WHERE n.nspname = $1
          AND t.relname = 'mission_orders'
          AND a.attnum > 0
          AND NOT a.attisdropped
        ORDER BY a.attname`,
      [schema],
    );
    const text = (name: string) => ({
      name,
      type: 'text',
      not_null: false,
      collation: 'C',
    });
    const texts = (name: string) => ({
      name,
      type: 'text[]',
      not_null: false,
      collation: 'C',
    });
    const json = (name: string) => ({
      name,
      type: 'jsonb',
      not_null: false,
      collation: null,
    });
    const time = (name: string) => ({
      name,
      type: 'timestamp with time zone',
      not_null: false,
      collation: null,
    });
    expect(result.rows).toEqual(
      [
        text('amount'),
        text('assigned_to'),
        texts('attachments'),
        time('created_at'),
        text('created_at_kind'),
        json('created_at_raw'),
        text('currency'),
        json('customer_snapshot'),
        text('dedupe_key'),
        texts('evidence_refs'),
        text('evidence_refs_kind'),
        json('evidence_refs_raw'),
        json('extra'),
        { name: 'id', type: 'text', not_null: true, collation: 'C' },
        text('legacy_collection'),
        text('legacy_id'),
        time('migrated_at'),
        text('migration_checksum'),
        text('note'),
        json('notes'),
        text('offer_id'),
        text('offer_id_kind'),
        json('offer_id_raw'),
        text('offer_name'),
        json('offer_snapshot'),
        text('order_amount'),
        text('order_id'),
        text('order_id_legacy'),
        time('partner_record_linked_at'),
        texts('partner_record_conversion_ids'),
        text('partner_record_conversion_ids_kind'),
        json('partner_record_conversion_ids_raw'),
        text('partner_record_status'),
        time('partner_submitted_at'),
        text('partner_submitted_by'),
        text('partner_submitted_by_name'),
        text('partner_submitted_at_kind'),
        json('partner_submitted_at_raw'),
        text('partner_submitted_to'),
        time('purchase_date'),
        text('purchase_date_kind'),
        text('purchase_date_legacy'),
        json('purchase_date_raw'),
        text('rejection_reason'),
        text('rejection_reason_type'),
        text('remarks'),
        text('resolution_note'),
        time('resolved_at'),
        text('resolved_by'),
        {
          name: 'schema_version',
          type: 'integer',
          not_null: false,
          collation: null,
        },
        text('seed_marker'),
        text('seed_record_key'),
        time('source_updated_at'),
        text('status'),
        text('tap_client_platform'),
        text('tap_client_version'),
        text('tap_flow'),
        text('tap_id'),
        text('tap_id_kind'),
        json('tap_id_raw'),
        time('tap_occurred_at'),
        text('tap_partner'),
        time('updated_at'),
        text('user_id'),
        text('user_id_kind'),
        json('user_id_raw'),
      ].sort((left, right) => left.name.localeCompare(right.name)),
    );
  });

  it('builds only the three partial unique keys, NULLS NOT DISTINCT, with their filters', async () => {
    const result = await pool.query(
      `SELECT c.relname AS name,
              pg_get_expr(i.indpred, i.indrelid) AS predicate,
              i.indnullsnotdistinct AS nulls_not_distinct
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_class t ON t.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1
          AND t.relname = 'mission_orders'
          AND NOT i.indisprimary
        ORDER BY c.relname`,
      [schema],
    );
    const normalize = (predicate: string | null): string =>
      (predicate ?? '').replace(/[()\s]/g, '');
    expect(
      (
        result.rows as Array<{
          name: string;
          predicate: string | null;
          nulls_not_distinct: boolean;
        }>
      ).map((row) => ({
        name: row.name,
        predicate: normalize(row.predicate),
        nulls_not_distinct: row.nulls_not_distinct,
      })),
    ).toEqual([
      {
        name: 'missionorder_dedupe_key_unique',
        predicate: 'dedupe_keyISNOTNULL',
        nulls_not_distinct: true,
      },
      {
        name: 'missionorder_migration_provenance_unique',
        predicate: 'legacy_collectionISNOTNULLANDlegacy_idISNOTNULL',
        nulls_not_distinct: true,
      },
      {
        name: 'missionorder_seed_record_key_unique',
        predicate: 'seed_record_keyISNOTNULL',
        nulls_not_distinct: true,
      },
    ]);
  });

  it('collates exact text with C', async () => {
    const result = await pool.query(
      `SELECT a.attname AS name, co.collname AS collation
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_type ty ON ty.oid = a.atttypid
         LEFT JOIN pg_collation co ON co.oid = a.attcollation
        WHERE n.nspname = $1
          AND t.relname = 'mission_orders'
          AND a.attnum > 0
          AND NOT a.attisdropped
          AND ty.typcategory IN ('S', 'A')
        ORDER BY a.attname`,
      [schema],
    );
    const wrong = (
      result.rows as Array<{ name: string; collation: string | null }>
    ).filter((row) => row.collation !== 'C');
    expect(wrong).toEqual([]);
    expect(result.rows.length).toBeGreaterThan(0);
  });
});
