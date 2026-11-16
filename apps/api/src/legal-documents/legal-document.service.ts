import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { Connection, Model, Types } from 'mongoose';
import {
  parseIso2,
  type AdminV2LegalDocumentDefinition,
  type AdminV2LegalDocumentsResponse,
} from '@gogocash/contracts';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import { User } from 'src/user/schemas/user.schema';
import { UserReadPort } from 'src/user/user-read.port';
import {
  LEGAL_DOCUMENT_MAX_MARKDOWN_BYTES,
  LEGAL_DOCUMENT_MAX_SLUG_LENGTH,
  LEGAL_DOCUMENT_SLUG_PATTERN,
  type LegalDocumentPublic,
  type LegalDocumentType,
} from './legal-document.contract';
import type {
  AcceptTermsDto,
  ArchiveLegalDocumentDto,
  CancelLegalVersionDto,
  CreateLegalDocumentDto,
  CreateNextLegalDraftDto,
  DeclineTermsDto,
  UpdateLegalDraftDto,
  PublishLegalDraftDto,
} from './dto/legal-document.dto';
import {
  legalAvailabilityReadiness,
  PUBLIC_STATUSES,
  type LegalAvailabilityRecord,
} from './legal-availability-readiness';
import { DEFAULT_MARKET, type Market } from 'src/utils/market';
import {
  legalLocaleForSlug,
  legalMarketForSlug,
  LEGAL_MARKET_VARIANT_SLUG_PATTERN,
  type LegalLocale,
} from './legal-locales';
import { LegalDocument } from './schemas/legal-document.schema';
import { LegalDocumentRevision } from './schemas/legal-document-revision.schema';
import { TermsAcceptance } from './schemas/terms-acceptance.schema';
import { TermsDecision } from './schemas/terms-decision.schema';

const LEGAL_VERSION_PATTERN = /^\d+\.\d+(?:\.\d+)?$/;
const LEGAL_VERSION_MAX_LENGTH = 32;

function hasUnsupportedMarkdownControl(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return (
      code === 0 ||
      (code >= 1 && code <= 8) ||
      code === 11 ||
      code === 12 ||
      (code >= 14 && code <= 31) ||
      code === 127
    );
  });
}

function hasHrefWhitespaceOrControl(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code <= 32 || code === 127;
  });
}

export function canonicalizeLegalMarkdown(value: string): string {
  return value.replace(/\r\n?/g, '\n').normalize('NFC');
}

export function legalContentSha256(value: string): string {
  return createHash('sha256')
    .update(canonicalizeLegalMarkdown(value), 'utf8')
    .digest('hex');
}

export function isSafeLegalSlug(value: string): boolean {
  return (
    value.length <= LEGAL_DOCUMENT_MAX_SLUG_LENGTH &&
    LEGAL_DOCUMENT_SLUG_PATTERN.test(value)
  );
}

export function isSafeLegalVersion(value: string): boolean {
  return (
    value.length <= LEGAL_VERSION_MAX_LENGTH &&
    LEGAL_VERSION_PATTERN.test(value)
  );
}

/**
 * `slug` selects the locale the second rendition must be written in (#1907):
 * a `<slug>-<market>` variant is validated against that market's language, a
 * base document (or an absent slug) against Thai exactly as before.
 */
