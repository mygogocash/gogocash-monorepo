import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';

import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { User } from 'src/user/schemas/user.schema';

import { PUBLIC_STATUSES } from './legal-availability-readiness';
import { LEGAL_MARKET_VARIANT_SLUG_PATTERN } from './legal-locales';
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
import { LegalDocument } from './schemas/legal-document.schema';
import { LegalDocumentRevision } from './schemas/legal-document-revision.schema';
import { TermsAcceptance } from './schemas/terms-acceptance.schema';
import { TermsDecision } from './schemas/terms-decision.schema';

/**
 * `LegalDocumentsPort` on MongoDB (#6396 Parts 7 and 8). The queries are the
 * ones `LegalDocumentService` sent before the move.
 */
@Injectable()
export class MongoLegalDocumentsAdapter extends LegalDocumentsPort {
  constructor(
    @InjectModel(LegalDocument.name)
    private readonly documents: Model<LegalDocument>,
    @InjectModel(LegalDocumentRevision.name)
    private readonly revisions: Model<LegalDocumentRevision>,
    @InjectModel(User.name)
    private readonly users: Model<User>,
    @InjectModel(TermsAcceptance.name)
    private readonly acceptances: Model<TermsAcceptance>,
    @InjectModel(TermsDecision.name)
    private readonly decisions: Model<TermsDecision>,
  ) {
    super();
  }

  async listActiveSlugs(): Promise<Array<{ slug: string }>> {
    return this.documents
      .find({ archived_at: null })
      .select('slug')
      .lean() as Promise<Array<{ slug: string }>>;
  }

  async findPublicVersion(
    slug: string,
    version: string,
    now: Date,
  ): Promise<Record<string, unknown> | null> {
    return this.revisions
      .findOne({
        slug,
        version,
        publication_status: { $in: PUBLIC_STATUSES },
        effective_at: { $lte: now },
      })
      .lean() as any;
  }

  async listAdminDocuments(): Promise<Record<string, unknown>[]> {
    return this.documents.find().sort({ slug: 1 }).lean() as any;
  }

  async listAdminRevisions(): Promise<Record<string, unknown>[]> {
    return this.revisions.find().sort({ slug: 1, createdAt: -1 }).lean() as any;
  }

  async findLatestPublicRevision(
    slug: string,
  ): Promise<Record<string, unknown> | null> {
    return this.revisions
      .findOne({ slug, publication_status: { $in: PUBLIC_STATUSES } })
      .sort({ effective_at: -1, _id: -1 })
      .lean() as any;
  }

  async findCurrentPublicRevision(
    slug: string,
    now: Date,
  ): Promise<Record<string, unknown> | null> {
    return this.revisions
      .findOne({
        slug,
        publication_status: { $in: PUBLIC_STATUSES },
        effective_at: { $lte: now },
      })
      .sort({ effective_at: -1, _id: -1 })
      .lean() as any;
  }

  async findActiveDefinition(
    slug: string,
  ): Promise<Record<string, unknown> | null> {
    return this.documents.findOne({ slug, archived_at: null }).lean() as any;
  }

  async insertDefinition(
    doc: LegalDefinitionInsert,
    tx: TransactionToken,
  ): Promise<{ _id: unknown }> {
    try {
      const created = await this.documents.create([doc] as never, {
        session: mongoSessionOf(tx),
      });
      return { _id: created[0]._id };
    } catch (error) {
      if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
      throw error;
    }
  }

