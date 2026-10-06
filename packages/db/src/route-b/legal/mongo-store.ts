import { DuplicateKeyError } from "../errors.ts";
import { newDocumentId, nowMillis } from "../pg-native.ts";
import {
  DEFAULT_NAVIGATION,
  type AcceptTermsInput,
  type ArchiveDocumentInput,
  type CancelScheduledInput,
  type CreateDocumentInput,
  type CreateNextDraftInput,
  type LegalDocumentRow,
  type LegalRevisionRow,
  type LegalStore,
  type PublishDraftInput,
  type UpdateDraftInput,
} from "./types.ts";

function clone<T>(value: T): T {
  return structuredClone(value);
}

function hydrateDocument(row: LegalDocumentRow): LegalDocumentRow {
  return {
    ...row,
    revision: row.revision ?? 0,
  };
}

function hydrateRevision(row: LegalRevisionRow): LegalRevisionRow {
  return {
    ...row,
    revision: row.revision ?? 0,
    navigation: row.navigation ?? { ...DEFAULT_NAVIGATION },
  };
}

export class MongoLegalStore implements LegalStore {
  private readonly documents = new Map<string, LegalDocumentRow>();
  private readonly revisions = new Map<string, LegalRevisionRow>();
  private readonly acceptances = new Map<string, Record<string, unknown>>();
  private readonly decisions: Record<string, unknown>[] = [];
  private readonly users = new Map<string, Record<string, unknown>>();
  private chain: Promise<unknown> = Promise.resolve();

