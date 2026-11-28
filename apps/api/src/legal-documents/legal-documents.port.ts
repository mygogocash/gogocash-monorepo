import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * The legal-documents draft and publish port (#6396 Part 7).
 *
 * Plain rows only. A write inside a transaction takes the token and meets a
 * unique index as `DuplicateKeyError`. Any other store error is rethrown.
 * A missing row is `null`. Lists keep today's order and send no limit.
 */
export interface LegalDefinitionInsert {
  slug: string;
  type: string;
  singleton_key?: string;
  market?: string;
  revision: number;
  archived_at: null;
}

export interface LegalRevisionInsert {
  slug: string;
  type: string;
  title: string;
  version: string;
  effective_at: Date;
  markdown: string;
  content_sha256: string;
  publication_status: 'draft';
  revision: number;
  navigation: {
    profile: boolean;
    footer: boolean;
    label_en: string;
    label_th: string;
    order: number;
  };
  created_by: string;
  updated_by: string;
}

export interface LegalDraftPatch {
  updated_by: string;
  title?: string;
  version?: string;
  effective_at?: Date;
  navigation?: LegalRevisionInsert['navigation'];
  markdown?: string;
  content_sha256?: string;
}

export interface LegalPublishPatch {
  publication_status: 'published' | 'scheduled';
  published_at: Date;
  published_by: string;
  publish_request_key: string;
  publish_payload_hash: string;
}

export interface LegalCancelPatch {
  publication_status: 'cancelled';
  cancelled_at: Date;
  cancelled_by: string;
  cancellation_reason: string;
}

export interface LegalArchivePatch {
  archived_at: Date;
  archived_by: string;
}

export abstract class LegalDocumentsPort {
  /** Active definitions, slug only, no order and no limit. */
  abstract listActiveSlugs(): Promise<Array<{ slug: string }>>;

  /** One public revision of this slug and version, already effective. */
  abstract findPublicVersion(
    slug: string,
    version: string,
    now: Date,
  ): Promise<any>;

  /** Every definition, slug ascending. */
  abstract listAdminDocuments(): Promise<any[]>;

  /** Every revision, slug ascending then createdAt descending. */
  abstract listAdminRevisions(): Promise<any[]>;

  /** The latest public revision of this slug. */
  abstract findLatestPublicRevision(slug: string): Promise<any>;

  /**
   * The latest public revision of this slug that is already effective at
   * `now`: effective_at descending, then _id descending.
   */
  abstract findCurrentPublicRevision(slug: string, now: Date): Promise<any>;

  /** The definition of this slug when it is not archived, else null. */
  abstract findActiveDefinition(slug: string): Promise<any>;

  abstract insertDefinition(
    doc: LegalDefinitionInsert,
    tx: TransactionToken,
  ): Promise<{ _id: unknown }>;

  abstract insertRevision(
    doc: LegalRevisionInsert,
    tx: TransactionToken,
  ): Promise<any>;

  /** The draft row after the write, or null when the precondition missed. */
  abstract updateDraft(
    id: string,
    slug: string,
    expectedRevision: number,
    patch: LegalDraftPatch,
    tx: TransactionToken,
  ): Promise<any>;

  abstract findRevision(id: string, slug: string): Promise<any>;

  abstract publishDraft(
    id: string,
    slug: string,
    expectedRevision: number,
    patch: LegalPublishPatch,
    tx: TransactionToken,
  ): Promise<any>;

  abstract cancelScheduled(
    slug: string,
    version: string,
    expectedRevision: number,
    now: Date,
    patch: LegalCancelPatch,
    tx: TransactionToken,
  ): Promise<any>;

  abstract archiveDocument(
    slug: string,
    expectedRevision: number,
    patch: LegalArchivePatch,
    tx: TransactionToken,
  ): Promise<any>;

  /** Terms and privacy rows, without markdown. */
  abstract listAvailabilityRevisions(): Promise<any[]>;

  /** The latest effective base Terms row: version, hash, effective_at. */
  abstract findCurrentTerms(now: Date): Promise<any>;
}
