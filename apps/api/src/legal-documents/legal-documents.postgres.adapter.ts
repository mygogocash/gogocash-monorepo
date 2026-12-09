import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  pgDirectDuplicateIn,
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import {
  isPostgresUniqueViolation,
  postgresDuplicateIn,
  postgresExecutorOf,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

function pgUniqueViolationIn(tx: TransactionToken, cause: unknown): Error {
  pgDirectDuplicateIn(tx, cause);
  return postgresDuplicateIn(tx, cause);
}

import { PUBLIC_STATUSES } from './legal-availability-readiness';
import {
  LegalDocumentsPort,
  type LegalArchivePatch,
  type LegalCancelPatch,
  type LegalDefinitionInsert,
  type LegalDraftPatch,
  type LegalPublishPatch,
  type LegalRevisionInsert,
  type MemberTermsAcceptance,
  type TermsAcceptanceInsert,
  type TermsDecisionInsert,
} from './legal-documents.port';
import { LEGAL_MARKET_VARIANT_SLUG_PATTERN } from './legal-locales';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;
const SHA256_LOWER_HEX = /^[a-f0-9]{64}$/;

export type LegalDocumentsPostgresTableSchemas = {
  documentsSchema?: string;
  revisionsSchema?: string;
  usersSchema?: string;
  acceptancesSchema?: string;
  decisionsSchema?: string;
};

type LegalDocumentSqlRow = {
  id: string;
  slug: string;
  type: string;
  singleton_key: string | null;
  market: string | null;
  revision: number;
  archived_at: Date | null;
  archived_at_is_null: boolean | null;
  archived_by: string | null;
  mongo_version: number | null;
  created_at: Date | null;
  updated_at: Date | null;
};

type LegalRevisionSqlRow = {
  id: string;
  slug: string;
  type: string;
  title: string | null;
  title_kind: string;
  title_number: unknown;
  version: string;
  effective_at: Date | null;
  effective_at_kind: string;
  effective_at_text: string | null;
  markdown: string;
  content_sha256: string;
  publication_status: string;
  revision: number;
  navigation: unknown;
  created_by: string | null;
  updated_by: string | null;
  published_at: Date | null;
  published_by: string | null;
  publish_request_key: string | null;
  publish_payload_hash: string | null;
  cancelled_at: Date | null;
  cancelled_by: string | null;
  cancellation_reason: string | null;
  mongo_version: number | null;
  created_at: Date | null;
  updated_at: Date | null;
};

type AvailabilitySqlRow = {
  slug: string;
  type: string;
  version: string;
  publication_status: string;
  effective_at: Date | null;
  effective_at_kind: string;
  effective_at_text: string | null;
  content_sha256: string;
};

type CurrentTermsSqlRow = {
  id: string;
  version: string;
  content_sha256: string;
  effective_at: Date;
};

const DOC_COLS = pgRaw(
  `id, slug, type, singleton_key, market, revision, archived_at,
   archived_at_is_null, archived_by, mongo_version, created_at, updated_at`,
);

const REV_COLS = pgRaw(
  `id, slug, type, title, title_kind, title_number, version,
   effective_at, effective_at_kind, effective_at_text, markdown,
   content_sha256, publication_status, revision, navigation, created_by,
   updated_by, published_at, published_by, publish_request_key,
   publish_payload_hash, cancelled_at, cancelled_by, cancellation_reason,
   mongo_version, created_at, updated_at`,
);

function publicStatusesSql(): PgSqlFragment {
  return pgSql`publication_status = ANY(${[...PUBLIC_STATUSES]}::text[])`;
}

function mapDocumentRow(row: LegalDocumentSqlRow): Record<string, unknown> {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    slug: row.slug,
    type: row.type,
  };
  if (row.singleton_key !== null) out.singleton_key = row.singleton_key;
  if (row.market !== null) out.market = row.market;
  out.revision = row.revision;
  if (row.archived_at !== null) {
    out.archived_at = row.archived_at;
  } else if (row.archived_at_is_null === true) {
    out.archived_at = null;
  }
  if (row.archived_by !== null) out.archived_by = row.archived_by;
  if (row.mongo_version !== null) out.__v = row.mongo_version;
  if (row.created_at !== null) out.createdAt = row.created_at;
  if (row.updated_at !== null) out.updatedAt = row.updated_at;
  return out;
}

