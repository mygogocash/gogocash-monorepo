import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { PUBLIC_STATUSES } from '../legal-availability-readiness';
import { LEGAL_MARKET_VARIANT_SLUG_PATTERN } from '../legal-locales';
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
} from '../legal-documents.port';

const PUBLIC = new Set<string>(PUBLIC_STATUSES);
/** The User schema's `match` on `terms_content_sha256_accepted`. */
const TERMS_HASH = /^[a-f0-9]{64}$/;

function sameObjectId(left: unknown, right: Types.ObjectId): boolean {
  return left instanceof Types.ObjectId && left.equals(right);
}

function sameId(left: unknown, right: unknown): boolean {
  return String(left) === String(right);
}

function duplicate(index: string): Error {
  return Object.assign(new Error(`E11000 duplicate key error ${index}`), {
    code: 11000,
  });
}

function bySlugThenCreated(left: Row, right: Row): number {
  const slug = String(left.slug).localeCompare(String(right.slug));
  if (slug !== 0) return slug;
  return (
    new Date(String(right.createdAt ?? 0)).getTime() -
    new Date(String(left.createdAt ?? 0)).getTime()
  );
}

function byEffectiveThenId(left: Row, right: Row): number {
  const time =
    new Date(String(right.effective_at)).getTime() -
    new Date(String(left.effective_at)).getTime();
  if (time !== 0) return time;
  return String(right._id).localeCompare(String(left._id));
}

type Row = Record<string, unknown>;

/**
 * An in-memory LegalDocumentsPort. It does not turn an ObjectId into a
 * string. Unique indexes match the MongoDB ones this Part records.
 */
export class LegalDocumentsFakeStore extends LegalDocumentsPort {
  documents: Row[] = [];
  revisions: Row[] = [];
  members: Row[] = [];
  acceptances: Row[] = [];
  decisions: Row[] = [];
  /** Decisions each run holds until commit. Null-token appends commit immediately. */
  readonly pendingDecisions = new WeakMap<TransactionToken, Row[]>();
  /** The contract's test-only time fences, one per collection. */
  acceptanceTimeFence = false;
  decisionTimeFence = false;
  /** The duplicate that ended each token, as `duplicateIn` does on MongoDB. */
  readonly poisoned = new WeakMap<TransactionToken, DuplicateKeyError>();

  constructor(private readonly fail = false) {
    super();
  }

  private refuse(): void {
    if (this.fail) {
      throw Object.assign(new Error('legal store refused the read'), {
        code: 11600,
      });
    }
  }

  async listActiveSlugs(): Promise<Array<{ slug: string }>> {
    this.refuse();
    return this.documents
      .filter((row) => row.archived_at === null)
      .map((row) => ({ _id: row._id, slug: String(row.slug) }));
  }

  async findPublicVersion(
    slug: string,
    version: string,
    now: Date,
  ): Promise<Row | null> {
    this.refuse();
    return (
      this.revisions.find(
        (row) =>
          row.slug === slug &&
          row.version === version &&
          PUBLIC.has(String(row.publication_status)) &&
          new Date(String(row.effective_at)).getTime() <= now.getTime(),
      ) ?? null
    );
  }

  async listAdminDocuments(): Promise<Row[]> {
    this.refuse();
    return [...this.documents].sort((left, right) =>
      String(left.slug).localeCompare(String(right.slug)),
    );
  }

  async listAdminRevisions(): Promise<Row[]> {
    this.refuse();
    return [...this.revisions].sort(bySlugThenCreated);
  }

  async findLatestPublicRevision(slug: string): Promise<Row | null> {
    this.refuse();
    const rows = this.revisions
      .filter(
        (row) =>
          row.slug === slug && PUBLIC.has(String(row.publication_status)),
      )
      .sort(byEffectiveThenId);
    return rows[0] ?? null;
  }

  async findCurrentPublicRevision(
    slug: string,
    now: Date,
  ): Promise<Row | null> {
    this.refuse();
    const rows = this.revisions
      .filter(
        (row) =>
          row.slug === slug &&
          PUBLIC.has(String(row.publication_status)) &&
          new Date(String(row.effective_at)).getTime() <= now.getTime(),
      )
      .sort(byEffectiveThenId);
    return rows[0] ?? null;
  }

