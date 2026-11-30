import type { Pool } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { applyAllMigrations } from './money-core.testing';

/**
 * #6413 Part 5a: the `deeplinks` table, DDL only. Every CHECK, the partial
 * unique key and the owner index are pinned by an answer (SQLSTATE, constraint
 * name, or the stored rows). No adapter is involved.
 *
 * Times are bound as `toISOString()::timestamptz` and read with `to_char(...
 * AT TIME ZONE 'UTC')`, never through node-pg into a Date.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[deeplinks schema] skipped: ${skipReason}`);
}

const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

const DESTINATION_INDEX = 'affiliate_destination_identity_unique_v1';
const OWNER_INDEX = 'deeplink_owner_offer_merchant_v1';
const TEXT_COLUMNS = [
  'click_date_kind',
  'click_date_scalar',
  'deeplink',
  'destination_hash',
  'destination_hash_kind',
  'destination_url',
  'destination_url_kind',
  'id',
  'offer_id_kind',
  'offer_id_text',
  'source',
  'source_kind',
  'user_id',
  'user_id_kind',
];

/** Columns a caller may set. Omitted keys are omitted from the INSERT. */
interface DeeplinkInsert {
  id: string;
  offer_id?: number | null;
  offer_id_text?: string | null;
  offer_id_kind?: string | null;
  merchant_id?: number | null;
  user_id?: string | null;
  user_id_kind?: string | null;
  deeplink?: string | null;
  click_date?: readonly string[] | null;
  click_date_kind?: string | null;
  click_date_scalar?: string | null;
  source?: string | null;
  source_kind?: string | null;
  source_number?: number | null;
  destination_url?: string | null;
  destination_url_kind?: string | null;
  destination_hash?: string | null;
  destination_hash_kind?: string | null;
  destination_hash_number?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
}

type Stored = Record<string, unknown>;

const TIMESTAMPTZ = new Set(['created_at', 'updated_at']);

function quoted(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) {
    throw new Error(`not an identifier: ${name}`);
  }
  return `"${name}"`;
}

/** 24 lower-case hex characters. `n` is the low digit, so each call is unique. */
const hex = (n: number): string => n.toString(16).padStart(24, '0');

let nextId = 1_000;
const freshId = (): string => hex(nextId++);

function identity(overrides: Partial<DeeplinkInsert> = {}): DeeplinkInsert {
  return {
    id: freshId(),
    offer_id: 501,
    offer_id_kind: 'number',
    merchant_id: 9001,
    user_id: hex(11),
    user_id_kind: 'objectid',
    deeplink: 'https://invol.co/identity',
    source: 'involve',
    source_kind: 'string',
    destination_hash: 'a'.repeat(64),
    destination_hash_kind: 'string',
    ...overrides,
  };
}

function without(
  base: DeeplinkInsert,
  ...keys: readonly (keyof DeeplinkInsert)[]
): DeeplinkInsert {
  const copy: DeeplinkInsert = { ...base };
  for (const key of keys) delete copy[key];
  return copy;
}

type KindFields = Omit<DeeplinkInsert, 'id'>;

interface KindProbe {
  label: string;
  check: string;
  row: KindFields;
  allow: boolean;
}

const KIND_FIELDS = [
  'offer_id',
  'offer_id_text',
  'offer_id_kind',
  'user_id',
  'user_id_kind',
  'click_date',
  'click_date_kind',
  'click_date_scalar',
  'source',
  'source_kind',
  'source_number',
  'destination_url',
  'destination_url_kind',
  'destination_hash',
  'destination_hash_kind',
  'destination_hash_number',
] as const;

const CLICK = '2026-11-18T17:00:00.000Z';
const MEMBER = 'b'.repeat(24);

function asText(value: unknown): unknown {
  if (
    typeof value === 'number' &&
    (Number.isFinite(value) || Object.is(value, -0))
  ) {
    return String(value);
  }
  return value ?? null;
}

function expectedBack(row: KindFields): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of KIND_FIELDS) out[key] = null;
  for (const [key, value] of Object.entries(row)) {
    if (
      key === 'offer_id' ||
      key === 'source_number' ||
      key === 'destination_hash_number'
    ) {
      out[key] = asText(value);
    } else {
      out[key] = value ?? null;
    }
  }
  return out;
}