function mapRevisionRow(row: LegalRevisionSqlRow): Record<string, unknown> {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    slug: row.slug,
    type: row.type,
    title: row.title_kind === 'number' ? row.title_number : row.title,
    version: row.version,
    effective_at:
      row.effective_at_kind === 'string'
        ? row.effective_at_text
        : row.effective_at,
    markdown: row.markdown,
    content_sha256: row.content_sha256,
    publication_status: row.publication_status,
    revision: row.revision,
    navigation: row.navigation,
  };
  if (row.created_by !== null) out.created_by = row.created_by;
  if (row.updated_by !== null) out.updated_by = row.updated_by;
  if (row.published_at !== null) out.published_at = row.published_at;
  if (row.published_by !== null) out.published_by = row.published_by;
  if (row.publish_request_key !== null) {
    out.publish_request_key = row.publish_request_key;
  }
  if (row.publish_payload_hash !== null) {
    out.publish_payload_hash = row.publish_payload_hash;
  }
  if (row.cancelled_at !== null) out.cancelled_at = row.cancelled_at;
  if (row.cancelled_by !== null) out.cancelled_by = row.cancelled_by;
  if (row.cancellation_reason !== null) {
    out.cancellation_reason = row.cancellation_reason;
  }
  if (row.mongo_version !== null) out.__v = row.mongo_version;
  if (row.created_at !== null) out.createdAt = row.created_at;
  if (row.updated_at !== null) out.updatedAt = row.updated_at;
  return out;
}

function mapAvailabilityRow(row: AvailabilitySqlRow): Record<string, unknown> {
  return {
    slug: row.slug,
    type: row.type,
    version: row.version,
    publication_status: row.publication_status,
    effective_at:
      row.effective_at_kind === 'string'
        ? row.effective_at_text
        : row.effective_at,
    content_sha256: row.content_sha256,
  };
}

/**
 * `LegalDocumentsPort` on PostgreSQL via direct `pg` (`pg-sql.ts`), backed by
 * `0039_legal_documents.sql`, `0044_terms_and_config_tables.sql`, and
 * `0005_core_users.sql`.
 */
@Injectable()
export class PostgresLegalDocumentsAdapter extends LegalDocumentsPort {
  private readonly db: PgQueryExecutor;
  private readonly documentsTable: PgRawSql;
  private readonly revisionsTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly acceptancesTable: PgRawSql;
  private readonly decisionsTable: PgRawSql;

  constructor(
    connection: PgConnection,
    schema?: string,
    tables?: LegalDocumentsPostgresTableSchemas,
  ) {
    super();
    this.db = toPgExecutor(connection);
    this.documentsTable = pgTable(
      'legal_documents',
      tables?.documentsSchema ?? schema,
    );
    this.revisionsTable = pgTable(
      'legal_document_revisions',
      tables?.revisionsSchema ?? schema,
    );
    this.usersTable = pgTable('users', tables?.usersSchema ?? schema);
    this.acceptancesTable = pgTable(
      'terms_acceptances',
      tables?.acceptancesSchema ?? schema,
    );
    this.decisionsTable = pgTable(
      'terms_decisions',
      tables?.decisionsSchema ?? schema,
    );
  }

  async listActiveSlugs(): Promise<Array<{ slug: string }>> {
    const rows = await this.db.query<{ id: string; slug: string }>(
      pgSql`SELECT id, slug
            FROM ${this.documentsTable}
            WHERE archived_at IS NULL`,
    );
    return rows.map((row) => ({
      _id: new Types.ObjectId(row.id),
      slug: row.slug,
    }));
  }

  async findPublicVersion(
    slug: string,
    version: string,
    now: Date,
  ): Promise<Record<string, unknown> | null> {
    const row = await this.db.queryOne<LegalRevisionSqlRow>(
      pgSql`SELECT ${REV_COLS}
            FROM ${this.revisionsTable}
            WHERE slug = ${slug}
              AND version = ${version}
              AND ${publicStatusesSql()}
              AND effective_at <= ${now.toISOString()}::timestamptz
            LIMIT 1`,
    );
    return row ? mapRevisionRow(row) : null;
  }

  async listAdminDocuments(): Promise<Record<string, unknown>[]> {
    const rows = await this.db.query<LegalDocumentSqlRow>(
      pgSql`SELECT ${DOC_COLS}
            FROM ${this.documentsTable}
            ORDER BY slug COLLATE "C" ASC`,
    );
    return rows.map(mapDocumentRow);
  }

  async listAdminRevisions(): Promise<Record<string, unknown>[]> {
    const rows = await this.db.query<LegalRevisionSqlRow>(
      pgSql`SELECT ${REV_COLS}
            FROM ${this.revisionsTable}
            ORDER BY slug COLLATE "C" ASC, created_at DESC NULLS LAST, write_order ASC`,
    );
    return rows.map(mapRevisionRow);
  }

