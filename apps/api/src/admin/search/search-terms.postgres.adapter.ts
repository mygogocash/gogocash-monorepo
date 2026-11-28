import { randomBytes } from 'node:crypto';

import { raw, sqltag as sql } from '@prisma/client/runtime/client';
import { Types } from 'mongoose';

import type { PostgresTransactionClient } from 'src/data-access/postgres/transaction.postgres.adapter';

import {
  SearchTermsPort,
  type BlacklistEntryFields,
  type BlacklistImportResult,
  type BlacklistRow,
  type FeaturedTermFields,
  type FeaturedTermRow,
} from './search-terms.port';

/** A schema name is validated against this before it is written into a statement. */
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

const DATE_KEYS = new Set(['createdAt', 'updatedAt']);

/** The Prisma client members the adapter uses. */
export type SearchTermsPrisma = Pick<
  PostgresTransactionClient,
  '$queryRaw' | '$executeRaw'
>;

type Doc = Record<string, unknown>;

interface IdDoc {
  id: string;
  doc: unknown;
}

/**
 * `SearchTermsPort` on PostgreSQL through Prisma's raw client (#6417 Part
 * 4b), from `data-access/postgres/migrations/0017_search_terms.sql`. It does
 * the same as `MongoSearchTermsAdapter`. Today only tests build it: no
 * module provides it.
 *
 * `schema` is the schema to read and write when it is not the connection's
 * default. It is written into each statement as a quoted identifier, after it
 * matches `SCHEMA_NAME`.
 *
 * `@prisma/adapter-pg` 7.10.1 sends a bound `Date` as wall time with no
 * offset, so each instant is bound as ISO text and cast `::timestamptz`.
 * The answered row is `doc` (json). Dates in that json are ISO text and are
 * turned back into `Date` here. The timestamptz columns are only for
 * `ORDER BY` and for telling an unchanged import from a real touch, and that
 * comparison stays in SQL. Nothing here reads `AT TIME ZONE` into a `Date`.
 *
 * `listFeaturedTerms` sorts `sort_order ASC NULLS FIRST`, then `id`. There is
 * no secondary index: the collection has only `_id_`, and a missing or null
 * `sort_order` is NULL so it sorts first. `listBlacklist` sorts
 * `created_at DESC NULLS LAST`, then `id`, with no index on `created_at`.
 * A read or write by id is the primary key. `importBlacklist` matches
 * `term` with `=` on `uniq_search_blacklists_term` (COLLATE "C"). An existing
 * term changes only `updated_at`, and only when the new instant differs, so
 * a second write in the same millisecond is not a touch. The write has no
 * `updated_at <= EXCLUDED` guard: an earlier instant replaces the stored one.
 */
export class PostgresSearchTermsAdapter extends SearchTermsPort {
  private readonly featured: ReturnType<typeof raw>;
  private readonly blacklist: ReturnType<typeof raw>;

  constructor(
    private readonly prisma: SearchTermsPrisma,
    schema?: string,
  ) {
    super();
    if (schema !== undefined && !SCHEMA_NAME.test(schema)) {
      throw new Error('a schema name is lowercase letters, digits and _');
    }
    const qualify = (table: string) =>
      raw(schema ? `"${schema}".${table}` : table);
    this.featured = qualify('featured_search_terms');
    this.blacklist = qualify('search_blacklists');
  }

  async listFeaturedTerms(): Promise<FeaturedTermRow[]> {
    const rows = await this.prisma.$queryRaw<IdDoc[]>(
      sql`SELECT doc FROM ${this.featured}
          ORDER BY sort_order ASC NULLS FIRST, id`,
    );
    return rows.map((row) => reviveTermDocument(row.doc) as FeaturedTermRow);
  }

  async addFeaturedTerm(fields: FeaturedTermFields): Promise<FeaturedTermRow> {
    refuseEmptyTerm(fields.term);
    refuseNul(fields.term as string);
    const at = new Date();
    const id = new Types.ObjectId().toHexString();
    const doc: Doc = {
      term: fields.term,
      sort_order: fields.sort_order === undefined ? 0 : fields.sort_order,
      is_active: fields.is_active === undefined ? true : fields.is_active,
      _id: id,
      createdAt: at,
      updatedAt: at,
      __v: 0,
    };
    await this.insertFeatured(doc);
    return doc as FeaturedTermRow;
  }

  async featuredTerm(id: string): Promise<FeaturedTermRow | null> {
    const rows = await this.prisma.$queryRaw<IdDoc[]>(
      sql`SELECT doc FROM ${this.featured} WHERE id = ${id} ORDER BY id`,
    );
    const row = rows[0];
    return row ? (reviveTermDocument(row.doc) as FeaturedTermRow) : null;
  }