export function assertLegalMarkdown(
  value: string,
  context?: { slug?: string; type?: LegalDocumentType; version?: string },
): string {
  const markdown = canonicalizeLegalMarkdown(value);
  if (!markdown.trim()) throw new BadRequestException('markdown is required');
  if (Buffer.byteLength(markdown, 'utf8') > LEGAL_DOCUMENT_MAX_MARKDOWN_BYTES) {
    throw new BadRequestException('markdown cannot exceed 150 KB');
  }
  if (hasUnsupportedMarkdownControl(markdown)) {
    throw new BadRequestException(
      'markdown contains unsupported control characters',
    );
  }
  const locale = legalLocaleForSlug(context?.slug);
  if (
    !/[A-Za-z]/u.test(markdown) ||
    (locale.script !== null && !locale.script.test(markdown))
  ) {
    throw new BadRequestException(
      `markdown must contain both English and ${locale.language} content`,
    );
  }
  if (
    /<(?:!--|!DOCTYPE|\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^>\n]*)?\/?)>/iu.test(
      markdown,
    )
  ) {
    throw new BadRequestException(
      'raw HTML is not supported in legal markdown',
    );
  }
  if (
    /!\[[^\]]*\]\(/u.test(markdown) ||
    /\[[^\]]+\]\[[^\]]*\]/u.test(markdown)
  ) {
    throw new BadRequestException('unsupported Markdown link syntax');
  }
  if (
    /^\s*#{4,}\s+/mu.test(markdown) ||
    /^\s*>/mu.test(markdown) ||
    /^\s*(?:```|~~~)/mu.test(markdown) ||
    /~~/u.test(markdown) ||
    /^\s*[-*+]\s+\[[ xX]\]\s+/mu.test(markdown) ||
    /^\s*[*+]\s+/mu.test(markdown)
  ) {
    throw new BadRequestException('unsupported legal Markdown construct');
  }
  const markdownLink = /\[[^\]\r\n]{1,500}\]\(([^)\r\n]{1,2048})\)/gu;
  let scrubbed = markdown;
  for (const match of markdown.matchAll(markdownLink)) {
    assertSafeLegalHref(match[1]);
    scrubbed = scrubbed.replace(match[0], '');
  }
  if (/\]\(/u.test(scrubbed)) {
    throw new BadRequestException('invalid or oversized Markdown link');
  }
  if (context?.type && context?.version) {
    assertLegalMarkdownParity(markdown, {
      type: context.type,
      version: context.version,
      locale,
    });
  }
  return markdown;
}

function assertLegalMarkdownParity(
  markdown: string,
  context: { type: LegalDocumentType; version: string; locale: LegalLocale },
): void {
  const { locale } = context;
  if (
    !markdown.includes(`**Version:** ${context.version}`) ||
    !markdown.includes(`**${locale.versionLabel}:** ${context.version}`)
  ) {
    throw new BadRequestException(
      'Legal document version metadata does not match its revision',
    );
  }
  if (
    context.type === 'terms_of_service' &&
    (!markdown.includes('# Terms of Service') ||
      !markdown.includes(locale.headings.terms_of_service))
  ) {
    throw new BadRequestException('Terms of Service headings are missing');
  }
  if (
    context.type === 'privacy_notice' &&
    (!markdown.includes('# Privacy Notice') ||
      !markdown.includes(locale.headings.privacy_notice))
  ) {
    throw new BadRequestException('Privacy Notice headings are missing');
  }
}

function assertSafeLegalHref(href: string): void {
  if (
    href.length === 0 ||
    href.length > 2048 ||
    hasHrefWhitespaceOrControl(href)
  ) {
    throw new BadRequestException('invalid legal markdown link');
  }
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    throw new BadRequestException('legal markdown links must be absolute');
  }
  if (!['https:', 'mailto:'].includes(url.protocol)) {
    throw new BadRequestException('unsupported legal markdown link protocol');
  }
  if (url.protocol === 'https:' && (url.username || url.password)) {
    throw new BadRequestException(
      'legal markdown links cannot contain credentials',
    );
  }
}

export function evaluateTermsAcceptance(
  current: { version: string; contentSha256: string },
  accepted: { version?: string; contentSha256?: string },
): { required: boolean; grandfathered: boolean } {
  const exact =
    accepted.version === current.version &&
    accepted.contentSha256 === current.contentSha256;
  const grandfathered =
    current.version === '2.2' &&
    accepted.version === '2.2' &&
    !accepted.contentSha256;
  return { required: !(exact || grandfathered), grandfathered };
}

export function registrationAcceptanceDecision(
  current: { version: string; contentSha256: string },
  supplied: { terms_version?: string; terms_content_sha256?: string },
): { accepted: boolean; legacyBaseline: boolean } {
  const bothMissing =
    supplied.terms_version === undefined &&
    supplied.terms_content_sha256 === undefined;
  const exact =
    supplied.terms_version === current.version &&
    supplied.terms_content_sha256 === current.contentSha256;
  const legacyBaseline = bothMissing && current.version === '2.2';
  return { accepted: exact || legacyBaseline, legacyBaseline };
}

function iso(value: Date | string | undefined): string {
  return new Date(value ?? 0).toISOString();
}

function asPublic(row: any): LegalDocumentPublic {
  return {
    slug: row.slug,
    type: row.type,
    title: row.title,
    version: row.version,
    effectiveAt: iso(row.effective_at),
    publishedAt: iso(row.published_at),
    markdown: row.markdown,
    contentSha256: row.content_sha256,
    navigation: {
      profile: row.navigation?.profile === true,
      footer: row.navigation?.footer === true,
      labelEn: String(row.navigation?.label_en ?? ''),
      labelTh: String(row.navigation?.label_th ?? ''),
      order: Number(row.navigation?.order ?? 0),
    },
  };
}

/**
 * Hand-built specs that never read a member omit the port. Nest passes the
 * real port whenever the module provides it.
 */
const userReadWhenOmitted: UserReadPort = new Proxy({} as UserReadPort, {
  get(_target, property) {
    if (property === 'then') return undefined;
    return () =>
      Promise.reject(
        new Error(`UserReadPort.${String(property)} was not provided`),
      );
  },
});

@Injectable()
export class LegalDocumentService {
  constructor(
    @InjectModel(LegalDocument.name)
    private readonly documentModel: Model<LegalDocument>,
    @InjectModel(LegalDocumentRevision.name)
    private readonly revisionModel: Model<LegalDocumentRevision>,
    @InjectModel(TermsAcceptance.name)
    private readonly acceptanceModel: Model<TermsAcceptance>,
    @InjectModel(TermsDecision.name)
    private readonly decisionModel: Model<TermsDecision>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectConnection() private readonly connection: Connection,
    private readonly activity: AdminActivityService,
    @Inject(UserReadPort)
    private readonly users: UserReadPort = userReadWhenOmitted,
  ) {}

  async listPublic(now = new Date()) {
    const definitions = await this.documentModel
      .find({ archived_at: null })
      .select('slug')
      .lean();
    const rows = await Promise.all(
      definitions.map((definition) =>
        this.findCurrentRow(definition.slug, now),
      ),
    );
    return {
      documents: rows
        .filter(Boolean)
        .map((row) => {
          const { markdown: _markdown, ...summary } = asPublic(row);
          return summary;
        })
        .sort(
          (a, b) =>
            a.navigation.order - b.navigation.order ||
            a.slug.localeCompare(b.slug),
        ),
    };
  }

  async getCurrent(
    slug: string,
    now = new Date(),
  ): Promise<LegalDocumentPublic> {
    this.assertSlug(slug);
    await this.assertActiveDefinition(slug);
    const row = await this.findCurrentRow(slug, now);
    if (!row) throw new NotFoundException('No effective legal document found');
    return asPublic(row);
  }

  /**
   * Market-aware current-document resolution (M2, SEA expansion): a market
   * variant lives under the suffixed slug `<slug>-<market>` (e.g.
   * `privacy-policy-vn`), authored through the existing admin tooling like
   * any other document. A market with no variant falls back to the base
   * document, so opening a market never 404s a legal surface — it serves the
   * base (English) document until counsel delivers the localized one.
   *
   * DELIBERATELY NOT USED by the registration terms-acceptance path:
   * `registrationTermsAcceptance` validates evidence against the BASE terms
   * target, so the sign-in screen must keep displaying the base terms. Making
   * acceptance market-aware is its own work item (per-market terms target +
   * baseline hashes) gated on counsel deciding per-market terms at all.
   */
  async getCurrentForMarket(
    slug: string,
    market?: string,
    now = new Date(),
  ): Promise<LegalDocumentPublic> {
    const suffix =
      typeof market === 'string' ? market.trim().toLowerCase() : '';
    if (/^[a-z]{2}$/.test(suffix)) {
      try {
        return await this.getCurrent(`${slug}-${suffix}`, now);
      } catch (error) {
        if (!(error instanceof NotFoundException)) throw error;
      }
    }
    return this.getCurrent(slug, now);
  }

  async getVersion(slug: string, version: string, now = new Date()) {
    this.assertSlug(slug);
    this.assertVersion(version);
    await this.assertActiveDefinition(slug);
    const row = await this.revisionModel
      .findOne({
        slug,
        version,
        publication_status: { $in: PUBLIC_STATUSES },
        effective_at: { $lte: now },
      })
      .lean();
    if (!row) throw new NotFoundException('Legal document version not found');
    return asPublic(row);
  }

  async getAdminDocuments(): Promise<AdminV2LegalDocumentsResponse> {
    const [documents, revisions] = await Promise.all([
      this.documentModel.find().sort({ slug: 1 }).lean(),
      this.revisionModel.find().sort({ slug: 1, createdAt: -1 }).lean(),
    ]);
    return {
      documents: documents.map((row) => this.asAdminDefinition(row)),
      revisions: revisions.map((row) => this.asAdminRevision(row)),
    };
  }

  async createDocument(dto: CreateLegalDocumentDto, actor: AdminActor) {
    this.assertSlug(dto.slug);
    const market = this.assertAuthorableMarket(dto.slug);
    const markdown = assertLegalMarkdown(dto.markdown, {
      slug: dto.slug,
      type: dto.type,
      version: dto.version,
    });
    const session = await this.connection.startSession();
    try {
      let created: unknown;
      await session.withTransaction(async () => {
        const definition = await this.documentModel.create(
          [
            {
              slug: dto.slug,
              type: dto.type,
              ...(dto.type === 'general' ? {} : { singleton_key: dto.type }),
              // The singleton slot is (singleton_key, market) since #1907, so
              // a market variant occupies its own slot instead of colliding
              // with the base document. Base documents stay unmarked.
              ...(market ? { market } : {}),
              revision: 0,
              archived_at: null,
            },
          ],
          { session },
        );
        const revision = await this.revisionModel.create(
          [this.draftPayload(dto, actor.id, markdown)],
          { session },
        );
        created = revision[0].toObject();
        await this.activity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'legal_document.created',
            entity_type: 'legal_document',
            entity_id: String(definition[0]._id),
            summary: `Created legal document ${dto.slug}`,
            metadata: {
              slug: dto.slug,
              type: dto.type,
              version: dto.version,
              content_sha256: legalContentSha256(markdown),
            },
          },
          session,
        );
      });
      return this.asAdminRevision(created);
    } catch (error: any) {
      if (this.isDraftUniquenessError(error)) {
        throw new ConflictException('An editable draft already exists');
      }
      if (error?.code === 11000)
        throw new ConflictException(
          'Legal document slug or version already exists',
        );
      throw error;
    } finally {
      await session.endSession();
    }
  }

  async createNextDraft(
    slug: string,
    dto: CreateNextLegalDraftDto,
    actor: AdminActor,
  ) {
    this.assertSlug(slug);
    const definition = await this.assertActiveDefinition(slug);
    const source = await this.revisionModel
      .findOne({ slug, publication_status: { $in: PUBLIC_STATUSES } })
      .sort({ effective_at: -1, _id: -1 })
      .lean();
    if (!source)
      throw new NotFoundException('Published source version not found');
    const session = await this.connection.startSession();
    try {
      let created: any;
      await session.withTransaction(async () => {
        const [revision] = await this.revisionModel.create(
          [
            {
              ...this.cloneDraftPayload(source, dto, actor.id),
              type: definition.type,
            },
          ],
          { session },
        );
        created = revision.toObject();
        await this.activity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'legal_document.draft_created',
            entity_type: 'legal_document_revision',
            entity_id: String(revision._id),
            summary: `Created draft ${slug} ${dto.version}`,
            metadata: {
              slug,
              version: dto.version,
              content_sha256: source.content_sha256,
              effective_at: dto.effectiveAt,
              revision: 0,
            },
          },
          session,
        );
      });
      return this.asAdminRevision(created);
    } catch (error: any) {
      if (this.isDraftUniquenessError(error)) {
        throw new ConflictException('An editable draft already exists');
      }
      if (error?.code === 11000)
        throw new ConflictException('Legal document version already exists');
      throw error;
    } finally {
      await session.endSession();
    }
  }

  async updateDraft(
    slug: string,
    id: string,
    dto: UpdateLegalDraftDto,
    actor: AdminActor,
  ) {
    this.assertSlug(slug);
    if (!Types.ObjectId.isValid(id))
      throw new BadRequestException('Invalid draft id');
    const patch: Record<string, unknown> = { updated_by: actor.id };
    if (dto.title !== undefined) patch.title = dto.title.trim();
    if (dto.version !== undefined) patch.version = dto.version.trim();
    if (dto.effectiveAt !== undefined)
      patch.effective_at = new Date(dto.effectiveAt);
    if (dto.navigation !== undefined)
      patch.navigation = this.navigation(dto.navigation);
    if (dto.markdown !== undefined) {
      const markdown = assertLegalMarkdown(dto.markdown, { slug });
      patch.markdown = markdown;
      patch.content_sha256 = legalContentSha256(markdown);
    }
    const session = await this.connection.startSession();
    try {
      let updated: any;
      await session.withTransaction(async () => {
        updated = await this.revisionModel
          .findOneAndUpdate(
            {
              _id: id,
              slug,
              publication_status: 'draft',
              revision: dto.expectedRevision,
            },
            { $set: patch, $inc: { revision: 1 } },
            { returnDocument: 'after', runValidators: true, session },
          )
          .lean();
        if (!updated) {
          throw new ConflictException('Draft changed or is no longer editable');
        }
        assertLegalMarkdown(updated.markdown, {
          slug,
          type: updated.type,
          version: updated.version,
        });
        await this.activity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'legal_document.draft_updated',
            entity_type: 'legal_document_revision',
            entity_id: id,
            summary: `Updated draft ${slug} ${updated.version}`,
            metadata: {
              slug,
              version: updated.version,
              content_sha256: updated.content_sha256,
              effective_at: iso(updated.effective_at),
              revision: updated.revision,
            },
          },
          session,
        );
      });
      return this.asAdminRevision(updated);
    } finally {
      await session.endSession();
    }
  }

  async publishDraft(
    slug: string,
    id: string,
    dto: PublishLegalDraftDto,
    actor: AdminActor,
  ) {
    this.assertSlug(slug);
    if (!Types.ObjectId.isValid(id))
      throw new BadRequestException('Invalid draft id');
    const draft = await this.revisionModel.findOne({ _id: id, slug }).lean();
    if (!draft) throw new NotFoundException('Legal document draft not found');
    this.assertPublishableSnapshot(draft);
    const payloadHash = createHash('sha256')
      .update(
        `${slug}\n${id}\n${dto.expectedRevision}\n${draft.content_sha256}\n${dto.requestKey.trim()}`,
      )
      .digest('hex');
    if (draft.publication_status !== 'draft') {
      if (
        draft.publish_request_key === dto.requestKey.trim() &&
        draft.publish_payload_hash === payloadHash
      )
        return this.asAdminRevision(draft);
      throw new ConflictException('Only a draft can be published');
    }
    const now = new Date();
    const status =
      new Date(draft.effective_at) > now ? 'scheduled' : 'published';
    const session = await this.connection.startSession();
    try {
      let published: unknown;
      await session.withTransaction(async () => {
        published = await this.revisionModel
          .findOneAndUpdate(
            {
              _id: id,
              slug,
              publication_status: 'draft',
              revision: dto.expectedRevision,
            },
            {
              $set: {
                publication_status: status,
                published_at: now,
                published_by: actor.id,
                publish_request_key: dto.requestKey.trim(),
                publish_payload_hash: payloadHash,
              },
              $inc: { revision: 1 },
            },
            { returnDocument: 'after', session, runValidators: true },
          )
          .lean();
        if (!published)
          throw new ConflictException('Draft changed before publication');
        await this.activity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'legal_document.published',
            entity_type: 'legal_document_revision',
            entity_id: id,
            summary: `Published ${slug} ${draft.version}`,
            metadata: {
              slug,
              version: draft.version,
              content_sha256: draft.content_sha256,
              effective_at: iso(draft.effective_at),
              status,
            },
          },
          session,
        );
      });
      return this.asAdminRevision(published);
    } catch (error: any) {
      if (error?.code === 11000)
        throw new ConflictException('requestKey was already used');
      throw error;
    } finally {
      await session.endSession();
    }
  }

  async cancelScheduled(
    slug: string,
    version: string,
    dto: CancelLegalVersionDto,
    actor: AdminActor,
  ) {
    const now = new Date();
    const session = await this.connection.startSession();
    try {
      let cancelled: unknown;
      await session.withTransaction(async () => {
        cancelled = await this.revisionModel
          .findOneAndUpdate(
            {
              slug,
              version,
              publication_status: 'scheduled',
              effective_at: { $gt: now },
              revision: dto.expectedRevision,
            },
            {
              $set: {
                publication_status: 'cancelled',
                cancelled_at: now,
                cancelled_by: actor.id,
                cancellation_reason: dto.reason.trim(),
              },
              $inc: { revision: 1 },
            },
            { returnDocument: 'after', session, runValidators: true },
          )
          .lean();
        if (!cancelled)
          throw new ConflictException(
            'Scheduled version changed, started, or was already cancelled',
          );
        await this.activity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'legal_document.cancelled',
            entity_type: 'legal_document_revision',
            entity_id: String((cancelled as any)._id),
            summary: `Cancelled ${slug} ${version}`,
            metadata: { slug, version, reason: dto.reason.trim() },
          },
          session,
        );
      });
      return this.asAdminRevision(cancelled);
    } finally {
      await session.endSession();
    }
  }

  async archiveDocument(
    slug: string,
    dto: ArchiveLegalDocumentDto,
    actor: AdminActor,
  ) {
    const session = await this.connection.startSession();
    try {
      let archived: unknown;
      await session.withTransaction(async () => {
        archived = await this.documentModel
          .findOneAndUpdate(
            {
              slug,
              type: 'general',
              archived_at: null,
              revision: dto.expectedRevision,
            },
            {
              $set: { archived_at: new Date(), archived_by: actor.id },
              $inc: { revision: 1 },
            },
            { returnDocument: 'after', session, runValidators: true },
          )
          .lean();
        if (!archived)
          throw new ForbiddenException(
            'Only an active general legal document can be archived',
          );
        await this.activity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'legal_document.archived',
            entity_type: 'legal_document',
            entity_id: String((archived as any)._id),
            summary: `Archived legal document ${slug}`,
            metadata: { slug, reason: dto.reason.trim() },
          },
          session,
        );
      });
      return this.asAdminDefinition(archived);
    } finally {
      await session.endSession();
    }
  }

  /**
   * Deploy gate for the legal surface (503 `LEGAL_UNAVAILABLE` when not
   * ready). It asserts the BASE Terms and Privacy documents are deployable —
   * the same pair `currentTermsTarget` resolves against — so `slug` has to be
   * projected: since #1907 a market variant shares the base document's `type`
   * and would otherwise both satisfy and block this gate. Variants are
   * optional and `legalAvailabilityReadiness` skips them.
   */
  async availabilityReadiness(now = new Date()) {
    const revisions = await this.revisionModel
      .find(
        { type: { $in: ['terms_of_service', 'privacy_notice'] } },
        // Readiness only needs these six fields. Without the projection every
        // revision's full `markdown` body is pulled over the wire on an
        // unauthenticated route.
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
      .lean();
    return legalAvailabilityReadiness(
      revisions as unknown as LegalAvailabilityRecord[],
      now,
    );
  }

  /**
   * The acceptance target is the BASE Terms document, never a market variant
   * — see the note on `getCurrentForMarket`. Variants became authorable in
   * #1907 and carry the same `type`, so without the slug exclusion a
   * later-effective `terms-of-service-vn` would silently become the version
   * and hash every market's users are held to.
   */
  async currentTermsTarget(now = new Date()) {
    const current = await this.revisionModel
      .findOne({
        type: 'terms_of_service',
        slug: { $not: LEGAL_MARKET_VARIANT_SLUG_PATTERN },
        publication_status: { $in: PUBLIC_STATUSES },
        effective_at: { $lte: now },
      })
      // TermsAcceptanceGuard calls this on most authenticated requests; the
      // markdown body can be 100+ KB and only these three fields are read.
      .select('version content_sha256 effective_at')
      .sort({ effective_at: -1, _id: -1 })
      .lean();
    if (!current)
      throw new ServiceUnavailableException('Current Terms are not effective');
    return {
      version: current.version,
      contentSha256: current.content_sha256,
      effectiveAt: iso(current.effective_at),
    };
  }

  async registrationTermsAcceptance(supplied: {
    terms_version?: string;
    terms_content_sha256?: string;
  }) {
    const current = await this.currentTermsTarget();
    const decision = registrationAcceptanceDecision(current, supplied);
    if (!decision.accepted) {
      throw new HttpException(
        {
          statusCode: 428,
          code: 'TERMS_REACCEPTANCE_REQUIRED',
          message: 'Review the current Terms before creating an account.',
          current,
        },
        428,
      );
    }
    return {
      terms_version_accepted: current.version,
      terms_content_sha256_accepted: current.contentSha256,
      terms_accepted_at: new Date(),
    };
  }

  async acceptanceStatus(userId: string) {
    if (!Types.ObjectId.isValid(userId))
      throw new BadRequestException('Invalid user id');
    const [current, user] = await Promise.all([
      this.currentTermsTarget(),
      this.users.findTermsAcceptanceById(userId),
    ]);
    if (!user) throw new NotFoundException('User not found');
    const decision = evaluateTermsAcceptance(current, {
      version: user.terms_version_accepted,
      contentSha256: user.terms_content_sha256_accepted,
    });
    const acceptedAt = user.terms_content_sha256_accepted
      ? user.terms_accepted_at
      : null;
    return {
      required: decision.required,
      grandfathered: decision.grandfathered,
      current,
      accepted: user.terms_version_accepted
        ? {
            version: user.terms_version_accepted,
            contentSha256: user.terms_content_sha256_accepted ?? null,
            acceptedAt: acceptedAt ? iso(acceptedAt) : null,
          }
        : null,
    };
  }

  async acceptTerms(userId: string, dto: AcceptTermsDto) {
    if (!Types.ObjectId.isValid(userId))
      throw new BadRequestException('Invalid user id');
    const current = await this.currentTermsTarget();
    this.assertCurrentTermsDecision(current, dto);
    const now = new Date();
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        const user = await this.userModel.findByIdAndUpdate(
          userId,
          {
            $set: {
              terms_version_accepted: current.version,
              terms_content_sha256_accepted: current.contentSha256,
              terms_accepted_at: now,
            },
          },
          { returnDocument: 'after', session, runValidators: true },
        );
        if (!user) throw new NotFoundException('User not found');
        await this.acceptanceModel.updateOne(
          {
            user_id: new Types.ObjectId(userId),
            version: current.version,
            content_sha256: current.contentSha256,
          },
          {
            $setOnInsert: {
              accepted_at: now,
              source: 'reauthenticated_acceptance',
            },
          },
          { upsert: true, session },
        );
        await this.decisionModel.create(
          [
            {
              user_id: new Types.ObjectId(userId),
              version: current.version,
              content_sha256: current.contentSha256,
              decision: 'accepted',
              decided_at: now,
              source: 'reauthentication_notice',
            },
          ],
          { session },
        );
      });
    } finally {
      await session.endSession();
    }
    return this.acceptanceStatus(userId);
  }

  async declineTerms(userId: string, dto: DeclineTermsDto) {
    if (!Types.ObjectId.isValid(userId))
      throw new BadRequestException('Invalid user id');
    const current = await this.currentTermsTarget();
    this.assertCurrentTermsDecision(current, dto);
    const user = await this.users.existsById(userId);
    if (!user) throw new NotFoundException('User not found');
    await this.decisionModel.create([
      {
        user_id: new Types.ObjectId(userId),
        version: current.version,
        content_sha256: current.contentSha256,
        decision: 'not_now',
        decided_at: new Date(),
        source: 'reauthentication_notice',
      },
    ]);
    return { recorded: true as const };
  }

  private assertCurrentTermsDecision(
    current: { contentSha256: string; version: string },
    supplied: { contentSha256: string; version: string },
  ): void {
    if (
      supplied.version === current.version &&
      supplied.contentSha256 === current.contentSha256
    ) {
      return;
    }
    throw new ConflictException({
      code: 'TERMS_VERSION_STALE',
      message: 'The Terms changed. Review the current version before deciding.',
      current,
    });
  }

  private async findCurrentRow(slug: string, now: Date) {
    return this.revisionModel
      .findOne({
        slug,
        publication_status: { $in: PUBLIC_STATUSES },
        effective_at: { $lte: now },
      })
      .sort({ effective_at: -1, _id: -1 })
      .lean();
  }

  private async assertActiveDefinition(slug: string) {
    const doc = await this.documentModel
      .findOne({ slug, archived_at: null })
      .lean();
    if (!doc) throw new NotFoundException('Legal document not found');
    return doc;
  }

  private assertSlug(slug: string) {
    if (!isSafeLegalSlug(slug))
      throw new BadRequestException('Invalid legal document slug');
  }

  /**
   * Launch market a new document serves, or undefined for a base document.
   *
   * The default market has no variant: Thailand IS the base document, and
   * every other market falls back to it. A `-th` variant is therefore always
   * a mistake, and a dangerous one — it carries the same `type` as the base,
   * so it would compete with the document `currentTermsTarget` resolves and a
   * Thai member could be shown one Terms revision while acceptance is checked
   * against another. Until #1907 the legacy unique+sparse `{singleton_key}`
   * index blocked it as a side effect of allowing only one document per type;
   * widening that index to `(singleton_key, market)` removed the accident, so
   * the rule is now stated explicitly here.
   */
  private assertAuthorableMarket(slug: string): Market | undefined {
    const market = legalMarketForSlug(slug);
    if (market === DEFAULT_MARKET) {
      throw new BadRequestException(
        `The ${DEFAULT_MARKET} market is served by the base document; author it under the base slug instead of a -${DEFAULT_MARKET.toLowerCase()} variant`,
      );
    }
    return market;
  }

  private assertVersion(version: string) {
    if (!isSafeLegalVersion(version)) {
      throw new BadRequestException('Invalid legal document version');
    }
  }

  private isDraftUniquenessError(error: any): boolean {
    return (
      error?.code === 11000 &&
      String(error?.message ?? '').includes(
        'uniq_editable_legal_draft_per_slug',
      )
    );
  }

  private assertPublishableSnapshot(draft: any): void {
    if (
      typeof draft.title !== 'string' ||
      draft.title.trim().length === 0 ||
      draft.title.length > 200
    ) {
      throw new BadRequestException('Invalid legal document title');
    }
    this.assertVersion(String(draft.version ?? ''));
    if (Number.isNaN(new Date(draft.effective_at).getTime())) {
      throw new BadRequestException('Invalid legal document effective date');
    }
    const markdown = assertLegalMarkdown(String(draft.markdown ?? ''), {
      slug: String(draft.slug ?? ''),
      type: draft.type,
      version: String(draft.version ?? ''),
    });
    if (legalContentSha256(markdown) !== draft.content_sha256) {
      throw new ConflictException('Legal document content hash mismatch');
    }
    const navigation = draft.navigation;
    if (
      typeof navigation?.profile !== 'boolean' ||
      typeof navigation?.footer !== 'boolean' ||
      typeof navigation?.label_en !== 'string' ||
      navigation.label_en.trim().length === 0 ||
      navigation.label_en.length > 120 ||
      typeof navigation?.label_th !== 'string' ||
      navigation.label_th.trim().length === 0 ||
      navigation.label_th.length > 120 ||
      !Number.isInteger(navigation?.order) ||
      navigation.order < 0 ||
      navigation.order > 10000
    ) {
      throw new BadRequestException('Invalid legal document navigation');
    }
  }

  private asAdminDefinition(row: any): AdminV2LegalDocumentDefinition {
    return {
      id: String(row._id),
      slug: String(row.slug),
      type: row.type,
      revision: Number(row.revision),
      archivedAt: row.archived_at ? iso(row.archived_at) : null,
      updatedAt: row.updatedAt ? iso(row.updatedAt) : null,
      // The one country a `<slug>-<market>` variant serves (#1907), or null
      // for a base document, which every country without its own variant
      // reads. `parseIso2` sends the stored code upper-case, never as text.
      market: parseIso2(row.market) ?? null,
    };
  }

  private asAdminRevision(row: any) {
    return {
      id: String(row._id),
      slug: String(row.slug),
      type: row.type,
      title: String(row.title),
      version: String(row.version),
      effectiveAt: iso(row.effective_at),
      publishedAt: row.published_at ? iso(row.published_at) : null,
      contentSha256: String(row.content_sha256),
      markdown: String(row.markdown),
      navigation: {
        profile: row.navigation?.profile === true,
        footer: row.navigation?.footer === true,
        labelEn: String(row.navigation?.label_en ?? ''),
        labelTh: String(row.navigation?.label_th ?? ''),
        order: Number(row.navigation?.order ?? 0),
      },
      status: row.publication_status,
      revision: Number(row.revision),
      updatedAt: row.updatedAt ? iso(row.updatedAt) : '',
      updatedBy: String(row.updated_by ?? ''),
    };
  }

  private navigation(value: any) {
    return {
      profile: value.profile,
      footer: value.footer,
      label_en: value.labelEn.trim(),
      label_th: value.labelTh.trim(),
      order: value.order,
    };
  }

  private draftPayload(
    dto: CreateLegalDocumentDto,
    actorId: string,
    markdown: string,
  ): Partial<LegalDocumentRevision> {
    return {
      slug: dto.slug,
      type: dto.type,
      title: dto.title.trim(),
      version: dto.version.trim(),
      effective_at: new Date(dto.effectiveAt),
      markdown,
      content_sha256: legalContentSha256(markdown),
      publication_status: 'draft' as const,
      revision: 0,
      navigation: this.navigation(dto.navigation),
      created_by: actorId,
      updated_by: actorId,
    };
  }

  private cloneDraftPayload(
    source: any,
    dto: CreateNextLegalDraftDto,
    actorId: string,
  ): Partial<LegalDocumentRevision> {
    return {
      slug: source.slug,
      title: source.title,
      version: dto.version.trim(),
      effective_at: new Date(dto.effectiveAt),
      markdown: source.markdown,
      content_sha256: source.content_sha256,
      publication_status: 'draft' as const,
      revision: 0,
      navigation: source.navigation,
      created_by: actorId,
      updated_by: actorId,
    };
  }
}
