import { duplicateFromPg } from "../errors.ts";
import { newDocumentId, nowMillis, nullPresent } from "../pg-native.ts";
import type { SqlClient, SqlParam } from "../sql.ts";
import {
  DEFAULT_NAVIGATION,
  type AcceptTermsInput,
  type ArchiveDocumentInput,
  type CancelScheduledInput,
  type CreateDocumentInput,
  type CreateNextDraftInput,
  type LegalDocumentRow,
  type LegalNavigation,
  type LegalRevisionRow,
  type LegalStore,
  type LegalType,
  type PublicationStatus,
  type PublishDraftInput,
  type UpdateDraftInput,
} from "./types.ts";

function asDate(value: unknown): Date {
  if (value instanceof Date) return value;
  if (typeof value === "string" || typeof value === "number") {
    return new Date(value);
  }
  throw new Error("DATE_CELL");
}

function optionalDate(value: unknown): Date | undefined {
  if (value === null || value === undefined) return undefined;
  return asDate(value);
}

function asNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") return Number(value);
  if (typeof value === "bigint") return Number(value);
  return 0;
}

function navigationOf(value: unknown): LegalNavigation {
  if (value !== null && typeof value === "object") {
    const row = value as Record<string, unknown>;
    return {
      profile: row.profile === true,
      footer: row.footer === true,
      label_en: typeof row.label_en === "string" ? row.label_en : "",
      label_th: typeof row.label_th === "string" ? row.label_th : "",
      order: asNumber(row.order),
    };
  }
  return { ...DEFAULT_NAVIGATION };
}

function documentFrom(row: Record<string, unknown>): LegalDocumentRow {
  const result: LegalDocumentRow = {
    _id: String(row.id),
    slug: String(row.slug),
    type: row.type as LegalType,
    revision: asNumber(row.revision),
    archived_at:
      row.archived_at === null || row.archived_at === undefined
        ? null
        : asDate(row.archived_at),
    createdAt: asDate(row.createdAt),
    updatedAt: asDate(row.updatedAt),
  };
  if (row.singleton_key !== null && row.singleton_key !== undefined) {
    result.singleton_key = String(row.singleton_key);
  }
  if (row.market !== null && row.market !== undefined) {
    result.market = String(row.market);
  }
  if (row.archived_by !== null && row.archived_by !== undefined) {
    result.archived_by = String(row.archived_by);
  }
  return result;
}

function revisionFrom(row: Record<string, unknown>): LegalRevisionRow {
  const result: LegalRevisionRow = {
    _id: String(row.id),
    slug: String(row.slug),
    type: row.type as LegalType,
    title: String(row.title),
    version: String(row.version),
    effective_at: asDate(row.effective_at),
    markdown: String(row.markdown),
    content_sha256: String(row.content_sha256),
    publication_status: row.publication_status as PublicationStatus,
    revision: asNumber(row.revision),
    navigation: navigationOf(row.navigation),
    created_by: String(row.created_by),
    updated_by: String(row.updated_by),
    createdAt: asDate(row.createdAt),
    updatedAt: asDate(row.updatedAt),
  };
  const publishedAt = optionalDate(row.published_at);
  if (publishedAt !== undefined) result.published_at = publishedAt;
  if (row.published_by !== null && row.published_by !== undefined) {
    result.published_by = String(row.published_by);
  }
  if (
    row.publish_request_key !== null &&
    row.publish_request_key !== undefined
  ) {
    result.publish_request_key = String(row.publish_request_key);
  }
  if (
    row.publish_payload_hash !== null &&
    row.publish_payload_hash !== undefined
  ) {
    result.publish_payload_hash = String(row.publish_payload_hash);
  }
  const cancelledAt = optionalDate(row.cancelled_at);
  if (cancelledAt !== undefined) result.cancelled_at = cancelledAt;
  if (row.cancelled_by !== null && row.cancelled_by !== undefined) {
    result.cancelled_by = String(row.cancelled_by);
  }
  if (
    row.cancellation_reason !== null &&
    row.cancellation_reason !== undefined
  ) {
    result.cancellation_reason = String(row.cancellation_reason);
  }
  return result;
}