  async updateFeaturedTerm(
    id: string,
    fields: FeaturedTermFields,
  ): Promise<FeaturedTermRow | null> {
    if (typeof fields.term === 'string') refuseNul(fields.term);
    // Read, change only the given fields, write back if `doc` is still the
    // text we read. One retry covers a write that landed between them.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const found = await this.prisma.$queryRaw<Array<{ doc_text: string }>>(
        sql`SELECT doc::text AS doc_text
            FROM ${this.featured}
            WHERE id = ${id}
            ORDER BY id`,
      );
      const current = found[0];
      if (current === undefined) return null;
      const next = reviveTermDocument(JSON.parse(current.doc_text) as Doc);
      if (fields.term !== undefined) next.term = fields.term;
      if (fields.sort_order !== undefined) next.sort_order = fields.sort_order;
      if (fields.is_active !== undefined) next.is_active = fields.is_active;
      next.updatedAt = new Date();
      const written = await this.prisma.$queryRaw<IdDoc[]>(
        sql`UPDATE ${this.featured}
            SET term = ${textOrNull(next, 'term')},
                sort_order = ${numberOrNull(next, 'sort_order')}::double precision,
                created_at = ${timeOrNull(next, 'createdAt')}::timestamptz,
                updated_at = ${timeOrNull(next, 'updatedAt')}::timestamptz,
                doc = ${JSON.stringify(plainDocument(next))}::json
            WHERE id = ${id} AND doc::text = ${current.doc_text}
            RETURNING doc`,
      );
      const row = written[0];
      if (row !== undefined) {
        return reviveTermDocument(row.doc) as FeaturedTermRow;
      }
    }
    return null;
  }

  async deleteFeaturedTerm(id: string): Promise<void> {
    await this.prisma.$executeRaw(
      sql`DELETE FROM ${this.featured} WHERE id = ${id}`,
    );
  }

  async reorderFeaturedTerms(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const at = new Date();
    const iso = at.toISOString();
    for (let index = 0; index < ids.length; index += 1) {
      const sortPosition = index;
      const id = ids[index];
      const found = await this.prisma.$queryRaw<IdDoc[]>(
        sql`SELECT doc FROM ${this.featured} WHERE id = ${id} ORDER BY id`,
      );
      const current = found[0];
      if (current === undefined) continue;
      const next = reviveTermDocument(current.doc);
      next.sort_order = sortPosition;
      next.updatedAt = at;
      await this.prisma.$queryRaw(
        sql`UPDATE ${this.featured}
            SET sort_order = ${sortPosition}::double precision,
                updated_at = ${iso}::timestamptz,
                doc = ${JSON.stringify(plainDocument(next))}::json
            WHERE id = ${id}`,
      );
    }
  }

  async listBlacklist(): Promise<BlacklistRow[]> {
    const rows = await this.prisma.$queryRaw<IdDoc[]>(
      sql`SELECT doc FROM ${this.blacklist}
          ORDER BY created_at DESC NULLS LAST, id`,
    );
    return rows.map((row) => reviveTermDocument(row.doc) as BlacklistRow);
  }

  async addBlacklistEntry(fields: BlacklistEntryFields): Promise<BlacklistRow> {
    refuseEmptyTerm(fields.term);
    refuseNul(fields.term);
    const at = new Date();
    const id = new Types.ObjectId().toHexString();
    const doc: Doc = { term: fields.term };
    if (fields.reason !== undefined) doc.reason = fields.reason;
    doc._id = id;
    doc.createdAt = at;
    doc.updatedAt = at;
    doc.__v = 0;
    await this.insertBlacklist(doc);
    return doc as BlacklistRow;
  }

  async blacklistEntry(id: string): Promise<BlacklistRow | null> {
    const rows = await this.prisma.$queryRaw<IdDoc[]>(
      sql`SELECT doc FROM ${this.blacklist} WHERE id = ${id} ORDER BY id`,
    );
    const row = rows[0];
    return row ? (reviveTermDocument(row.doc) as BlacklistRow) : null;
  }

  async deleteBlacklistEntry(id: string): Promise<void> {
    await this.prisma.$executeRaw(
      sql`DELETE FROM ${this.blacklist} WHERE id = ${id}`,
    );
  }

  async importBlacklist(
    terms: readonly string[],
    reason: string,
  ): Promise<BlacklistImportResult> {
    if (terms.length === 0) return { inserted: 0, touched: 0 };
    let inserted = 0;
    let touched = 0;
    for (const raw of terms) {
      const term = coerceImportTerm(raw as unknown);
      const outcome = await this.importOne(term, reason);
      if (outcome === 'inserted') inserted += 1;
      else if (outcome === 'touched') touched += 1;
    }
    return { inserted, touched };
  }

  /** One import term. An existing row moves `updatedAt` only when the instant differs. */
  private async importOne(
    term: string,
    reason: string,
  ): Promise<'inserted' | 'touched' | 'same'> {
    const at = new Date();
    const iso = at.toISOString();
    const found = await this.prisma.$queryRaw<
      Array<IdDoc & { same_instant: boolean }>
    >(
      sql`SELECT id, doc,
                 updated_at IS NOT DISTINCT FROM ${iso}::timestamptz AS same_instant
          FROM ${this.blacklist}
          WHERE term = ${term}
          ORDER BY id`,
    );
    const current = found[0];
    if (current === undefined) {
      const id = mintedImportId(at);
      const doc: Doc = {
        term,
        reason,
        _id: id,
        createdAt: at,
        updatedAt: at,
        __v: 0,
      };
      await this.insertBlacklist(doc);
      return 'inserted';
    }
    if (current.same_instant === true) return 'same';
    const next = reviveTermDocument(current.doc);
    next.updatedAt = at;
    await this.prisma.$queryRaw(
      sql`UPDATE ${this.blacklist}
          SET updated_at = ${iso}::timestamptz,
              doc = ${JSON.stringify(plainDocument(next))}::json
          WHERE id = ${current.id}`,
    );
    return 'touched';
  }

  private async insertFeatured(doc: Doc): Promise<void> {
    await this.prisma.$executeRaw(
      sql`INSERT INTO ${this.featured}
            (id, term, sort_order, created_at, updated_at, doc)
          VALUES (
            ${String(doc._id)},
            ${textOrNull(doc, 'term')},
            ${numberOrNull(doc, 'sort_order')}::double precision,
            ${timeOrNull(doc, 'createdAt')}::timestamptz,
            ${timeOrNull(doc, 'updatedAt')}::timestamptz,
            ${JSON.stringify(plainDocument(doc))}::json
          )`,
    );
  }

  private async insertBlacklist(doc: Doc): Promise<void> {
    await this.prisma.$executeRaw(
      sql`INSERT INTO ${this.blacklist}
            (id, term, created_at, updated_at, doc)
          VALUES (
            ${String(doc._id)},
            ${textOrNull(doc, 'term')},
            ${timeOrNull(doc, 'createdAt')}::timestamptz,
            ${timeOrNull(doc, 'updatedAt')}::timestamptz,
            ${JSON.stringify(plainDocument(doc))}::json
          )`,
    );
  }
}