  private run<T>(work: () => T | Promise<T>): Promise<T> {
    const next = this.chain.then(work, work);
    this.chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private assertDocumentUniques(row: LegalDocumentRow, exceptId?: string) {
    for (const existing of this.documents.values()) {
      if (existing._id === exceptId) continue;
      if (existing.slug === row.slug) {
        throw new DuplicateKeyError("uniq_legal_document_slug");
      }
      if (
        row.singleton_key !== undefined &&
        existing.singleton_key === row.singleton_key &&
        (existing.market ?? null) === (row.market ?? null)
      ) {
        throw new DuplicateKeyError("uniq_legal_document_singleton_market");
      }
    }
  }

  private assertRevisionUniques(row: LegalRevisionRow, exceptId?: string) {
    for (const existing of this.revisions.values()) {
      if (existing._id === exceptId) continue;
      if (existing.slug === row.slug && existing.version === row.version) {
        throw new DuplicateKeyError("uniq_legal_document_version");
      }
      if (
        row.publication_status === "draft" &&
        existing.publication_status === "draft" &&
        existing.slug === row.slug
      ) {
        throw new DuplicateKeyError("uniq_editable_legal_draft_per_slug");
      }
      if (
        row.publish_request_key !== undefined &&
        existing.publish_request_key === row.publish_request_key
      ) {
        throw new DuplicateKeyError("uniq_legal_publish_request_key");
      }
    }
  }

  async createDocument(input: CreateDocumentInput): Promise<LegalRevisionRow> {
    return this.run(() => {
      const now = nowMillis();
      const document: LegalDocumentRow = {
        _id: newDocumentId(now.getTime()),
        slug: input.slug,
        type: input.type,
        ...(input.type === "general" ? {} : { singleton_key: input.type }),
        ...(input.market !== undefined ? { market: input.market } : {}),
        revision: 0,
        archived_at: null,
        createdAt: now,
        updatedAt: now,
      };
      this.assertDocumentUniques(document);
      const revision: LegalRevisionRow = {
        _id: newDocumentId(now.getTime() + 1),
        slug: input.slug,
        type: input.type,
        title: input.title,
        version: input.version,
        effective_at: nowMillis(input.effective_at),
        markdown: input.markdown,
        content_sha256: input.content_sha256,
        publication_status: "draft",
        revision: 0,
        navigation: { ...input.navigation },
        created_by: input.actor_id,
        updated_by: input.actor_id,
        createdAt: now,
        updatedAt: now,
      };
      this.assertRevisionUniques(revision);
      this.documents.set(document._id, document);
      this.revisions.set(revision._id, revision);
      return hydrateRevision(clone(revision));
    });
  }

  async createNextDraft(
    input: CreateNextDraftInput,
  ): Promise<LegalRevisionRow> {
    return this.run(() => {
      const now = nowMillis();
      const revision: LegalRevisionRow = {
        _id: newDocumentId(now.getTime()),
        slug: input.slug,
        type: input.type,
        title: input.title,
        version: input.version,
        effective_at: nowMillis(input.effective_at),
        markdown: input.markdown,
        content_sha256: input.content_sha256,
        publication_status: "draft",
        revision: 0,
        navigation: { ...input.navigation },
        created_by: input.actor_id,
        updated_by: input.actor_id,
        createdAt: now,
        updatedAt: now,
      };
      this.assertRevisionUniques(revision);
      this.revisions.set(revision._id, revision);
      return hydrateRevision(clone(revision));
    });
  }

  async updateDraft(
    input: UpdateDraftInput,
  ): Promise<LegalRevisionRow | null> {
    return this.run(() => {
      const current = this.revisions.get(input.id);
      if (
        current === undefined ||
        current.slug !== input.slug ||
        current.publication_status !== "draft" ||
        current.revision !== input.expectedRevision
      ) {
        return null;
      }
      const now = nowMillis();
      const next: LegalRevisionRow = {
        ...current,
        ...input.patch,
        updated_by: input.actor_id,
        revision: current.revision + 1,
        updatedAt: now,
      };
      this.assertRevisionUniques(next, current._id);
      this.revisions.set(next._id, next);
      return hydrateRevision(clone(next));
    });
  }

  async publishDraft(
    input: PublishDraftInput,
  ): Promise<LegalRevisionRow | null> {
    return this.run(() => {
      const current = this.revisions.get(input.id);
      if (
        current === undefined ||
        current.slug !== input.slug ||
        current.publication_status !== "draft" ||
        current.revision !== input.expectedRevision
      ) {
        return null;
      }
      const now = nowMillis(input.now);
      const status =
        current.effective_at.getTime() > now.getTime()
          ? "scheduled"
          : "published";
      const next: LegalRevisionRow = {
        ...current,
        publication_status: status,
        published_at: now,
        published_by: input.actor_id,
        publish_request_key: input.requestKey,
        publish_payload_hash: input.payloadHash,
        revision: current.revision + 1,
        updatedAt: now,
      };
      this.assertRevisionUniques(next, current._id);
      this.revisions.set(next._id, next);
      return hydrateRevision(clone(next));
    });
  }

  async cancelScheduled(
    input: CancelScheduledInput,
  ): Promise<LegalRevisionRow | null> {
    return this.run(() => {
      const now = nowMillis(input.now);
      const current = [...this.revisions.values()].find(
        (row) =>
          row.slug === input.slug &&
          row.version === input.version &&
          row.publication_status === "scheduled" &&
          row.effective_at.getTime() > now.getTime() &&
          row.revision === input.expectedRevision,
      );
      if (current === undefined) return null;
      const next: LegalRevisionRow = {
        ...current,
        publication_status: "cancelled",
        cancelled_at: now,
        cancelled_by: input.actor_id,
        cancellation_reason: input.reason,
        revision: current.revision + 1,
        updatedAt: now,
      };
      this.revisions.set(next._id, next);
      return hydrateRevision(clone(next));
    });
  }

  async archiveDocument(
    input: ArchiveDocumentInput,
  ): Promise<LegalDocumentRow | null> {
    return this.run(() => {
      const current = [...this.documents.values()].find(
        (row) =>
          row.slug === input.slug &&
          row.type === "general" &&
          row.archived_at === null &&
          row.revision === input.expectedRevision,
      );
      if (current === undefined) return null;
      const now = nowMillis(input.now);
      const next: LegalDocumentRow = {
        ...current,
        archived_at: now,
        archived_by: input.actor_id,
        revision: current.revision + 1,
        updatedAt: now,
      };
      this.documents.set(next._id, next);
      return hydrateDocument(clone(next));
    });
  }

  async acceptTerms(input: AcceptTermsInput): Promise<void> {
    return this.run(() => {
      const user = this.users.get(input.userId);
      if (user === undefined) throw new Error("USER_NOT_FOUND");
      const now = nowMillis(input.now);
      user.terms_version_accepted = input.version;
      user.terms_content_sha256_accepted = input.contentSha256;
      user.terms_accepted_at = now;
      user.updatedAt = now;
      const key = `${input.userId}:${input.version}:${input.contentSha256}`;
      if (!this.acceptances.has(key)) {
        this.acceptances.set(key, {
          _id: newDocumentId(now.getTime()),
          user_id: input.userId,
          version: input.version,
          content_sha256: input.contentSha256,
          accepted_at: now,
          source: "reauthenticated_acceptance",
        });
      }
      this.decisions.push({
        _id: newDocumentId(now.getTime() + 1),
        user_id: input.userId,
        version: input.version,
        content_sha256: input.contentSha256,
        decision: "accepted",
        decided_at: now,
        source: "reauthentication_notice",
      });
    });
  }

  async findRevision(id: string): Promise<LegalRevisionRow | null> {
    const row = this.revisions.get(id);
    return row === undefined ? null : hydrateRevision(clone(row));
  }

  async findDocument(slug: string): Promise<LegalDocumentRow | null> {
    const row = [...this.documents.values()].find((item) => item.slug === slug);
    return row === undefined ? null : hydrateDocument(clone(row));
  }

  async insertUser(id: string): Promise<void> {
    const now = nowMillis();
    this.users.set(id, { _id: id, createdAt: now, updatedAt: now });
  }

  async getUserTerms(id: string) {
    const user = this.users.get(id);
    if (user === undefined) return null;
    return {
      terms_version_accepted:
        typeof user.terms_version_accepted === "string"
          ? user.terms_version_accepted
          : undefined,
      terms_content_sha256_accepted:
        typeof user.terms_content_sha256_accepted === "string"
          ? user.terms_content_sha256_accepted
          : undefined,
      terms_accepted_at:
        user.terms_accepted_at instanceof Date
          ? user.terms_accepted_at
          : undefined,
    };
  }

  async countDecisions(): Promise<number> {
    return this.decisions.length;
  }
}