  async insertRevision(
    doc: LegalRevisionInsert,
    tx: TransactionToken,
  ): Promise<any> {
    try {
      const created = await this.revisions.create([doc] as never, {
        session: mongoSessionOf(tx),
      });
      return created[0].toObject();
    } catch (error) {
      if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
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
    return this.revisions
      .findOneAndUpdate(
        {
          _id: id,
          slug,
          publication_status: 'draft',
          revision: expectedRevision,
        },
        { $set: patch, $inc: { revision: 1 } },
        {
          returnDocument: 'after',
          runValidators: true,
          session: mongoSessionOf(tx),
        },
      )
      .lean() as any;
  }

  async findRevision(
    id: string,
    slug: string,
  ): Promise<Record<string, unknown> | null> {
    return this.revisions.findOne({ _id: id, slug }).lean() as any;
  }

  async publishDraft(
    id: string,
    slug: string,
    expectedRevision: number,
    patch: LegalPublishPatch,
    tx: TransactionToken,
  ): Promise<Record<string, unknown> | null> {
    try {
      return (await this.revisions
        .findOneAndUpdate(
          {
            _id: id,
            slug,
            publication_status: 'draft',
            revision: expectedRevision,
          },
          { $set: patch, $inc: { revision: 1 } },
          {
            returnDocument: 'after',
            session: mongoSessionOf(tx),
            runValidators: true,
          },
        )
        .lean()) as any;
    } catch (error) {
      if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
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
    return this.revisions
      .findOneAndUpdate(
        {
          slug,
          version,
          publication_status: 'scheduled',
          effective_at: { $gt: now },
          revision: expectedRevision,
        },
        { $set: patch, $inc: { revision: 1 } },
        {
          returnDocument: 'after',
          session: mongoSessionOf(tx),
          runValidators: true,
        },
      )
      .lean() as any;
  }

  async archiveDocument(
    slug: string,
    expectedRevision: number,
    patch: LegalArchivePatch,
    tx: TransactionToken,
  ): Promise<Record<string, unknown> | null> {
    return this.documents
      .findOneAndUpdate(
        {
          slug,
          type: 'general',
          archived_at: null,
          revision: expectedRevision,
        },
        { $set: patch, $inc: { revision: 1 } },
        {
          returnDocument: 'after',
          session: mongoSessionOf(tx),
          runValidators: true,
        },
      )
      .lean() as any;
  }

  async listAvailabilityRevisions(): Promise<Record<string, unknown>[]> {
    return this.revisions
      .find(
        { type: { $in: ['terms_of_service', 'privacy_notice'] } },
        {
          _id: 0,
          slug: 1,
          type: 1,
          version: 1,
          publication_status: 1,
          effective_at: 1,
          content_sha256: 1,
        },
      )
      .lean() as any;
  }

  async findCurrentTerms(now: Date): Promise<Record<string, unknown> | null> {
    return this.revisions
      .findOne({
        type: 'terms_of_service',
        slug: { $not: LEGAL_MARKET_VARIANT_SLUG_PATTERN },
        publication_status: { $in: PUBLIC_STATUSES },
        effective_at: { $lte: now },
      })
      .select('version content_sha256 effective_at')
      .sort({ effective_at: -1, _id: -1 })
      .lean() as any;
  }

  async markMemberTermsAccepted(
    userId: string,
    accepted: MemberTermsAcceptance,
    tx: TransactionToken,
  ): Promise<boolean> {
    const user = await this.users.findByIdAndUpdate(
      userId,
      {
        $set: {
          terms_version_accepted: accepted.version,
          terms_content_sha256_accepted: accepted.content_sha256,
          terms_accepted_at: accepted.accepted_at,
        },
      },
      {
        returnDocument: 'after',
        session: mongoSessionOf(tx),
        runValidators: true,
      },
    );
    return Boolean(user);
  }

  async recordTermsAcceptance(
    acceptance: TermsAcceptanceInsert,
    tx: TransactionToken,
  ): Promise<void> {
    try {
      await this.acceptances.updateOne(
        {
          user_id: new Types.ObjectId(acceptance.user_id),
          version: acceptance.version,
          content_sha256: acceptance.content_sha256,
        },
        {
          $setOnInsert: {
            accepted_at: acceptance.accepted_at,
            source: acceptance.source,
          },
        },
        { upsert: true, session: mongoSessionOf(tx) },
      );
    } catch (error) {
      if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
      throw error;
    }
  }

  async appendTermsDecision(
    decision: TermsDecisionInsert,
    tx: TransactionToken | null,
  ): Promise<void> {
    const row = {
      user_id: new Types.ObjectId(decision.user_id),
      version: decision.version,
      content_sha256: decision.content_sha256,
      decision: decision.decision,
      decided_at: decision.decided_at,
      source: decision.source,
    };
    // A decline appends outside any transaction, with no options, as before.
    if (tx === null) {
      await this.decisions.create([row]);
      return;
    }
    try {
      await this.decisions.create([row], { session: mongoSessionOf(tx) });
    } catch (error) {
      if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
      throw error;
    }
  }
}

export const LEGAL_DOCUMENTS_PORT_PROVIDER: Provider = {
  provide: LegalDocumentsPort,
  useClass: MongoLegalDocumentsAdapter,
};