function fieldsOf(stored: Stored): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of KIND_FIELDS) out[key] = stored[key] ?? null;
  return out;
}

function kindMatrix(input: {
  name: string;
  check: string;
  kindColumn: keyof KindFields;
  kinds: ReadonlyArray<readonly [string, string | null, ReadonlySet<string>]>;
  shapes: ReadonlyArray<readonly [string, KindFields]>;
}): KindProbe[] {
  const probes: KindProbe[] = [];
  for (const [kindLabel, kind, allowed] of input.kinds) {
    for (const [shape, values] of input.shapes) {
      const row: KindFields = { ...values };
      if (kind !== null) {
        (row as Record<string, unknown>)[input.kindColumn] = kind;
      }
      probes.push({
        label: `${input.name} kind ${kindLabel}, ${shape}`,
        check: input.check,
        row,
        allow: allowed.has(shape),
      });
    }
  }
  return probes;
}

function kindProbes(): KindProbe[] {
  const none = new Set<string>();
  const only = (shape: string) => new Set([shape]);
  return [
    ...kindMatrix({
      name: 'user_id',
      check: 'deeplinks_user_id_kind_agrees',
      kindColumn: 'user_id_kind',
      kinds: [
        ['absent', null, only('no value')],
        ['null', 'null', only('no value')],
        ['objectid', 'objectid', only('the value')],
        ['string', 'string', only('the value')],
        ['ObjectId', 'ObjectId', none],
      ],
      shapes: [
        ['no value', {}],
        ['the value', { user_id: MEMBER }],
      ],
    }),
    ...kindMatrix({
      name: 'offer_id',
      check: 'deeplinks_offer_id_kind_agrees',
      kindColumn: 'offer_id_kind',
      kinds: [
        ['absent', null, only('no value')],
        ['null', 'null', only('no value')],
        ['number', 'number', only('the number')],
        ['string', 'string', only('the text')],
        ['Null', 'Null', none],
      ],
      shapes: [
        ['no value', {}],
        ['the number', { offer_id: 501 }],
        ['the text', { offer_id_text: '501' }],
        ['both', { offer_id: 501, offer_id_text: '501' }],
      ],
    }),
    ...kindMatrix({
      name: 'click_date',
      check: 'deeplinks_click_date_kind_agrees',
      kindColumn: 'click_date_kind',
      kinds: [
        ['absent', null, only('no value')],
        ['null', 'null', only('no value')],
        ['array', 'array', only('the list')],
        ['date', 'date', only('the scalar')],
        ['text', 'text', only('the scalar')],
        ['Date', 'Date', none],
      ],
      shapes: [
        ['no value', {}],
        ['the list', { click_date: [CLICK] }],
        ['the scalar', { click_date_scalar: CLICK }],
        ['both', { click_date: [CLICK], click_date_scalar: CLICK }],
      ],
    }),
    ...kindMatrix({
      name: 'source',
      check: 'deeplinks_source_kind_agrees',
      kindColumn: 'source_kind',
      kinds: [
        ['absent', null, only('no value')],
        ['null', 'null', only('no value')],
        ['string', 'string', only('the text')],
        ['number', 'number', only('the number')],
        ['Involve', 'Involve', none],
      ],
      shapes: [
        ['no value', {}],
        ['the text', { source: 'involve' }],
        ['the number', { source_number: 7 }],
        ['both', { source: 'involve', source_number: 7 }],
      ],
    }),
    ...kindMatrix({
      name: 'destination_url',
      check: 'deeplinks_destination_url_kind_agrees',
      kindColumn: 'destination_url_kind',
      kinds: [
        ['absent', null, only('no value')],
        ['null', 'null', only('no value')],
        ['string', 'string', only('the value')],
        ['String', 'String', none],
      ],
      shapes: [
        ['no value', {}],
        ['the value', { destination_url: 'https://shop.example.invalid/k' }],
      ],
    }),
    ...kindMatrix({
      name: 'destination_hash',
      check: 'deeplinks_destination_hash_kind_agrees',
      kindColumn: 'destination_hash_kind',
      kinds: [
        ['absent', null, only('no value')],
        ['null', 'null', only('no value')],
        ['string', 'string', only('the text')],
        ['number', 'number', only('the number')],
        ['Hash', 'Hash', none],
      ],
      shapes: [
        ['no value', {}],
        ['the text', { destination_hash: 'abc' }],
        ['the number', { destination_hash_number: 12345 }],
        ['both', { destination_hash: 'abc', destination_hash_number: 12345 }],
      ],
    }),
  ];
}