  async findLatestPublicRevision(
    slug: string,
  ): Promise<Record<string, unknown> | null> {
    const row = await this.db.queryOne<LegalRevisionSqlRow>(
      pgSql`SELECT ${REV_COLS}
            FROM ${this.revisionsTable}
            WHERE slug = ${slug}
              AND ${publicStatusesSql()}
            ORDER BY effective_at DESC NULLS LAST, id COLLATE "C" DESC
            LIMIT 1`,
    );
    return row ? mapRevisionRow(row) : null;
  }

  async findCurrentPublicRevision(
    slug: string,
    now: Date,
  ): Promise<Record<string, unknown> | null> {
    const row = await this.db.queryOne<LegalRevisionSqlRow>(
      pgSql`SELECT ${REV_COLS}
            FROM ${this.revisionsTable}
            WHERE slug = ${slug}
              AND ${publicStatusesSql()}
              AND effective_at <= ${now.toISOString()}::timestamptz
            ORDER BY effective_at DESC, id COLLATE "C" DESC
            LIMIT 1`,
    );
    return row ? mapRevisionRow(row) : null;
  }

  async findActiveDefinition(
    slug: string,
  ): Promise<Record<string, unknown> | null> {
    const row = await this.db.queryOne<LegalDocumentSqlRow>(
      pgSql`SELECT ${DOC_COLS}
            FROM ${this.documentsTable}
            WHERE slug = ${slug}
              AND archived_at IS NULL
            LIMIT 1`,
    );
    return row ? mapDocumentRow(row) : null;
  }