  async findActiveDefinition(slug: string): Promise<Row | null> {
    this.refuse();
    return (
      this.documents.find(
        (row) => row.slug === slug && row.archived_at === null,
      ) ?? null
    );
  }

  async insertDefinition(
    doc: LegalDefinitionInsert,
    _tx: TransactionToken,
  ): Promise<{ _id: unknown }> {
    this.refuse();
    if (this.documents.some((row) => row.slug === doc.slug)) {
      throw duplicate('uniq_legal_document_slug');
    }
    if (
      doc.singleton_key &&
      this.documents.some(
        (row) =>
          row.singleton_key === doc.singleton_key &&
          (row.market ?? null) === (doc.market ?? null),
      )
    ) {
      throw duplicate('uniq_legal_document_singleton_market');
    }
    const _id = new Types.ObjectId();
    this.documents.push({ ...doc, _id });
    return { _id };
  }

  async insertRevision(
    doc: LegalRevisionInsert,
    _tx: TransactionToken,
  ): Promise<Row> {
    this.refuse();
    if (
      this.revisions.some(
        (row) => row.slug === doc.slug && row.version === doc.version,
      )
    ) {
      throw duplicate('uniq_legal_document_version');
    }
    if (
      doc.publication_status === 'draft' &&
      this.revisions.some(
        (row) => row.slug === doc.slug && row.publication_status === 'draft',
      )
    ) {
      throw duplicate('uniq_editable_legal_draft_per_slug');
    }
    const _id = new Types.ObjectId();
    const now = new Date();
    const row: Row = { ...doc, _id, createdAt: now, updatedAt: now };
    this.revisions.push(row);
    return { ...row };
  }

  async updateDraft(
    id: string,
    slug: string,
    expectedRevision: number,
    patch: LegalDraftPatch,
    _tx: TransactionToken,
  ): Promise<Row | null> {
    this.refuse();
    const row = this.revisions.find(
      (item) =>
        sameId(item._id, id) &&
        item.slug === slug &&
        item.publication_status === 'draft' &&
        item.revision === expectedRevision,
    );
    if (!row) return null;
    Object.assign(row, patch, { revision: Number(row.revision) + 1 });
    return { ...row };
  }

  async findRevision(id: string, slug: string): Promise<Row | null> {
    this.refuse();
    return (
      this.revisions.find((row) => sameId(row._id, id) && row.slug === slug) ??
      null
    );
  }

  async publishDraft(
    id: string,
    slug: string,
    expectedRevision: number,
    patch: LegalPublishPatch,
    _tx: TransactionToken,
  ): Promise<Row | null> {
    this.refuse();
    if (
      this.revisions.some(
        (row) =>
          row.publish_request_key === patch.publish_request_key &&
          !sameId(row._id, id),
      )
    ) {
      throw duplicate('uniq_legal_publish_request_key');
    }
    const row = this.revisions.find(
      (item) =>
        sameId(item._id, id) &&
        item.slug === slug &&
        item.publication_status === 'draft' &&
        item.revision === expectedRevision,
    );
    if (!row) return null;
    Object.assign(row, patch, { revision: Number(row.revision) + 1 });
    return { ...row };
  }

  async cancelScheduled(
    slug: string,
    version: string,
    expectedRevision: number,
    now: Date,
    patch: LegalCancelPatch,
    _tx: TransactionToken,
  ): Promise<Row | null> {
    this.refuse();
    const row = this.revisions.find(
      (item) =>
        item.slug === slug &&
        item.version === version &&
        item.publication_status === 'scheduled' &&
        new Date(String(item.effective_at)).getTime() > now.getTime() &&
        item.revision === expectedRevision,
    );
    if (!row) return null;
    Object.assign(row, patch, { revision: Number(row.revision) + 1 });
    return { ...row };
  }

  async archiveDocument(
    slug: string,
    expectedRevision: number,
    patch: LegalArchivePatch,
    _tx: TransactionToken,
  ): Promise<Row | null> {
    this.refuse();
    const row = this.documents.find(
      (item) =>
        item.slug === slug &&
        item.type === 'general' &&
        item.archived_at === null &&
        item.revision === expectedRevision,
    );
    if (!row) return null;
    Object.assign(row, patch, { revision: Number(row.revision) + 1 });
    return { ...row };
  }

