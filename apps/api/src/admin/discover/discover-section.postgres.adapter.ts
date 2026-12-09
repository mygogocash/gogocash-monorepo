import { randomBytes } from 'node:crypto';

import {
  pgRaw,
  pgSql,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  DiscoverSectionPort,
  type DiscoverSectionItemRow,
  type NewDiscoverSectionItem,
  type StoredDiscoverSection,
  type StoredDiscoverSectionRawItem,
  type StoredDiscoverSectionRow,
  type UpdateDiscoverSectionItem,
} from './discover-section.port';

/** A schema name is validated against this before it is written into a statement. */
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

/**
 * Instants are formatted as UTC `Z` text with `to_char` and parsed via `new Date`,
 * so reads produce identical instants in UTC and Asia/Bangkok.
 */
const READ_COLUMNS = pgRaw(
  'id, type, title, sort_order, is_active, items, ' +
    'to_char(created_at AT TIME ZONE \'UTC\', \'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"\') AS created_at, ' +
    'to_char(updated_at AT TIME ZONE \'UTC\', \'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"\') AS updated_at, ' +
    'version',
);

/** A row as the raw read returns it. `created_at` and `updated_at` are UTC text. */
type SectionSqlRow = {
  id: string;
  type: string;
  title: string;
  sort_order: number | string;
  is_active: boolean;
  items: unknown;
  created_at: string;
  updated_at: string;
  version: number | string | null;
};

/**
 * A 24-hex id in ObjectId shape: 8 hex Unix seconds from the bound instant,
 * then 8 random bytes. `stored()` in the contract harness orders by `seq`,
 * not by id. The time prefix still sorts like a MongoDB ObjectId minted at
 * the same instant, so a later read that orders by id keeps a fixture in front.
 */
function newSectionId(at: Date): string {
  return (
    Math.floor(at.getTime() / 1000)
      .toString(16)
      .padStart(8, '0') + randomBytes(8).toString('hex')
  );
}

/** MongoDB matches `items._id` strictly. `String(undefined)` is not that match. */
function itemIdMatches(
  item: StoredDiscoverSectionRawItem,
  itemId: string,
): boolean {
  return typeof item._id === 'string' && item._id === itemId;
}

function asItemRecords(value: unknown): StoredDiscoverSectionRawItem[] {
  const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value;
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (item): item is StoredDiscoverSectionRawItem =>
      item !== null && typeof item === 'object',
  );
}

function versionOf(value: number | string | null): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

function instantOf(value: string): Date {
  return new Date(value);
}

/** The wire row. Key order matches the recorded HTTP bodies. */
function toWireRow(row: SectionSqlRow): StoredDiscoverSectionRow {
  const version = versionOf(row.version);
  const wire: StoredDiscoverSectionRow = {
    _id: row.id,
    type: row.type,
    title: row.title,
    sort_order: Number(row.sort_order),
    is_active: row.is_active,
    items: asItemRecords(row.items),
    createdAt: instantOf(row.created_at),
    updatedAt: instantOf(row.updated_at),
  };
  if (version !== null) wire.__v = version;
  return wire;
}

/**
 * A guarded read. Item `_id` is omitted and the remaining fields are returned
 * in schema order, which is the order `toObject` gives the reorder.
 */
function toMappedSection(row: SectionSqlRow): StoredDiscoverSection {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    sort_order: Number(row.sort_order),
    is_active: row.is_active,
    items: asItemRecords(row.items).map((item) => ({
      offer_id: typeof item.offer_id === 'string' ? item.offer_id : '',
      sort_order: typeof item.sort_order === 'number' ? item.sort_order : 0,
      custom_title:
        typeof item.custom_title === 'string' ? item.custom_title : '',
    })),
    version: versionOf(row.version),
  };
}

/** Mongoose `required: true` on `offer_id` rejects an empty string. */
function assertReplaceItems(items: readonly DiscoverSectionItemRow[]): void {
  for (const item of items) {
    if (
      item === null ||
      typeof item !== 'object' ||
      typeof item.offer_id !== 'string' ||
      item.offer_id === ''
    ) {
      throw new Error('Discover section item failed validation');
    }
  }
}

function pushedItem(item: NewDiscoverSectionItem): DiscoverSectionItemRow {
  return {
    offer_id: item.offer_id,
    sort_order: 999,
    custom_title: item.custom_title || '',
  };
}

/**
 * `DiscoverSectionPort` on PostgreSQL via direct `pg` (`pg-sql`, #6417 Part 1a),
 * from `data-access/postgres/migrations/0016_discover_sections.sql`.
 * Matches `MongoDiscoverSectionAdapter`: one statement for each call that can be
 * one statement, every value a bound parameter, wired when `DATA_STORE=postgres`.
 *
 * `schema` is written into each statement as a quoted identifier after it
 * matches `SCHEMA_NAME`. Times are bound as `toISOString()::timestamptz`,
 * never `now()`, so a frozen test clock is the instant that is stored.
 * Every write sets `updated_at` from the bound instant with no `WHERE`, so an
 * equal or earlier instant still wins. `addItem` appends with `json_agg` over
 * `json_array_elements`, so a stored array whose text ends in whitespace still
 * accepts the next item. `items` stays `json` so each element's key order
 * comes back as stored.
 */