function rethrow(error: unknown): never {
  throw duplicateFromPg(error) ?? error;
}

export class PostgresLegalStore implements LegalStore {
  private readonly sql: SqlClient;
  constructor(sql: SqlClient) {
    this.sql = sql;
  }

  async createDocument(input: CreateDocumentInput): Promise<LegalRevisionRow> {
    try {
      return await this.sql.transaction(async (tx) => {
        const now = nowMillis();
        const documentId = newDocumentId(now.getTime());
        const revisionId = newDocumentId(now.getTime() + 1);
        const singleton =
          input.type === "general" ? undefined : input.type;
        const present = nullPresent({ archived_at: null });
        const docParams: SqlParam[] = [
          documentId,
          input.slug,
          input.type,
          singleton ?? null,
          input.market ?? null,
          0,
          null,
          now,
          now,
          present,
        ];
        await tx.query(
          `INSERT INTO content.legal_documents
            (id, slug, type, singleton_key, market, revision, archived_at,
             "createdAt", "updatedAt", _null_present)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          docParams,
        );
        const nav = JSON.stringify(input.navigation);
        await tx.query(
          `INSERT INTO content.legal_document_revisions
            (id, slug, type, title, version, effective_at, markdown,
             content_sha256, publication_status, revision, navigation,
             navigation_ejson, navigation_state, created_by, updated_by,
             "createdAt", "updatedAt")
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'draft',0,$9::jsonb,$9::json,'value',
                   $10,$10,$11,$11)`,
          [
            revisionId,
            input.slug,
            input.type,
            input.title,
            input.version,
            nowMillis(input.effective_at),
            input.markdown,
            input.content_sha256,
            nav,
            input.actor_id,
            now,
          ],
        );
        const found = await tx.query<Record<string, unknown>>(
          `SELECT * FROM content.legal_document_revisions WHERE id = $1`,
          [revisionId],
        );
        return revisionFrom(found.rows[0]!);
      });
    } catch (error) {
      rethrow(error);
    }
  }

  async createNextDraft(
    input: CreateNextDraftInput,
  ): Promise<LegalRevisionRow> {
    try {
      return await this.sql.transaction(async (tx) => {
        const now = nowMillis();
        const revisionId = newDocumentId(now.getTime());
        const nav = JSON.stringify(input.navigation);
        await tx.query(
          `INSERT INTO content.legal_document_revisions
            (id, slug, type, title, version, effective_at, markdown,
             content_sha256, publication_status, revision, navigation,
             navigation_ejson, navigation_state, created_by, updated_by,
             "createdAt", "updatedAt")
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'draft',0,$9::jsonb,$9::json,'value',
                   $10,$10,$11,$11)`,
          [
            revisionId,
            input.slug,
            input.type,
            input.title,
            input.version,
            nowMillis(input.effective_at),
            input.markdown,
            input.content_sha256,
            nav,
            input.actor_id,
            now,
          ],
        );
        const found = await tx.query<Record<string, unknown>>(
          `SELECT * FROM content.legal_document_revisions WHERE id = $1`,
          [revisionId],
        );
        return revisionFrom(found.rows[0]!);
      });
    } catch (error) {
      rethrow(error);
    }
  }

  async updateDraft(
    input: UpdateDraftInput,
  ): Promise<LegalRevisionRow | null> {
    const now = nowMillis();
    const sets = [
      `updated_by = $1`,
      `revision = revision + 1`,
      `"updatedAt" = $2`,
    ];
    const params: SqlParam[] = [input.actor_id, now];
    const patch = input.patch;
    const add = (sql: string, value: SqlParam) => {
      params.push(value);
      sets.push(sql.replace("?", `$${params.length}`));
    };
    if (patch.title !== undefined) add(`title = ?`, patch.title);
    if (patch.version !== undefined) add(`version = ?`, patch.version);
    if (patch.effective_at !== undefined) {
      add(`effective_at = ?`, nowMillis(patch.effective_at));
    }
    if (patch.navigation !== undefined) {
      const nav = JSON.stringify(patch.navigation);
      params.push(nav);
      const n = params.length;
      sets.push(
        `navigation = $${n}::jsonb`,
        `navigation_ejson = $${n}::json`,
        `navigation_state = 'value'`,
      );
    }
    if (patch.markdown !== undefined) add(`markdown = ?`, patch.markdown);
    if (patch.content_sha256 !== undefined) {
      add(`content_sha256 = ?`, patch.content_sha256);
    }
    params.push(input.id, input.slug, input.expectedRevision);
    const idP = params.length - 2;
    const slugP = params.length - 1;
    const revP = params.length;
    try {
      const result = await this.sql.query<Record<string, unknown>>(
        `UPDATE content.legal_document_revisions SET ${sets.join(", ")}
         WHERE id = $${idP} AND slug = $${slugP}
           AND publication_status = 'draft' AND revision = $${revP}
         RETURNING *`,
        params,
      );
      const row = result.rows[0];
      return row === undefined ? null : revisionFrom(row);
    } catch (error) {
      rethrow(error);
    }
  }

  async publishDraft(
    input: PublishDraftInput,
  ): Promise<LegalRevisionRow | null> {
    try {
      return await this.sql.transaction(async (tx) => {
        const now = nowMillis(input.now);
        const current = await tx.query<Record<string, unknown>>(
          `SELECT * FROM content.legal_document_revisions
           WHERE id = $1 AND slug = $2 FOR UPDATE`,
          [input.id, input.slug],
        );
        const row = current.rows[0];
        if (row === undefined) return null;
        const effective = asDate(row.effective_at);
        const status =
          effective.getTime() > now.getTime() ? "scheduled" : "published";
        const result = await tx.query<Record<string, unknown>>(
          `UPDATE content.legal_document_revisions SET
             publication_status = $1,
             published_at = $2,
             published_by = $3,
             publish_request_key = $4,
             publish_payload_hash = $5,
             revision = revision + 1,
             "updatedAt" = $2
           WHERE id = $6 AND slug = $7
             AND publication_status = 'draft' AND revision = $8
           RETURNING *`,
          [
            status,
            now,
            input.actor_id,
            input.requestKey,
            input.payloadHash,
            input.id,
            input.slug,
            input.expectedRevision,
          ],
        );
        const updated = result.rows[0];
        return updated === undefined ? null : revisionFrom(updated);
      });
    } catch (error) {
      rethrow(error);
    }
  }

  async cancelScheduled(
    input: CancelScheduledInput,
  ): Promise<LegalRevisionRow | null> {
    const now = nowMillis(input.now);
    const result = await this.sql.query<Record<string, unknown>>(
      `UPDATE content.legal_document_revisions SET
         publication_status = 'cancelled',
         cancelled_at = $1,
         cancelled_by = $2,
         cancellation_reason = $3,
         revision = revision + 1,
         "updatedAt" = $1
       WHERE slug = $4 AND version = $5
         AND publication_status = 'scheduled'
         AND effective_at > $1 AND revision = $6
       RETURNING *`,
      [
        now,
        input.actor_id,
        input.reason,
        input.slug,
        input.version,
        input.expectedRevision,
      ],
    );
    const row = result.rows[0];
    return row === undefined ? null : revisionFrom(row);
  }

  async archiveDocument(
    input: ArchiveDocumentInput,
  ): Promise<LegalDocumentRow | null> {
    const now = nowMillis(input.now);
    const result = await this.sql.query<Record<string, unknown>>(
      `UPDATE content.legal_documents SET
         archived_at = $1,
         archived_by = $2,
         revision = revision + 1,
         "updatedAt" = $1
       WHERE slug = $3 AND type = 'general'
         AND archived_at IS NULL AND revision = $4
       RETURNING *`,
      [now, input.actor_id, input.slug, input.expectedRevision],
    );
    const row = result.rows[0];
    return row === undefined ? null : documentFrom(row);
  }

  async acceptTerms(input: AcceptTermsInput): Promise<void> {
    try {
      await this.sql.transaction(async (tx) => {
        const now = nowMillis(input.now);
        const user = await tx.query<Record<string, unknown>>(
          `UPDATE identity.users SET
             terms_version_accepted = $1,
             terms_content_sha256_accepted = $2,
             terms_accepted_at = $3,
             "updatedAt" = $3
           WHERE id = $4
           RETURNING id`,
          [input.version, input.contentSha256, now, input.userId],
        );
        if (user.rows[0] === undefined) throw new Error("USER_NOT_FOUND");
        const oid = JSON.stringify({ $oid: input.userId });
        try {
          await tx.query(
            `INSERT INTO identity.terms_acceptances
               (id, user_id, user_id_ejson, user_id_state, version,
                content_sha256, accepted_at, source)
             VALUES ($1, $2::jsonb, $2::json, 'value', $3, $4, $5,
                     'reauthenticated_acceptance')`,
            [
              newDocumentId(now.getTime()),
              oid,
              input.version,
              input.contentSha256,
              now,
            ],
          );
        } catch (error) {
          if (duplicateFromPg(error) === null) throw error;
        }
        await tx.query(
          `INSERT INTO identity.terms_decisions
             (id, user_id, user_id_ejson, user_id_state, version,
              content_sha256, decision, decided_at, source)
           VALUES ($1, $2::jsonb, $2::json, 'value', $3, $4, 'accepted', $5,
                   'reauthentication_notice')`,
          [
            newDocumentId(now.getTime() + 1),
            oid,
            input.version,
            input.contentSha256,
            now,
          ],
        );
      });
    } catch (error) {
      rethrow(error);
    }
  }

  async findRevision(id: string): Promise<LegalRevisionRow | null> {
    const result = await this.sql.query<Record<string, unknown>>(
      `SELECT * FROM content.legal_document_revisions WHERE id = $1`,
      [id],
    );
    const row = result.rows[0];
    return row === undefined ? null : revisionFrom(row);
  }

  async findDocument(slug: string): Promise<LegalDocumentRow | null> {
    const result = await this.sql.query<Record<string, unknown>>(
      `SELECT * FROM content.legal_documents WHERE slug = $1`,
      [slug],
    );
    const row = result.rows[0];
    return row === undefined ? null : documentFrom(row);
  }

  async insertUser(id: string): Promise<void> {
    const now = nowMillis();
    await this.sql.query(
      `INSERT INTO identity.users (id, "createdAt", "updatedAt")
       VALUES ($1, $2, $2)`,
      [id, now],
    );
  }

  async getUserTerms(id: string) {
    const result = await this.sql.query<Record<string, unknown>>(
      `SELECT terms_version_accepted, terms_content_sha256_accepted,
              terms_accepted_at
       FROM identity.users WHERE id = $1`,
      [id],
    );
    const row = result.rows[0];
    if (row === undefined) return null;
    return {
      terms_version_accepted:
        row.terms_version_accepted === null
          ? undefined
          : String(row.terms_version_accepted),
      terms_content_sha256_accepted:
        row.terms_content_sha256_accepted === null
          ? undefined
          : String(row.terms_content_sha256_accepted),
      terms_accepted_at: optionalDate(row.terms_accepted_at),
    };
  }

  async countDecisions(): Promise<number> {
    const result = await this.sql.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM identity.terms_decisions`,
    );
    return asNumber(result.rows[0]?.n);
  }
}