  async insertDefinition(
    doc: LegalDefinitionInsert,
    tx: TransactionToken,
  ): Promise<{ _id: unknown }> {
    const exec = postgresExecutorOf(tx);
    const id = new Types.ObjectId().toHexString();
    const now = new Date().toISOString();
    const archivedAtIsNull = doc.archived_at === null ? true : null;
    try {
      const inserted = await exec.queryOne<{ id: string }>(
        pgSql`INSERT INTO ${this.documentsTable} (
                id, slug, type, singleton_key, market, revision,
                archived_at, archived_at_is_null, archived_by,
                mongo_version, created_at, updated_at
              ) VALUES (
                ${id}, ${doc.slug}, ${doc.type},
                ${doc.singleton_key ?? null}, ${doc.market ?? null},
                ${doc.revision},
                NULL, ${archivedAtIsNull}, NULL,
                0, ${now}::timestamptz, ${now}::timestamptz
              )
              RETURNING id`,
      );
      if (!inserted) {
        throw new Error('insertDefinition returned no row');
      }
      return { _id: new Types.ObjectId(inserted.id) };
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        throw pgUniqueViolationIn(tx, error);
      }
      throw error;
    }
  }

  async insertRevision(
    doc: LegalRevisionInsert,
    tx: TransactionToken,
  ): Promise<Record<string, unknown>> {
    const exec = postgresExecutorOf(tx);
    const id = new Types.ObjectId().toHexString();
    const now = new Date().toISOString();
    try {
      const inserted = await exec.queryOne<LegalRevisionSqlRow>(
        pgSql`INSERT INTO ${this.revisionsTable} (
                id, slug, type, title, title_kind, title_number,
                version, effective_at, effective_at_kind, effective_at_text,
                markdown, content_sha256, publication_status, revision,
                navigation, created_by, updated_by, mongo_version,
                created_at, updated_at
              ) VALUES (
                ${id}, ${doc.slug}, ${doc.type}, ${doc.title}, 'string', NULL,
                ${doc.version}, ${doc.effective_at.toISOString()}::timestamptz,
                'date', NULL,
                ${doc.markdown}, ${doc.content_sha256}, ${doc.publication_status},
                ${doc.revision}, ${JSON.stringify(doc.navigation)}::jsonb,
                ${doc.created_by}, ${doc.updated_by}, 0,
                ${now}::timestamptz, ${now}::timestamptz
              )
              RETURNING ${REV_COLS}`,
      );
      if (!inserted) {
        throw new Error('insertRevision returned no row');
      }
      return mapRevisionRow(inserted);
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        throw pgUniqueViolationIn(tx, error);
      }
      throw error;
    }
  }

  async updateDraft(
    id: string,
    slug: string,
    expectedRevision: number,
    patch: LegalDraftPatch,
    tx: TransactionToken,
  ): Promise<Record<string, unknown> | null> {
    if (!OBJECT_ID_HEX.test(id)) return null;
    const exec = postgresExecutorOf(tx);
    const sets: PgSqlFragment[] = [
      pgSql`updated_by = ${patch.updated_by}`,
      pgSql`revision = revision + 1`,
      pgSql`updated_at = ${new Date().toISOString()}::timestamptz`,
    ];
    if (patch.title !== undefined) {
      sets.push(
        pgSql`title = ${patch.title}`,
        pgSql`title_kind = 'string'`,
        pgSql`title_number = NULL`,
      );
    }
    if (patch.version !== undefined) {
      sets.push(pgSql`version = ${patch.version}`);
    }
    if (patch.effective_at !== undefined) {
      sets.push(
        pgSql`effective_at = ${patch.effective_at.toISOString()}::timestamptz`,
        pgSql`effective_at_kind = 'date'`,
        pgSql`effective_at_text = NULL`,
      );
    }
    if (patch.navigation !== undefined) {
      sets.push(pgSql`navigation = ${JSON.stringify(patch.navigation)}::jsonb`);
    }
    if (patch.markdown !== undefined) {
      sets.push(pgSql`markdown = ${patch.markdown}`);
    }
    if (patch.content_sha256 !== undefined) {
      sets.push(pgSql`content_sha256 = ${patch.content_sha256}`);
    }

    try {
      const updated = await exec.queryOne<LegalRevisionSqlRow>(
        pgSql`UPDATE ${this.revisionsTable}
              SET ${pgJoin(sets, ', ')}
              WHERE id = ${id.toLowerCase()}
                AND slug = ${slug}
                AND publication_status = 'draft'
                AND revision = ${expectedRevision}
              RETURNING ${REV_COLS}`,
      );
      return updated ? mapRevisionRow(updated) : null;
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        throw pgUniqueViolationIn(tx, error);
      }
      throw error;
    }
  }

  async findRevision(
    id: string,
    slug: string,
  ): Promise<Record<string, unknown> | null> {
    if (!OBJECT_ID_HEX.test(id)) return null;
    const row = await this.db.queryOne<LegalRevisionSqlRow>(
      pgSql`SELECT ${REV_COLS}
            FROM ${this.revisionsTable}
            WHERE id = ${id.toLowerCase()}
              AND slug = ${slug}
            LIMIT 1`,
    );
    return row ? mapRevisionRow(row) : null;
  }

  async publishDraft(
    id: string,
    slug: string,
    expectedRevision: number,
    patch: LegalPublishPatch,
    tx: TransactionToken,
  ): Promise<Record<string, unknown> | null> {
    if (!OBJECT_ID_HEX.test(id)) return null;
    const exec = postgresExecutorOf(tx);
    try {
      const updated = await exec.queryOne<LegalRevisionSqlRow>(
        pgSql`UPDATE ${this.revisionsTable}
              SET publication_status = ${patch.publication_status},
                  published_at = ${patch.published_at.toISOString()}::timestamptz,
                  published_by = ${patch.published_by},
                  publish_request_key = ${patch.publish_request_key},
                  publish_payload_hash = ${patch.publish_payload_hash},
                  revision = revision + 1,
                  updated_at = ${new Date().toISOString()}::timestamptz
              WHERE id = ${id.toLowerCase()}
                AND slug = ${slug}
                AND publication_status = 'draft'
                AND revision = ${expectedRevision}
              RETURNING ${REV_COLS}`,
      );
      return updated ? mapRevisionRow(updated) : null;
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        throw pgUniqueViolationIn(tx, error);
      }
      throw error;
    }
  }

  async cancelScheduled(
    slug: string,
    version: string,
    expectedRevision: number,
    now: Date,
    patch: LegalCancelPatch,
    tx: TransactionToken,
  ): Promise<Record<string, unknown> | null> {
    const exec = postgresExecutorOf(tx);
    const updated = await exec.queryOne<LegalRevisionSqlRow>(
      pgSql`UPDATE ${this.revisionsTable}
            SET publication_status = ${patch.publication_status},
                cancelled_at = ${patch.cancelled_at.toISOString()}::timestamptz,
                cancelled_by = ${patch.cancelled_by},
                cancellation_reason = ${patch.cancellation_reason},
                revision = revision + 1,
                updated_at = ${new Date().toISOString()}::timestamptz
            WHERE slug = ${slug}
              AND version = ${version}
              AND publication_status = 'scheduled'
              AND effective_at > ${now.toISOString()}::timestamptz
              AND revision = ${expectedRevision}
            RETURNING ${REV_COLS}`,
    );
    return updated ? mapRevisionRow(updated) : null;
  }

  async archiveDocument(
    slug: string,
    expectedRevision: number,
    patch: LegalArchivePatch,
    tx: TransactionToken,
  ): Promise<Record<string, unknown> | null> {
    const exec = postgresExecutorOf(tx);
    const updated = await exec.queryOne<LegalDocumentSqlRow>(
      pgSql`UPDATE ${this.documentsTable}
            SET archived_at = ${patch.archived_at.toISOString()}::timestamptz,
                archived_at_is_null = NULL,
                archived_by = ${patch.archived_by},
                revision = revision + 1,
                updated_at = ${new Date().toISOString()}::timestamptz
            WHERE slug = ${slug}
              AND type = 'general'
              AND archived_at IS NULL
              AND revision = ${expectedRevision}
            RETURNING ${DOC_COLS}`,
    );
    return updated ? mapDocumentRow(updated) : null;
  }

  async listAvailabilityRevisions(): Promise<Record<string, unknown>[]> {
    const rows = await this.db.query<AvailabilitySqlRow>(
      pgSql`SELECT slug, type, version, publication_status,
                   effective_at, effective_at_kind, effective_at_text,
                   content_sha256
            FROM ${this.revisionsTable}
            WHERE type IN ('terms_of_service', 'privacy_notice')`,
    );
    return rows.map(mapAvailabilityRow);
  }

  async findCurrentTerms(now: Date): Promise<Record<string, unknown> | null> {
    const row = await this.db.queryOne<CurrentTermsSqlRow>(
      pgSql`SELECT id, version, content_sha256, effective_at
            FROM ${this.revisionsTable}
            WHERE type = 'terms_of_service'
              AND slug !~ ${LEGAL_MARKET_VARIANT_SLUG_PATTERN.source}
              AND ${publicStatusesSql()}
              AND effective_at <= ${now.toISOString()}::timestamptz
            ORDER BY effective_at DESC, id COLLATE "C" DESC
            LIMIT 1`,
    );
    if (!row) return null;
    return {
      _id: new Types.ObjectId(row.id),
      version: row.version,
      content_sha256: row.content_sha256,
      effective_at: row.effective_at,
    };
  }

  async markMemberTermsAccepted(
    userId: string,
    accepted: MemberTermsAcceptance,
    tx: TransactionToken,
  ): Promise<boolean> {
    if (!SHA256_LOWER_HEX.test(accepted.content_sha256)) {
      throw new Error(
        'terms_content_sha256_accepted must be 64 lowercase hex characters',
      );
    }
    if (!OBJECT_ID_HEX.test(userId)) return false;
    const exec = postgresExecutorOf(tx);
    const updated = await exec.queryOne<{ id: string }>(
      pgSql`UPDATE ${this.usersTable}
            SET terms_version_accepted = ${accepted.version},
                terms_content_sha256_accepted = ${accepted.content_sha256},
                terms_accepted_at = ${accepted.accepted_at.toISOString()}::timestamptz,
                updated_at = ${new Date().toISOString()}::timestamptz
            WHERE id = ${userId.toLowerCase()}
            RETURNING id`,
    );
    return updated !== null;
  }

  async recordTermsAcceptance(
    acceptance: TermsAcceptanceInsert,
    tx: TransactionToken,
  ): Promise<void> {
    const exec = postgresExecutorOf(tx);
    const id = new Types.ObjectId().toHexString();
    try {
      await exec.execute(
        pgSql`INSERT INTO ${this.acceptancesTable} (
                id, user_id, version, content_sha256, accepted_at, source
              ) VALUES (
                ${id}, ${acceptance.user_id.toLowerCase()}, ${acceptance.version},
                ${acceptance.content_sha256},
                ${acceptance.accepted_at.toISOString()}::timestamptz,
                ${acceptance.source}
              )
              ON CONFLICT (user_id, version, content_sha256) DO NOTHING`,
      );
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        throw pgUniqueViolationIn(tx, error);
      }
      throw error;
    }
  }

  async appendTermsDecision(
    decision: TermsDecisionInsert,
    tx: TransactionToken | null,
  ): Promise<void> {
    const id = new Types.ObjectId().toHexString();
    const stmt = pgSql`INSERT INTO ${this.decisionsTable} (
        id, user_id, version, content_sha256, decision, decided_at, source
      ) VALUES (
        ${id}, ${decision.user_id.toLowerCase()}, ${decision.version},
        ${decision.content_sha256}, ${decision.decision},
        ${decision.decided_at.toISOString()}::timestamptz, ${decision.source}
      )`;
    if (tx === null) {
      await this.db.execute(stmt);
      return;
    }
    const exec = postgresExecutorOf(tx);
    try {
      await exec.execute(stmt);
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        throw pgUniqueViolationIn(tx, error);
      }
      throw error;
    }
  }
}
