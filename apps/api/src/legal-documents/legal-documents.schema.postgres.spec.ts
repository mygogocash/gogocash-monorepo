import type { Pool } from 'pg';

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
  console.warn(`[legal documents schema] skipped: ${skipReason}`);
}

const DOCUMENTS = 'legal_documents';
const REVISIONS = 'legal_document_revisions';
const TABLES = [DOCUMENTS, REVISIONS] as const;
const INSTANT = 'timestamp with time zone';
const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
const TYPES = ['general', 'terms_of_service', 'privacy_notice'] as const;
const STATUSES = ['draft', 'scheduled', 'published', 'cancelled'] as const;

type Table = (typeof TABLES)[number];
type Column = readonly [
  name: string,
  type: string,
  collation: string | null,
  required?: true,
  identity?: 'a',
];
type Row = Record<string, unknown>;
type Refusal = { code: string; constraint?: string };

const COLUMNS = {
  [DOCUMENTS]: [
    ['id', 'text', 'C', true],
    ['slug', 'text', 'C', true],
    ['type', 'text', 'C', true],
    ['singleton_key', 'text', 'C'],
    ['market', 'text', 'C'],
    ['revision', 'integer', null, true],
    ['archived_at', INSTANT, null],
    ['archived_at_is_null', 'boolean', null],
    ['archived_by', 'text', 'default'],
    ['mongo_version', 'integer', null],
    ['created_at', INSTANT, null],
    ['updated_at', INSTANT, null],
  ],
  [REVISIONS]: [
    ['id', 'text', 'C', true],
    ['slug', 'text', 'C', true],
    ['type', 'text', 'C', true],
    ['title', 'text', 'default'],
    ['title_kind', 'text', 'C', true],
    ['title_number', 'jsonb', null],
    ['version', 'text', 'C', true],
    ['effective_at', INSTANT, null],
    ['effective_at_kind', 'text', 'C', true],
    ['effective_at_text', 'text', 'default'],
    ['markdown', 'text', 'default', true],
    ['content_sha256', 'text', 'C', true],
    ['publication_status', 'text', 'C', true],
    ['revision', 'integer', null, true],
    ['navigation', 'jsonb', null, true],
    ['created_by', 'text', 'default'],
    ['updated_by', 'text', 'default'],
    ['published_at', INSTANT, null],
    ['published_by', 'text', 'default'],
    ['publish_request_key', 'text', 'C'],
    ['publish_payload_hash', 'text', 'C'],
    ['cancelled_at', INSTANT, null],
    ['cancelled_by', 'text', 'default'],
    ['cancellation_reason', 'text', 'default'],
    ['mongo_version', 'integer', null],
    ['created_at', INSTANT, null],
    ['updated_at', INSTANT, null],
    ['write_order', 'bigint', null, true, 'a'],
  ],
} as const satisfies Record<Table, readonly Column[]>;

const NAVIGATION = {
  profile: true,
  footer: false,
  label_en: ' Notes ',
  label_th: ' ข้อความ ',
  order: 17,
};

function id(n: number): string {
  return `64b0d000000000000000${n.toString(16).padStart(4, '0')}`;
}

function document(n: number, patch: Row = {}): Row {
  return {
    id: id(n),
    slug: `definition-${n}`,
    type: 'general',
    revision: 4,
    ...patch,
  };
}

function revision(n: number, patch: Row = {}): Row {
  return {
    id: id(n),
    slug: `revision-${n}`,
    type: 'general',
    title: 'Synthetic title',
    title_kind: 'string',
    version: '1.0',
    effective_at: '2026-10-01T03:04:05.123Z',
    effective_at_kind: 'date',
    markdown: '# Synthetic body',
    content_sha256: 'a'.repeat(64),
    publication_status: 'published',
    revision: 5,
    navigation: NAVIGATION,
    ...patch,
  };
}

const check = (constraint: string): Refusal => ({ code: '23514', constraint });
const unique = (constraint: string): Refusal => ({ code: '23505', constraint });