/** A missing or empty term is the schema's required-path refusal. */
function refuseEmptyTerm(term: string | undefined): void {
  if (term === undefined || term === null || term === '') {
    throw new Error('Path `term` is required.');
  }
}

/** PostgreSQL text refuses U+0000. The route's string check does not. */
function refuseNul(term: string): void {
  if (term.includes('\u0000')) {
    throw new Error('a term cannot contain a NUL character');
  }
}

/**
 * Mongoose casts a string path before the blacklist upsert. A number, boolean
 * or bigint becomes its text. An object or an array does not.
 */
function coerceImportTerm(value: unknown): string {
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  if (typeof value === 'string') {
    refuseNul(value);
    return value;
  }
  throw new Error('Cast to string failed');
}

/**
 * An id that sorts like a MongoDB ObjectId (seconds, then random bytes) and
 * does not move the ObjectId counter the recorded spec pins.
 */
function mintedImportId(at: Date): string {
  return (
    Math.floor(at.getTime() / 1000)
      .toString(16)
      .padStart(8, '0') + randomBytes(8).toString('hex')
  );
}

function textOrNull(row: Doc, key: string): string | null {
  if (!Object.prototype.hasOwnProperty.call(row, key)) return null;
  const value = row[key];
  if (typeof value !== 'string') return null;
  return value;
}

function numberOrNull(row: Doc, key: string): number | null {
  if (!Object.prototype.hasOwnProperty.call(row, key)) return null;
  const value = row[key];
  if (typeof value !== 'number') return null;
  return value;
}

function timeOrNull(row: Doc, key: string): string | null {
  if (!Object.prototype.hasOwnProperty.call(row, key)) return null;
  const value = row[key];
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}

/** The document as json text: dates are ISO strings, an ObjectId id is hex. */
export function plainDocument(row: Doc): Doc {
  const out: Doc = {};
  for (const [key, value] of Object.entries(row)) {
    if (value instanceof Date) out[key] = value.toISOString();
    else if (isObjectId(value)) out[key] = value.toHexString();
    else out[key] = value;
  }
  return out;
}

/** `doc` as the port answers it. `createdAt` and `updatedAt` are `Date` again. */
export function reviveTermDocument(value: unknown): Doc {
  const source =
    typeof value === 'string' ? (JSON.parse(value) as Doc) : (value as Doc);
  const out: Doc = {};
  for (const [key, item] of Object.entries(source)) {
    out[key] =
      DATE_KEYS.has(key) && typeof item === 'string' ? new Date(item) : item;
  }
  return out;
}

function isObjectId(value: unknown): value is { toHexString(): string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  );
}