export class PostgresDiscoverSectionAdapter extends DiscoverSectionPort {
  private readonly db: PgPoolExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    if (schema !== undefined && !SCHEMA_NAME.test(schema)) {
      throw new Error('a schema name is lowercase letters, digits and _');
    }
    this.db = toPgPoolExecutor(connection);
    this.table = pgRaw(
      schema ? `"${schema}".discover_sections` : 'discover_sections',
    );
  }

  async listSections(): Promise<StoredDiscoverSectionRow[]> {
    const rows = await this.db.query<SectionSqlRow>(pgSql`
      SELECT ${READ_COLUMNS}
      FROM ${this.table}
      ORDER BY sort_order ASC, seq ASC
    `);
    return rows.map(toWireRow);
  }

  async findByType(type: string): Promise<StoredDiscoverSection | null> {
    const row = await this.db.queryOne<SectionSqlRow>(pgSql`
      SELECT ${READ_COLUMNS}
      FROM ${this.table}
      WHERE type = ${type}
      ORDER BY seq ASC
      LIMIT 1
    `);
    return row === null ? null : toMappedSection(row);
  }

  async findByTypeAndItem(
    type: string,
    itemId: string,
  ): Promise<StoredDiscoverSection | null> {
    const row = await this.db.queryOne<SectionSqlRow>(pgSql`
      SELECT ${READ_COLUMNS}
      FROM ${this.table}
      WHERE type = ${type}
        AND EXISTS (
          SELECT 1
          FROM json_array_elements(items) AS elem
          WHERE (elem->>'_id') COLLATE "C" = ${itemId}
        )
      ORDER BY seq ASC
      LIMIT 1
    `);
    return row === null ? null : toMappedSection(row);
  }

  async replaceItems(
    id: string,
    version: number | null,
    items: readonly DiscoverSectionItemRow[],
  ): Promise<'replaced' | 'stale'> {
    assertReplaceItems(items);
    const now = new Date().toISOString();
    const matchAnyVersion = version === null;
    const count = await this.db.execute(pgSql`
      UPDATE ${this.table}
      SET items = ${JSON.stringify(items)}::json,
          version = COALESCE(version, 0) + 1,
          updated_at = ${now}::timestamptz
      WHERE id = ${id}
        AND (
          ${matchAnyVersion}::boolean
          OR version = ${version}::int
        )
    `);
    return count === 1 ? 'replaced' : 'stale';
  }

  async addItem(
    type: string,
    item: NewDiscoverSectionItem,
  ): Promise<StoredDiscoverSectionRow | null> {
    const now = new Date();
    const iso = now.toISOString();
    const id = newSectionId(now);
    const items = JSON.stringify([pushedItem(item)]);
    const row = await this.db.queryOne<SectionSqlRow>(pgSql`
      INSERT INTO ${this.table} AS discover_sections
        (id, type, title, sort_order, is_active, items, version, created_at, updated_at)
      VALUES (
        ${id},
        ${type},
        ${type},
        0,
        true,
        ${items}::json,
        1,
        ${iso}::timestamptz,
        ${iso}::timestamptz
      )
      ON CONFLICT (type) DO UPDATE SET
        items = (
          SELECT COALESCE(json_agg(elem ORDER BY ord), '[]'::json)
          FROM (
            SELECT elem, ord
            FROM json_array_elements(discover_sections.items)
              WITH ORDINALITY AS existing(elem, ord)
            UNION ALL
            SELECT elem, ord + 1000000000
            FROM json_array_elements(EXCLUDED.items)
              WITH ORDINALITY AS added(elem, ord)
          ) AS combined
        ),
        version = COALESCE(discover_sections.version, 0) + 1,
        updated_at = EXCLUDED.updated_at
      RETURNING ${READ_COLUMNS}
    `);
    return row === null ? null : toWireRow(row);
  }

  async updateItem(
    type: string,
    itemId: string,
    data: UpdateDiscoverSectionItem,
  ): Promise<StoredDiscoverSectionRow | null> {
    return this.editSection(type, (row) => {
      const items = asItemRecords(row.items);
      const index = items.findIndex((item) => itemIdMatches(item, itemId));
      if (index < 0) return null;
      const next: StoredDiscoverSectionRawItem = { ...items[index] };
      if (data.custom_title !== undefined)
        next.custom_title = data.custom_title;
      if (data.sort_order !== undefined) next.sort_order = data.sort_order;
      const rewritten = items.slice();
      rewritten[index] = next;
      return rewritten;
    });
  }

  async removeItem(
    type: string,
    itemId: string,
  ): Promise<StoredDiscoverSectionRow | null> {
    return this.editSection(type, (row) =>
      asItemRecords(row.items).filter((item) => !itemIdMatches(item, itemId)),
    );
  }

  /**
   * Locks the section of this exact `type`, then writes `items` when `change`
   * returns an array. `null` from `change` writes nothing (the item was not
   * in the section). A failure of the read or of the write throws.
   */
  private async editSection(
    type: string,
    change: (row: SectionSqlRow) => StoredDiscoverSectionRawItem[] | null,
  ): Promise<StoredDiscoverSectionRow | null> {
    return this.db.runInPoolTransaction(
      async (tx) => {
        const row = await tx.queryOne<SectionSqlRow>(pgSql`
          SELECT ${READ_COLUMNS}
          FROM ${this.table}
          WHERE type = ${type}
          ORDER BY seq ASC
          LIMIT 1
          FOR UPDATE
        `);
        if (row === null) return null;
        const items = change(row);
        if (items === null) return null;
        const now = new Date().toISOString();
        const written = await tx.queryOne<SectionSqlRow>(pgSql`
          UPDATE ${this.table}
          SET items = ${JSON.stringify(items)}::json,
              updated_at = ${now}::timestamptz
          WHERE id = ${row.id}
            AND type = ${type}
          RETURNING ${READ_COLUMNS}
        `);
        if (written === null) {
          throw new Error('Discover section update did not return the row');
        }
        return toWireRow(written);
      },
      { lockTimeout: '5s', statementTimeoutMs: 10_000 },
    );
  }
}