describeLive('legal document tables on PostgreSQL (#6411 Part 5a)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let expected: Record<Table, Row[]>;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('legaldocuments');
    pool = server.newPool(1);
    await applyAllMigrations(pool, schema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(() => {
    expected = { [DOCUMENTS]: [], [REVISIONS]: [] };
  });

  function relation(table: Table): string {
    return `"${schema}".${table}`;
  }

  async function resetRows(): Promise<void> {
    await pool.query(
      `TRUNCATE ${relation(DOCUMENTS)}, ${relation(REVISIONS)} RESTART IDENTITY`,
    );
  }

  async function expectRows(table: Table): Promise<void> {
    const columns: readonly Column[] = COLUMNS[table];
    const projection = columns
      .filter(([name]) => name !== 'write_order')
      .map(([name, type]) =>
        type === INSTANT
          ? `to_char(${name} AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS ${name}`
          : name,
      );
    const { rows, rowCount } = await pool.query(
      `SELECT ${projection.join(', ')} FROM ${relation(table)} ORDER BY id`,
    );
    expect(rowCount).toBe(expected[table].length);
    expect(rows).toEqual(expected[table]);
  }

  async function insert(
    table: Table,
    row: Row,
    outcome: 'accepted' | Refusal = 'accepted',
  ): Promise<void> {
    const columns: readonly Column[] = COLUMNS[table];
    const names = Object.keys(row);
    const placeholders = names.map((name, i) => {
      const type = columns.find(([column]) => name === column)?.[1];
      return `$${i + 1}${type === INSTANT ? '::timestamptz' : ''}`;
    });
    const receipt = await pool
      .query(
        `INSERT INTO ${relation(table)} (${names.join(', ')}) VALUES (${placeholders.join(', ')})`,
        Object.values(row),
      )
      .then(
        () => 'accepted',
        ({ code, constraint }: Refusal) => ({
          code,
          ...(constraint ? { constraint } : {}),
        }),
      );
    expect(receipt).toEqual(outcome);
    if (outcome === 'accepted') {
      const stored = Object.fromEntries(
        columns
          .filter(([name]) => name !== 'write_order')
          .map(([name]) => [name, row[name] ?? null]),
      );
      expected[table].push(stored);
      expected[table].sort((a, b) => String(a.id).localeCompare(String(b.id)));
    }
    await expectRows(table);
  }

  it('pins every column type, collation, nullability, identity and lack of defaults', async () => {
    for (const table of TABLES) {
      const { rows } = await pool.query(
        `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
                co.collname AS collation, a.attnotnull AS required,
                a.attidentity AS identity, pg_get_expr(d.adbin, d.adrelid) AS "default"
           FROM pg_attribute a
           LEFT JOIN pg_collation co ON co.oid = a.attcollation
           LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
          WHERE a.attrelid = to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped
          ORDER BY a.attnum`,
        [relation(table)],
      );
      const columns: readonly Column[] = COLUMNS[table];
      expect(rows).toEqual(
        columns.map(
          ([name, type, collation, required = false, identity = '']) => ({
            name,
            type,
            collation,
            required,
            identity,
            default: null,
          }),
        ),
      );
    }
  });

  it('pins every Mongo index twin by key order, uniqueness and predicate', async () => {
    const { rows } = await pool.query(
      `SELECT c.relname AS name, i.indisunique AS "unique", i.indisprimary AS "primary",
              i.indnullsnotdistinct AS "nullsNotDistinct",
              ARRAY(SELECT pg_get_indexdef(i.indexrelid, k, true)
                           || CASE WHEN i.indoption[k - 1] & 1 = 1 THEN ' DESC' ELSE '' END
                      FROM generate_series(1, i.indnkeyatts) k) AS keys,
              pg_get_expr(i.indpred, i.indrelid) AS predicate
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE i.indrelid IN (to_regclass($1), to_regclass($2))
        ORDER BY c.relname COLLATE "C"`,
      TABLES.map(relation),
    );
    expect(rows).toEqual([
      {
        name: 'legal_document_revisions_pkey',
        unique: true,
        primary: true,
        nullsNotDistinct: false,
        keys: ['id'],
        predicate: null,
      },
      {
        name: 'legal_documents_pkey',
        unique: true,
        primary: true,
        nullsNotDistinct: false,
        keys: ['id'],
        predicate: null,
      },
      {
        name: 'slug_1',
        unique: false,
        primary: false,
        nullsNotDistinct: false,
        keys: ['slug'],
        predicate: null,
      },
      {
        name: 'slug_1_publication_status_1_effective_at_-1__id_-1',
        unique: false,
        primary: false,
        nullsNotDistinct: false,
        keys: ['slug', 'publication_status', 'effective_at DESC', 'id DESC'],
        predicate: null,
      },
      {
        name: 'type_1_publication_status_1_effective_at_-1__id_-1',
        unique: false,
        primary: false,
        nullsNotDistinct: false,
        keys: ['type', 'publication_status', 'effective_at DESC', 'id DESC'],
        predicate: null,
      },
      {
        name: 'uniq_editable_legal_draft_per_slug',
        unique: true,
        primary: false,
        nullsNotDistinct: true,
        keys: ['slug'],
        predicate: "(publication_status = 'draft'::text)",
      },
      {
        name: 'uniq_legal_document_singleton_market',
        unique: true,
        primary: false,
        nullsNotDistinct: true,
        keys: ['singleton_key', 'market'],
        predicate: '(singleton_key IS NOT NULL)',
      },
      {
        name: 'uniq_legal_document_slug',
        unique: true,
        primary: false,
        nullsNotDistinct: true,
        keys: ['slug'],
        predicate: null,
      },
      {
        name: 'uniq_legal_document_version',
        unique: true,
        primary: false,
        nullsNotDistinct: true,
        keys: ['slug', 'version'],
        predicate: null,
      },
      {
        name: 'uniq_legal_publish_request_key',
        unique: true,
        primary: false,
        nullsNotDistinct: true,
        keys: ['publish_request_key'],
        predicate: '(publish_request_key IS NOT NULL)',
      },
    ]);
  });

  it.each(TABLES)(
    'fences duplicate ids and refuses each malformed id on %s',
    async (table) => {
      await resetRows();
      const input = table === DOCUMENTS ? document : revision;
      await insert(table, input(1));
      await insert(table, input(2, { id: id(1) }), unique(`${table}_pkey`));
      await insert(table, input(2, { id: null }), {
        code: '23502',
      });
      for (const invalid of [
        id(2).slice(1),
        `a${id(2)}`,
        id(2).toUpperCase(),
        ` ${id(2)}`,
        `${id(2)} `,
        `not-${id(2)}-id`,
        `g${id(2).slice(1)}`,
      ]) {
        await insert(
          table,
          input(2, { id: invalid }),
          check(`${table}_id_objectid`),
        );
      }
      await insert(table, input(2, { id: 'f'.repeat(24) }));
      await insert(table, input(3, { id: '0'.repeat(24) }));
    },
  );

  it('fences exact slugs and singleton-market pairs including the base market', async () => {
    await resetRows();
    const terms = {
      type: 'terms_of_service',
      singleton_key: 'terms_of_service',
    };
    const privacy = { type: 'privacy_notice', singleton_key: 'privacy_notice' };
    await insert(
      DOCUMENTS,
      document(1, { ...terms, slug: 'terms-ph', market: 'PH' }),
    );
    await insert(DOCUMENTS, document(2, { ...terms, market: 'ph' }));
    await insert(DOCUMENTS, document(3, { ...privacy, market: 'PH' }));
    await insert(DOCUMENTS, document(4, { market: 'PH' }));
    await insert(DOCUMENTS, document(5, { market: 'PH' }));
    await insert(DOCUMENTS, document(6, terms));
    await insert(DOCUMENTS, document(7, privacy));
    await insert(DOCUMENTS, document(8, { slug: 'terms-ph-extra' }));
    await insert(DOCUMENTS, document(9, { slug: 'TERMS-PH' }));
    await insert(
      DOCUMENTS,
      document(10, { singleton_key: null, market: 'PH' }),
    );
    await insert(
      DOCUMENTS,
      document(11, { slug: 'terms-ph' }),
      unique('uniq_legal_document_slug'),
    );
    for (const patch of [
      terms,
      privacy,
      { ...terms, market: 'PH' },
      { ...privacy, market: 'PH' },
    ]) {
      await insert(
        DOCUMENTS,
        document(11, patch),
        unique('uniq_legal_document_singleton_market'),
      );
    }
  });

  it('fences exact slug-version pairs, sparse request keys and editable drafts', async () => {
    await resetRows();
    const slug = 'policy';
    const draft = { publication_status: 'draft' };
    await insert(
      REVISIONS,
      revision(1, { slug, version: 'A', publish_request_key: 'request' }),
    );
    await insert(
      REVISIONS,
      revision(2, { slug, version: 'a', publish_request_key: 'Request' }),
    );
    await insert(REVISIONS, revision(3, { ...draft, slug, version: 'B' }));
    await insert(
      REVISIONS,
      revision(4, { ...draft, slug: 'policy-extra', version: 'A' }),
    );
    await insert(
      REVISIONS,
      revision(5, { ...draft, slug: 'POLICY', version: 'A' }),
    );
    await insert(
      REVISIONS,
      revision(6, {
        slug,
        version: 'A-extra',
        publish_request_key: 'request-extra',
      }),
    );
    await insert(
      REVISIONS,
      revision(7, { slug, version: ' A ', publish_request_key: ' request ' }),
    );
    await insert(REVISIONS, revision(8, { publish_request_key: null }));
    await insert(REVISIONS, revision(9, { publish_request_key: null }));
    await insert(REVISIONS, revision(10, { publish_request_key: '' }));
    await insert(
      REVISIONS,
      revision(11, { slug, version: 'A' }),
      unique('uniq_legal_document_version'),
    );
    await insert(
      REVISIONS,
      revision(11, { publish_request_key: 'request' }),
      unique('uniq_legal_publish_request_key'),
    );
    await insert(
      REVISIONS,
      revision(11, { publish_request_key: '' }),
      unique('uniq_legal_publish_request_key'),
    );
    await insert(
      REVISIONS,
      revision(11, { ...draft, slug, version: 'C' }),
      unique('uniq_editable_legal_draft_per_slug'),
    );
  });

  it('accepts each closed type and status and fences the length and hash edges', async () => {
    await resetRows();
    for (const [i, type] of TYPES.entries()) {
      await insert(DOCUMENTS, document(i + 1, { type }));
      await insert(REVISIONS, revision(i + 1, { type }));
    }
    for (const [i, publication_status] of STATUSES.entries()) {
      await insert(REVISIONS, revision(i + 4, { publication_status }));
    }
    await insert(
      REVISIONS,
      revision(8, {
        cancellation_reason: 'r'.repeat(500),
        content_sha256: '0'.repeat(64),
        publish_payload_hash: 'f'.repeat(64),
      }),
    );
    await insert(
      DOCUMENTS,
      document(9, { type: 'GENERAL' }),
      check('legal_documents_type_known'),
    );
    await insert(
      REVISIONS,
      revision(9, { type: 'other' }),
      check('legal_document_revisions_type_known'),
    );
    await insert(
      REVISIONS,
      revision(9, { publication_status: 'pending' }),
      check('legal_document_revisions_status_known'),
    );
    await insert(
      REVISIONS,
      revision(9, { cancellation_reason: 'r'.repeat(501) }),
      check('legal_document_revisions_cancellation_reason_max'),
    );
    for (const column of ['content_sha256', 'publish_payload_hash']) {
      for (const value of [
        'a'.repeat(63),
        'a'.repeat(65),
        'F'.repeat(64),
        'g'.repeat(64),
        `x${'a'.repeat(64)}`,
        `${'a'.repeat(64)}x`,
        ` ${'a'.repeat(64)}`,
      ]) {
        await insert(
          REVISIONS,
          revision(9, { [column]: value }),
          check(`legal_document_revisions_${column}_shape`),
        );
      }
    }
  });

  it('preserves the raw publish re-check rows including kind and navigation', async () => {
    await resetRows();
    await insert(REVISIONS, revision(1, { title: '   ' }));
    await insert(
      REVISIONS,
      revision(2, {
        effective_at: null,
        effective_at_kind: 'string',
        effective_at_text: 'not-a-date',
      }),
    );
    await insert(
      REVISIONS,
      revision(3, { navigation: { ...NAVIGATION, label_en: '' } }),
    );
    await insert(
      REVISIONS,
      revision(4, { title: null, title_kind: 'number', title_number: 123 }),
    );
    await insert(REVISIONS, revision(5, { title: 'a'.repeat(201) }));
    await insert(REVISIONS, revision(6, { version: 'bad' }));
    const patches = [
      { profile: 'true' },
      { footer: 'false' },
      { label_en: 123 },
      { label_en: 'a'.repeat(121) },
      { label_th: 123 },
      { label_th: '   ' },
      { label_th: 'a'.repeat(121) },
      { order: 1.5 },
      { order: -1 },
      { order: 10001 },
    ];
    for (const [i, patch] of patches.entries()) {
      await insert(
        REVISIONS,
        revision(i + 7, { navigation: { ...NAVIGATION, ...patch } }),
      );
    }
  });

  it('refuses unknown, empty and contradictory kind-marker states', async () => {
    await resetRows();
    await insert(REVISIONS, revision(1));
    const badTitleRows = [
      { title_kind: 'other' },
      { title: null },
      { title_number: 123 },
      { title_kind: 'number', title: null },
      { title_kind: 'number', title_number: 123 },
      { title_kind: 'number', title: null, title_number: '"123"' },
      { title_kind: 'number', title: null, title_number: 'null' },
    ];
    for (const patch of badTitleRows) {
      await insert(
        REVISIONS,
        revision(2, patch),
        check('legal_document_revisions_title_shape'),
      );
    }
    const badEffectiveRows = [
      { effective_at_kind: 'other' },
      { effective_at: null },
      { effective_at_text: 'not-a-date' },
      { effective_at_kind: 'string', effective_at: null },
      { effective_at_kind: 'string', effective_at_text: 'not-a-date' },
    ];
    for (const patch of badEffectiveRows) {
      await insert(
        REVISIONS,
        revision(2, patch),
        check('legal_document_revisions_effective_at_shape'),
      );
    }
    for (const column of ['title_kind', 'effective_at_kind']) {
      await insert(REVISIONS, revision(2, { [column]: null }), {
        code: '23502',
      });
    }
  });

  it('distinguishes explicit archived null from a missing archive stamp', async () => {
    await resetRows();
    await insert(DOCUMENTS, document(1));
    await insert(
      DOCUMENTS,
      document(2, { archived_at: null, archived_at_is_null: true }),
    );
    await insert(
      DOCUMENTS,
      document(3, { archived_at_is_null: false }),
      check('legal_documents_archived_at_shape'),
    );
    await insert(
      DOCUMENTS,
      document(3, {
        archived_at: '2026-09-01T04:00:00.000Z',
        archived_at_is_null: true,
      }),
      check('legal_documents_archived_at_shape'),
    );
  });

  it.each(['Asia/Bangkok', 'UTC'])(
    'keeps distinguishing columns and omitted fields in a %s SQL session',
    async (zone) => {
      await resetRows();
      await pool.query("SELECT set_config('TimeZone', $1, false)", [zone]);
      await insert(
        DOCUMENTS,
        document(1, {
          slug: ' Terms-ph ',
          type: 'terms_of_service',
          singleton_key: 'terms_of_service',
          market: 'PH',
          archived_at: '2026-07-01T11:12:13.111Z',
          archived_by: 'archive-actor',
          mongo_version: 8,
          created_at: '2026-01-01T01:02:03.222Z',
          updated_at: '2026-08-01T04:05:06.333Z',
        }),
      );
      await insert(DOCUMENTS, document(2));
      await insert(
        REVISIONS,
        revision(1, {
          slug: ' Notes-ph ',
          title: ' Display title ',
          version: ' 2.7 ',
          created_by: 'create-actor',
          updated_by: 'update-actor',
          published_by: 'publish-actor',
          cancelled_by: 'cancel-actor',
          publication_status: 'cancelled',
          published_at: '2026-08-01T04:05:06.444Z',
          cancelled_at: '2026-09-01T07:08:09.555Z',
          publish_request_key: 'key-1',
          publish_payload_hash: 'b'.repeat(64),
          cancellation_reason: 'Synthetic cancellation',
          mongo_version: 9,
          created_at: '2026-05-01T01:02:03.666Z',
          updated_at: '2026-12-01T10:11:12.777Z',
        }),
      );
      await insert(
        REVISIONS,
        revision(2, {
          navigation: { label_en: 'Raw', label_th: 'ข้อความ', order: 2 },
        }),
      );
    },
  );

  it('assigns distinct insertion positions for an admin list timestamp tie', async () => {
    await resetRows();
    const fixture = { slug: 'tie', created_at: '2026-08-01T04:05:06.789Z' };
    await insert(REVISIONS, revision(2, fixture));
    await insert(REVISIONS, revision(1, { ...fixture, version: '1.1' }));
    const { rows } = await pool.query(
      `SELECT id, write_order::text AS write_order FROM ${relation(REVISIONS)}
       ORDER BY slug, created_at DESC, write_order`,
    );
    expect(rows).toEqual([
      { id: id(2), write_order: '1' },
      { id: id(1), write_order: '2' },
    ]);
  });
});