describeLive('the deeplinks table on PostgreSQL (#6413 Part 5a)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('deeplinks');
    pool = server.newPool(2);
    await applyAllMigrations(pool, schema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    nextId = 1_000;
    await pool.query(`TRUNCATE "${schema}"."deeplinks"`);
  });

  /**
   * Inserts a row that the schema must keep. A unique refusal is swallowed so
   * the following count is the answer: a widened key fails with 1, not a throw.
   */
  async function insertUnlessUnique(row: DeeplinkInsert): Promise<void> {
    try {
      await insert(row);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code !== '23505') throw error;
    }
  }

  async function insert(row: DeeplinkInsert): Promise<void> {
    const entries = Object.entries(row).filter(
      (entry): entry is [string, unknown] => entry[1] !== undefined,
    );
    const columns = entries.map(([column]) => column);
    const values = entries.map(([, value]) => value);
    const placeholders = columns.map((column, index) => {
      const slot = `$${index + 1}`;
      if (column === 'click_date') return `${slot}::timestamptz[]`;
      if (TIMESTAMPTZ.has(column)) return `${slot}::timestamptz`;
      return slot;
    });
    await pool.query(
      `INSERT INTO ${quoted(schema)}.deeplinks
         (${columns.map(quoted).join(', ')})
       VALUES (${placeholders.join(', ')})`,
      values,
    );
  }

  async function count(): Promise<number> {
    const result = await pool.query(
      `SELECT count(*)::int AS n FROM "${schema}"."deeplinks"`,
    );
    return (result.rows[0] as { n: number }).n;
  }

  async function read(id: string): Promise<Stored> {
    const result = await pool.query(
      `SELECT id,
              offer_id::text AS offer_id,
              offer_id_text,
              offer_id_kind,
              merchant_id::text AS merchant_id,
              user_id,
              user_id_kind,
              deeplink,
              click_date_kind,
              click_date_scalar,
              CASE
                WHEN click_date IS NULL THEN NULL
                ELSE COALESCE(
                  (SELECT array_agg(
                            to_char(
                              instant AT TIME ZONE 'UTC',
                              '${UTC_FORMAT}'
                            )
                            ORDER BY ord
                          )
                     FROM unnest(click_date) WITH ORDINALITY AS u(instant, ord)),
                  ARRAY[]::text[]
                )
              END AS click_date,
              source,
              source_kind,
              source_number::text AS source_number,
              destination_url,
              destination_url_kind,
              destination_hash,
              destination_hash_kind,
              destination_hash_number::text AS destination_hash_number,
              to_char(created_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS created_at,
              to_char(updated_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS updated_at
         FROM "${schema}"."deeplinks"
        WHERE id = $1`,
      [id],
    );
    return result.rows[0] as Stored;
  }

  async function indexDef(name: string): Promise<{
    def: string;
    unique: boolean;
    pred: string | null;
  } | null> {
    const result = await pool.query(
      `SELECT pg_get_indexdef(i.indexrelid) AS def,
              i.indisunique AS unique,
              pg_get_expr(i.indpred, i.indrelid) AS pred
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_class t ON t.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = 'deeplinks' AND c.relname = $2`,
      [schema, name],
    );
    const row = result.rows[0] as
      { def: string; unique: boolean; pred: string | null } | undefined;
    return row ?? null;
  }

  it('refuses a second row of the same destination identity with 23505 and the index name', async () => {
    await insert(identity({ id: hex(1) }));
    expect(await count()).toBe(1);

    await expect(
      insert(identity({ id: hex(2), deeplink: 'https://invol.co/other' })),
    ).rejects.toMatchObject({
      code: '23505',
      constraint: DESTINATION_INDEX,
    });
    expect(await count()).toBe(1);
  });

  it('keeps two rows that share an identity and have no destination_hash', async () => {
    const first = without(
      identity({ id: hex(1) }),
      'destination_hash',
      'destination_hash_kind',
    );
    const second = without(
      identity({ id: hex(2), deeplink: 'https://invol.co/second' }),
      'destination_hash',
      'destination_hash_kind',
    );
    await insert(first);
    expect(await count()).toBe(1);
    await insertUnlessUnique(second);
    expect(await count()).toBe(2);
  });

  it('keeps the same identity under another source', async () => {
    await insert(identity({ id: hex(1) }));
    expect(await count()).toBe(1);
    await insertUnlessUnique(identity({ id: hex(2), source: 'impact' }));
    expect(await count()).toBe(2);
    expect((await read(hex(2))).source).toBe('impact');
  });

  it('refuses a second empty destination_hash: an empty string is still a string', async () => {
    await insert(identity({ id: hex(1), destination_hash: '' }));
    expect(await count()).toBe(1);
    await expect(
      insert(identity({ id: hex(2), destination_hash: '' })),
    ).rejects.toMatchObject({
      code: '23505',
      constraint: DESTINATION_INDEX,
    });
    expect(await count()).toBe(1);
  });

  it('keeps two rows whose source is a stored null, hash included', async () => {
    const first = {
      ...without(identity({ id: hex(1) }), 'source'),
      source_kind: 'null',
    };
    const second = {
      ...without(identity({ id: hex(2) }), 'source'),
      source_kind: 'null',
    };
    await insert(first);
    expect(await count()).toBe(1);
    await insertUnlessUnique(second);
    expect(await count()).toBe(2);
    expect((await read(hex(1))).source).toBeNull();
    expect((await read(hex(1))).source_kind).toBe('null');
  });

  it('keeps two rows whose source is a number, so a non-string stays outside the partial index', async () => {
    const first = {
      ...without(identity({ id: hex(1) }), 'source'),
      source_kind: 'number',
      source_number: 7,
    };
    const second = {
      ...without(identity({ id: hex(2) }), 'source'),
      source_kind: 'number',
      source_number: 7,
    };
    await insert(first);
    expect(await count()).toBe(1);
    await insertUnlessUnique(second);
    expect(await count()).toBe(2);
    expect((await read(hex(1))).source_number).toBe('7');
  });

  it('stores an omitted source as absent, not the MongoDB default involve', async () => {
    const id = hex(1);
    let refusal: { code?: string; constraint?: string } | null = null;
    try {
      await insert(
        without(identity({ id }), 'source', 'source_kind', 'source_number'),
      );
    } catch (error) {
      refusal = error as { code?: string; constraint?: string };
    }
    expect(refusal).toBeNull();
    expect(await count()).toBe(1);
    const stored = await read(id);
    expect(stored.source).toBeNull();
    expect(stored.source_kind).toBeNull();
    expect(stored.source_number).toBeNull();
  });

  it('refuses an id that is not 24 lower-case hex, including a 23-hex prefix and upper case', async () => {
    await expect(
      insert(identity({ id: 'a'.repeat(23) })),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'deeplinks_id_objectid',
    });
    expect(await count()).toBe(0);
    await expect(
      insert(identity({ id: 'A'.repeat(24) })),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'deeplinks_id_objectid',
    });
    expect(await count()).toBe(0);
    for (const bad of [
      'a'.repeat(25),
      `x${'a'.repeat(24)}`,
      `${'a'.repeat(24)}x`,
    ]) {
      await expect(insert(identity({ id: bad }))).rejects.toMatchObject({
        code: '23514',
        constraint: 'deeplinks_id_objectid',
      });
      expect(await count()).toBe(0);
    }
    await insert(identity({ id: 'a'.repeat(24) }));
    expect(await count()).toBe(1);
  });

  it('refuses a user id that is present and not 24 lower-case hex', async () => {
    await expect(
      insert(
        identity({ id: hex(1), user_id: 'user-1', user_id_kind: 'string' }),
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'deeplinks_user_id_hex',
    });
    expect(await count()).toBe(0);
    await expect(
      insert(
        identity({
          id: hex(2),
          user_id: 'B'.repeat(24),
          user_id_kind: 'objectid',
        }),
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'deeplinks_user_id_hex',
    });
    expect(await count()).toBe(0);
    const member = 'a'.repeat(24);
    for (const [n, bad] of [
      [3, 'a'.repeat(25)],
      [4, `x${member}`],
      [5, `${member}x`],
    ] as const) {
      await expect(
        insert(
          identity({
            id: hex(n),
            user_id: bad,
            user_id_kind: 'string',
          }),
        ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'deeplinks_user_id_hex',
      });
      expect(await count()).toBe(0);
    }
  });

  it('keeps a destination_hash that is a prefix of another hash', async () => {
    await insert(identity({ id: hex(1), destination_hash: 'abc' }));
    expect(await count()).toBe(1);
    await insertUnlessUnique(
      identity({ id: hex(2), destination_hash: 'abcd' }),
    );
    expect(await count()).toBe(2);
    expect((await read(hex(1))).destination_hash).toBe('abc');
    expect((await read(hex(2))).destination_hash).toBe('abcd');
  });

  it('keeps Involve and involve as two sources', async () => {
    await insert(identity({ id: hex(1), source: 'involve' }));
    expect(await count()).toBe(1);
    await insertUnlessUnique(identity({ id: hex(2), source: 'Involve' }));
    expect(await count()).toBe(2);
  });

  it('collates exact-text keys with C', async () => {
    const result = await pool.query(
      `SELECT a.attname AS column, c.collname AS collation
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         LEFT JOIN pg_collation c ON c.oid = a.attcollation
        WHERE n.nspname = $1
          AND t.relname = 'deeplinks'
          AND a.attnum > 0
          AND NOT a.attisdropped
          AND a.attname = ANY($2::text[])
        ORDER BY a.attname`,
      [schema, TEXT_COLUMNS],
    );
    expect(result.rows).toEqual(
      TEXT_COLUMNS.map((column) => ({ column, collation: 'C' })),
    );
  });

  it('builds deeplink_owner_offer_merchant_v1 by that name, not unique, on user_id, offer_id, merchant_id', async () => {
    const built = await indexDef(OWNER_INDEX);
    expect(built).not.toBeNull();
    expect(built?.unique).toBe(false);
    expect(built?.pred).toBeNull();
    expect(built?.def).toContain('(user_id, offer_id, merchant_id)');
  });

  it('builds the partial unique index on source, user_id, offer_id, merchant_id, destination_hash where both ends are present', async () => {
    const built = await indexDef(DESTINATION_INDEX);
    expect(built?.unique).toBe(true);
    expect(built?.def).toContain(
      '(source, user_id, offer_id, merchant_id, destination_hash)',
    );
    expect(built?.def).toContain('NULLS NOT DISTINCT');
    expect(built?.def).toContain('destination_hash IS NOT NULL');
    expect(built?.def).toContain('source IS NOT NULL');
    expect(built?.def).not.toContain(' OR ');
  });

  it('keeps two destinations for one owner, offer and merchant', async () => {
    await insert(identity({ id: hex(1), destination_hash: 'a'.repeat(64) }));
    expect(await count()).toBe(1);
    await insertUnlessUnique(
      identity({ id: hex(2), destination_hash: 'b'.repeat(64) }),
    );
    expect(await count()).toBe(2);
  });

  it('stores each column with a value no other column holds', async () => {
    const id = hex(1);
    const clickA = '2026-01-02T03:04:05.006Z';
    const clickB = '2026-07-08T09:10:11.012Z';
    const created = '2026-03-04T05:06:07.008Z';
    const updated = '2026-05-06T07:08:09.010Z';
    await insert({
      id,
      offer_id: 501,
      offer_id_kind: 'number',
      merchant_id: 9001,
      user_id: hex(11),
      user_id_kind: 'objectid',
      deeplink: 'https://invol.co/distinct-deeplink',
      click_date: [clickA, clickB],
      click_date_kind: 'array',
      source: 'optimise',
      source_kind: 'string',
      destination_url: 'https://shop.example.invalid/distinct-url',
      destination_url_kind: 'string',
      destination_hash: 'c'.repeat(64),
      destination_hash_kind: 'string',
      created_at: created,
      updated_at: updated,
    });
    expect(await count()).toBe(1);
    expect(await read(id)).toEqual({
      id,
      offer_id: '501',
      offer_id_text: null,
      offer_id_kind: 'number',
      merchant_id: '9001',
      user_id: hex(11),
      user_id_kind: 'objectid',
      deeplink: 'https://invol.co/distinct-deeplink',
      click_date: [clickA, clickB],
      click_date_kind: 'array',
      click_date_scalar: null,
      source: 'optimise',
      source_kind: 'string',
      source_number: null,
      destination_url: 'https://shop.example.invalid/distinct-url',
      destination_url_kind: 'string',
      destination_hash: 'c'.repeat(64),
      destination_hash_kind: 'string',
      destination_hash_number: null,
      created_at: created,
      updated_at: updated,
    });

    const alternate = hex(2);
    await insert({
      id: alternate,
      offer_id_text: '501',
      offer_id_kind: 'string',
      user_id: hex(12),
      user_id_kind: 'string',
      click_date_kind: 'text',
      click_date_scalar: 'not-a-date',
      source_kind: 'number',
      source_number: 7,
      destination_url_kind: 'null',
      destination_hash_kind: 'number',
      destination_hash_number: 12345,
    });
    expect(await count()).toBe(2);
    expect(await read(alternate)).toMatchObject({
      id: alternate,
      offer_id: null,
      offer_id_text: '501',
      offer_id_kind: 'string',
      merchant_id: null,
      user_id: hex(12),
      user_id_kind: 'string',
      deeplink: null,
      click_date: null,
      click_date_kind: 'text',
      click_date_scalar: 'not-a-date',
      source: null,
      source_kind: 'number',
      source_number: '7',
      destination_url: null,
      destination_url_kind: 'null',
      destination_hash: null,
      destination_hash_kind: 'number',
      destination_hash_number: '12345',
      created_at: null,
      updated_at: null,
    });
  });

  it('stores null for every column an insert of only the id omits', async () => {
    const id = hex(1);
    await insert({ id });
    expect(await count()).toBe(1);
    const stored = await read(id);
    expect(stored.id).toBe(id);
    const cleared = Object.entries(stored).filter(
      ([column]) => column !== 'id',
    );
    expect(cleared.every(([, value]) => value === null)).toBe(true);
  });

  it('keeps click_date instants and the timestamps as the same UTC text', async () => {
    const id = hex(1);
    const click = '2026-11-18T17:00:00.000Z';
    const created = '2026-11-18T17:00:00.001Z';
    const updated = '2026-11-19T00:00:00.000Z';
    await insert({
      id,
      click_date: [click],
      click_date_kind: 'array',
      created_at: created,
      updated_at: updated,
    });
    expect(await count()).toBe(1);
    const stored = await read(id);
    expect(stored.click_date).toEqual([click]);
    expect(stored.created_at).toBe(created);
    expect(stored.updated_at).toBe(updated);
  });

  it('keeps an empty click_date list apart from a stored null and a missing list', async () => {
    await insert({ id: hex(1), click_date: [], click_date_kind: 'array' });
    await insert({ id: hex(2), click_date_kind: 'null' });
    await insert({ id: hex(3) });
    await insert({
      id: hex(4),
      click_date_kind: 'date',
      click_date_scalar: '2026-11-18T17:00:00.000Z',
    });
    expect(await count()).toBe(4);
    expect((await read(hex(1))).click_date).toEqual([]);
    expect((await read(hex(1))).click_date_kind).toBe('array');
    expect((await read(hex(2))).click_date).toBeNull();
    expect((await read(hex(2))).click_date_kind).toBe('null');
    expect((await read(hex(3))).click_date).toBeNull();
    expect((await read(hex(3))).click_date_kind).toBeNull();
    expect((await read(hex(4))).click_date).toBeNull();
    expect((await read(hex(4))).click_date_kind).toBe('date');
    expect((await read(hex(4))).click_date_scalar).toBe(
      '2026-11-18T17:00:00.000Z',
    );
  });

  it('keeps an objectid user and the same hex stored as text', async () => {
    const member = hex(11);
    await insert(
      without(
        identity({ id: hex(1), destination_hash: 'a'.repeat(64) }),
        'destination_hash',
        'destination_hash_kind',
      ),
    );
    await insert(
      without(
        identity({
          id: hex(2),
          user_id: member,
          user_id_kind: 'string',
        }),
        'destination_hash',
        'destination_hash_kind',
      ),
    );
    expect(await count()).toBe(2);
    expect((await read(hex(1))).user_id_kind).toBe('objectid');
    expect((await read(hex(2))).user_id).toBe(member);
    expect((await read(hex(2))).user_id_kind).toBe('string');
  });

  it('keeps a numeric offer id apart from the same digits as text', async () => {
    await insert(
      without(identity({ id: hex(1), offer_id: 501, offer_id_kind: 'number' })),
    );
    await insert(
      without(
        identity({ id: hex(2) }),
        'offer_id',
        'offer_id_kind',
        'destination_hash',
        'destination_hash_kind',
      ),
    );
    await insert({
      ...without(
        identity({ id: hex(3), offer_id_kind: 'string', offer_id_text: '501' }),
        'offer_id',
        'destination_hash',
        'destination_hash_kind',
      ),
    });
    expect(await count()).toBe(3);
    expect((await read(hex(1))).offer_id).toBe('501');
    expect((await read(hex(1))).offer_id_kind).toBe('number');
    expect((await read(hex(3))).offer_id).toBeNull();
    expect((await read(hex(3))).offer_id_text).toBe('501');
    expect((await read(hex(3))).offer_id_kind).toBe('string');
  });

  it('refuses a click_date kind that disagrees with the value', async () => {
    await expect(
      insert({ id: hex(1), click_date_kind: 'array' }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'deeplinks_click_date_kind_agrees',
    });
    expect(await count()).toBe(0);
    await expect(
      insert({
        id: hex(2),
        click_date: ['2026-11-18T17:00:00.000Z'],
        click_date_kind: 'null',
      }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'deeplinks_click_date_kind_agrees',
    });
    expect(await count()).toBe(0);
  });

  it('refuses a source kind that disagrees with the value, and NaN as a number', async () => {
    await expect(
      insert({ id: hex(1), source: 'involve', source_kind: 'null' }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'deeplinks_source_kind_agrees',
    });
    expect(await count()).toBe(0);
    await expect(
      pool.query(
        `INSERT INTO "${schema}"."deeplinks" (id, source_kind, source_number)
         VALUES ($1, 'number', 'NaN'::float8)`,
        [hex(2)],
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'deeplinks_source_number_finite',
    });
    expect(await count()).toBe(0);
  });

  it('refuses a destination hash kind and a destination url kind that disagree', async () => {
    await expect(
      insert({
        id: hex(1),
        destination_hash_kind: 'string',
      }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'deeplinks_destination_hash_kind_agrees',
    });
    expect(await count()).toBe(0);
    await expect(
      insert({
        id: hex(2),
        destination_url: '',
        destination_url_kind: 'null',
      }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'deeplinks_destination_url_kind_agrees',
    });
    expect(await count()).toBe(0);
    await expect(
      pool.query(
        `INSERT INTO "${schema}"."deeplinks"
           (id, destination_hash_kind, destination_hash_number)
         VALUES ($1, 'number', 'NaN'::float8)`,
        [hex(3)],
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'deeplinks_destination_hash_number_finite',
    });
    expect(await count()).toBe(0);
  });

  it('refuses a stored value whose kind was left absent', async () => {
    await expect(
      insert({ id: hex(1), source: 'involve' }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'deeplinks_source_kind_agrees',
    });
    await expect(
      insert({ id: hex(2), user_id: hex(11) }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'deeplinks_user_id_kind_agrees',
    });
    await expect(insert({ id: hex(3), offer_id: 501 })).rejects.toMatchObject({
      code: '23514',
      constraint: 'deeplinks_offer_id_kind_agrees',
    });
    await expect(
      insert({ id: hex(4), click_date: ['2026-11-18T17:00:00.000Z'] }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'deeplinks_click_date_kind_agrees',
    });
    await expect(
      insert({ id: hex(5), destination_url: 'https://shop.example.invalid/x' }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'deeplinks_destination_url_kind_agrees',
    });
    await expect(
      insert({ id: hex(6), destination_hash: 'abc' }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'deeplinks_destination_hash_kind_agrees',
    });
    expect(await count()).toBe(0);
  });

  it('refuses a user id kind and an offer id kind that disagree', async () => {
    await expect(
      insert({ id: hex(1), user_id_kind: 'objectid' }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'deeplinks_user_id_kind_agrees',
    });
    expect(await count()).toBe(0);
    await expect(
      insert({ id: hex(2), offer_id: 501, offer_id_kind: 'string' }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'deeplinks_offer_id_kind_agrees',
    });
    expect(await count()).toBe(0);
  });

  it('refuses a second row with the same id, and a null id', async () => {
    const id = hex(1);
    await insert({ id });
    expect(await count()).toBe(1);
    await expect(
      insert({ id, deeplink: 'https://invol.co/same-id' }),
    ).rejects.toMatchObject({
      code: '23505',
      constraint: 'deeplinks_pkey',
    });
    expect(await count()).toBe(1);
    await expect(
      pool.query(`INSERT INTO "${schema}"."deeplinks" (id) VALUES ($1)`, [
        null,
      ]),
    ).rejects.toMatchObject({ code: '23502' });
    expect(await count()).toBe(1);
  });

  it('refuses a fractional offer id and merchant id bound by node-pg', async () => {
    await expect(
      insert({ id: hex(1), offer_id: 501.5, offer_id_kind: 'number' }),
    ).rejects.toMatchObject({ code: '22P02' });
    expect(await count()).toBe(0);
    await expect(
      insert({ id: hex(2), merchant_id: 9001.5 }),
    ).rejects.toMatchObject({ code: '22P02' });
    expect(await count()).toBe(0);
  });

  it('stores click_date as timestamptz[]', async () => {
    const result = await pool.query(
      `SELECT format_type(a.atttypid, a.atttypmod) AS type
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1
          AND t.relname = 'deeplinks'
          AND a.attname = 'click_date'`,
      [schema],
    );
    expect(result.rows).toEqual([{ type: 'timestamp with time zone[]' }]);
  });

  it('pins every kind check branch by the stored row or by 23514', async () => {
    let seen = 0;
    let n = 0;
    for (const probe of kindProbes()) {
      const id = hex(4_000 + n);
      n += 1;
      let refusal: { code?: string; constraint?: string } | null = null;
      try {
        await insert({ id, ...probe.row });
      } catch (error) {
        refusal = error as { code?: string; constraint?: string };
      }
      if (probe.allow) {
        expect({ label: probe.label, refusal }).toEqual({
          label: probe.label,
          refusal: null,
        });
        seen += 1;
        expect(await count()).toBe(seen);
        expect({
          label: probe.label,
          ...fieldsOf(await read(id)),
        }).toEqual({
          label: probe.label,
          ...expectedBack(probe.row),
        });
      } else {
        expect({
          label: probe.label,
          code: refusal?.code,
          constraint: refusal?.constraint,
        }).toEqual({
          label: probe.label,
          code: '23514',
          constraint: probe.check,
        });
        expect(await count()).toBe(seen);
      }
    }
  });

  it('has no column for the Mongoose version key or for an undeclared key', async () => {
    const result = await pool.query(
      `SELECT column_name
         FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'deeplinks'`,
      [schema],
    );
    const names = (result.rows as Array<{ column_name: string }>).map(
      (row) => row.column_name,
    );
    expect(names).not.toContain('__v');
    expect(names).not.toContain('legacy_note');
  });
});