  async listAvailabilityRevisions(): Promise<Row[]> {
    this.refuse();
    return this.revisions
      .filter((row) =>
        ['terms_of_service', 'privacy_notice'].includes(String(row.type)),
      )
      .map((row) => ({
        slug: row.slug,
        type: row.type,
        version: row.version,
        publication_status: row.publication_status,
        effective_at: row.effective_at,
        content_sha256: row.content_sha256,
      }));
  }

  async findCurrentTerms(now: Date): Promise<Row | null> {
    this.refuse();
    const rows = this.revisions
      .filter(
        (row) =>
          row.type === 'terms_of_service' &&
          !LEGAL_MARKET_VARIANT_SLUG_PATTERN.test(String(row.slug)) &&
          PUBLIC.has(String(row.publication_status)) &&
          new Date(String(row.effective_at)).getTime() <= now.getTime(),
      )
      .sort(byEffectiveThenId);
    const row = rows[0];
    if (!row) return null;
    return {
      _id: row._id,
      version: row.version,
      content_sha256: row.content_sha256,
      effective_at: row.effective_at,
    };
  }

  async markMemberTermsAccepted(
    userId: string,
    accepted: MemberTermsAcceptance,
    _tx: TransactionToken,
  ): Promise<boolean> {
    this.refuse();
    if (!TERMS_HASH.test(accepted.content_sha256)) {
      throw new Error('terms_content_sha256_accepted is invalid');
    }
    const memberId = new Types.ObjectId(userId);
    const row = this.members.find((item) => sameObjectId(item._id, memberId));
    if (!row) return false;
    Object.assign(row, {
      terms_version_accepted: accepted.version,
      terms_content_sha256_accepted: accepted.content_sha256,
      terms_accepted_at: accepted.accepted_at,
      updatedAt: new Date(),
    });
    return true;
  }

  async recordTermsAcceptance(
    acceptance: TermsAcceptanceInsert,
    tx: TransactionToken,
  ): Promise<void> {
    this.refuse();
    const userId = new Types.ObjectId(acceptance.user_id);
    const matched = this.acceptances.some(
      (row) =>
        sameObjectId(row.user_id, userId) &&
        row.version === acceptance.version &&
        row.content_sha256 === acceptance.content_sha256,
    );
    if (matched) return;
    if (
      this.acceptanceTimeFence &&
      this.acceptances.some(
        (row) =>
          row.accepted_at instanceof Date &&
          row.accepted_at.getTime() === acceptance.accepted_at.getTime(),
      )
    ) {
      const error = new DuplicateKeyError(undefined, {
        cause: duplicate('contract_only_uniq_accepted_at'),
      });
      this.poisoned.set(tx, error);
      throw error;
    }
    this.acceptances.push({
      _id: new Types.ObjectId(),
      user_id: userId,
      version: acceptance.version,
      content_sha256: acceptance.content_sha256,
      accepted_at: acceptance.accepted_at,
      source: acceptance.source,
    });
  }

  async appendTermsDecision(
    decision: TermsDecisionInsert,
    tx: TransactionToken | null,
  ): Promise<void> {
    this.refuse();
    const poisoned = tx === null ? undefined : this.poisoned.get(tx);
    if (poisoned) throw poisoned;
    const pending = tx === null ? [] : this.pendingDecisions.get(tx);
    if (!pending) throw new TypeError('not a fake transaction token');
    if (this.decisionTimeFence) {
      const matches = (row: Row) =>
        row.decided_at instanceof Date &&
        row.decided_at.getTime() === decision.decided_at.getTime();
      if (this.decisions.some(matches) || pending.some(matches)) {
        const cause = duplicate('contract_only_uniq_decided_at');
        if (tx === null) throw cause;
        const error = new DuplicateKeyError(undefined, { cause });
        this.poisoned.set(tx, error);
        throw error;
      }
    }
    const rows = tx === null ? this.decisions : pending;
    rows.push({
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(decision.user_id),
      version: decision.version,
      content_sha256: decision.content_sha256,
      decision: decision.decision,
      decided_at: decision.decided_at,
      source: decision.source,
    });
  }
}
