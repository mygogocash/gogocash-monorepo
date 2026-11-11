import {
  BadRequestException,
  Inject,
  Injectable,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import {
  normalizeConsentPurpose,
  purposeCodeAliases,
  type ConsentPurpose,
} from '@gogocash/analytics-schema';
import mongoose, { Model, Types } from 'mongoose';

import {
  emitConsentAnalyticsAfterCommit,
  type ConsentAnalyticsCapture,
} from 'src/analytics/pdpa-consent-analytics.hooks';
import {
  ACCOUNT_LINK_METHOD,
  accountLinkObjectId,
  MAX_CONSENT_ID_LENGTH,
  MAX_LINKED_INSTALL_SCAN,
} from './account-link-identity';
import { ConsentDecisionCacheService } from './consent-decision-cache.service';
import { RecordConsentDto } from './dto/record-consent.dto';
import {
  PdpaConsent,
  type PdpaConsentDocument,
} from './schemas/pdpa-consent.schema';

/**
 * Lazy token: AnalyticsService already depends on PdpaConsentService for the
 * consent gate. A static import here would create a TDZ cycle under Jest.
 */
const ANALYTICS_SERVICE = forwardRef(
  () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('src/analytics/analytics.service').AnalyticsService,
);

/** Fail-closed reasons when purpose resolution cannot lawfully proceed. */
export type ConsentDenyReason =
  | 'missing_consent_id'
  /**
   * #1495 — no ACCOUNT_LINK row resolved for this userId, so there is no
   * anonymous install to read a decision from. This is an AUTH-WIRING defect
   * (#1496): a session-minting route that never called
   * `linkPdpaConsentIfPresent`, or a client that never sent
   * `X-PDPA-Consent-ID`. The member may well have consented.
   */
  | 'missing_link_row'
  /**
   * #1495 — identifiers resolved fine, but no banner / privacy-centre decision
   * exists under any of them. This is the EXPECTED residual: a member who was
   * genuinely never asked. Not a bug.
   *
   * Split from the former single `missing_row` because the two need opposite
   * responses and were indistinguishable in the suppression metric, which made
   * "did the #1465 fix work?" unanswerable.
   */
  | 'missing_decision_row'
  | 'lookup_error';

export type GrantedPurposesResult =
  | { ok: true; purposes: ReadonlySet<ConsentPurpose> }
  | { ok: false; deny_reason: ConsentDenyReason };

@Injectable()
export class PdpaConsentService {
  constructor(
    @InjectModel(PdpaConsent.name)
    private readonly consentModel: Model<PdpaConsent>,
    private readonly decisionCache: ConsentDecisionCacheService,
    // Optional: AnalyticsService already depends on PdpaConsentService (consent
    // gate). Lazy token + @Optional avoids the static import cycle; unit tests
    // pass an analytics mock explicitly as the third ctor arg.
    @Optional()
    @Inject(ANALYTICS_SERVICE)
    private readonly analytics?: ConsentAnalyticsCapture,
  ) {}

  // prod-readiness F13: persist the consent audit record. Append-only (each
  // accept/decline is a new dated event; the latest by consentId is current).
  // purposeCode is stored exactly as submitted — never rewrite to canonical.
  async recordConsent(dto: RecordConsentDto, userId?: string) {
    // `method` is a free client string, but ACCOUNT_LINK rows are read back by
    // `findLinkedConsentIds` as IDENTITY. Accepting the value here would let an
    // authenticated client register an arbitrary consentId as its own install,
    // forging through this route the row only `linkConsentToUser` may write.
    if (dto.method === ACCOUNT_LINK_METHOD) {
      throw new BadRequestException(
        'ACCOUNT_LINK is reserved for identity linking',
      );
    }

    const validUserId =
      userId && Types.ObjectId.isValid(userId) ? userId : undefined;
    const created = await this.consentModel.create({
      consentId: dto.consentId,
      userId: validUserId ? new Types.ObjectId(validUserId) : undefined,
      method: dto.method,
      purposes: dto.purposes,
      locale: dto.locale,
      // #2230 — absent stays absent: a defaulted version would fabricate
      // evidence for rows written by clients that never sent one.
      policyVersion: dto.policyVersion,
    });
    this.decisionCache.invalidate({
      consentId: dto.consentId,
      userId: validUserId,
    });
    // After durable write + cache invalidate — never before commit.
    emitConsentAnalyticsAfterCommit(this.analytics, dto, userId);

    // #1496 root cause: this is the one moment the server certainly holds
    // (consentId, userId) together, and it used to discard the association.
    // Without the link, a userId-only caller resolves this authenticated
    // decision directly but can never see a NEWER anonymous decision from the
    // same install — so a later revocation on this install stayed invisible and
    // latest-decision-wins inverted. The login-time link (auth.controller) and
    // the client bridge only fire on a later exchange that may never come.
    //
    // Best-effort by the same contract as the login-time link: identity
    // plumbing must never block or roll back the recorded decision.
    if (validUserId) {
      try {
        await this.linkConsentToUser(dto.consentId, validUserId);
      } catch {
        // The decision row is durably committed; the next authenticated
        // exchange or bridge repair retries the link idempotently.
      }
    }

    return { recorded: true, id: created._id.toString() };
  }

  /**
   * Idempotent account link: when an anonymous install consentId becomes
   * associated with a signed-in user, insert the exact ACCOUNT_LINK identity
   * only when absent. Consent decisions remain append-only; identity plumbing
   * does not need duplicate rows on every login or startup repair.
   */
  async linkConsentToUser(
    consentId: string,
    userId: string,
  ): Promise<{ linked: boolean; id?: string }> {
    const trimmed = consentId?.trim();
    if (
      !trimmed ||
      trimmed.length > MAX_CONSENT_ID_LENGTH ||
      !userId ||
      !Types.ObjectId.isValid(userId)
    ) {
      return { linked: false };
    }

    const objectUserId = new Types.ObjectId(userId);
    const identity = {
      consentId: trimmed,
      userId: objectUserId,
      method: ACCOUNT_LINK_METHOD,
    };
    const deterministicId = accountLinkObjectId(
      trimmed,
      objectUserId.toHexString(),
    );
    let linked: PdpaConsentDocument | null;
    try {
      linked = await this.consentModel.findOneAndUpdate(
        identity,
        {
          $setOnInsert: {
            _id: deterministicId,
            ...identity,
            purposes: [{ purposeCode: ACCOUNT_LINK_METHOD, granted: true }],
          },
        },
        {
          returnDocument: 'after',
          setDefaultsOnInsert: true,
          upsert: true,
        },
      );
    } catch (error: unknown) {
      if ((error as { code?: unknown })?.code !== 11000) throw error;

      // A concurrent replica can win the deterministic `_id` insert after this
      // replica's predicate read. Accept only that exact committed tuple. If the
      // id belongs to anything else (cryptographic collision/corruption), keep
      // the failure visible instead of treating it as linked.
      linked = await this.consentModel.findOne({
        _id: deterministicId,
        ...identity,
      });
      if (!linked) throw error;
    }
    this.decisionCache.invalidate({ consentId: trimmed, userId });
    return linked?._id
      ? { linked: true, id: linked._id.toString() }
      : { linked: false };
  }

  /**
   * Resolve the latest durable decision for one purpose. The per-install
   * consent id is the authoritative anonymous key; userId is a fallback for
   * records captured after authentication.
   *
   * Normalizes at read time only: legacy codes (e.g. ANALYTICS_TRACKING) and
   * canonical codes (product_analytics) match the same grant. Stored
   * purposeCode rows are never rewritten.
   *
   * Results are cached in-process (60s TTL, negative caching, single-flight).
   * Mutations via recordConsent / linkConsentToUser invalidate matching keys.
   */
  async hasGrantedPurpose(input: {
    consentId?: string;
    purposeCode: string;
    userId?: string;
  }): Promise<boolean> {
    const canonical = normalizeConsentPurpose(input.purposeCode);
    if (!canonical) {
      return false;
    }

    const consentId = input.consentId?.trim() ?? '';
    const userId =
      input.userId && Types.ObjectId.isValid(input.userId) ? input.userId : '';

    return this.decisionCache.getOrCompute(
      { consentId, userId, purposeCode: canonical },
      () => this.lookupGrantedPurpose(input, canonical),
    );
  }

  /**
   * One purpose-resolution call for analytics capture (C1).
   * Shared by PostHog and GA branches — fail closed on missing id, missing
   * row, or lookup error. Skips ACCOUNT_LINK rows so identity linking never
   * shadows the latest banner / privacy-center decision.
   */
  async getGrantedPurposes(input: {
    consentId?: string;
    userId?: string;
  }): Promise<GrantedPurposesResult> {
    const consentId = input.consentId?.trim() ?? '';
    const userId =
      input.userId && Types.ObjectId.isValid(input.userId) ? input.userId : '';

    if (!consentId && !userId) {
      return { ok: false, deny_reason: 'missing_consent_id' };
    }

    try {
      let record: Pick<PdpaConsent, 'purposes'> | null = null;
      // Assume the decision is what's missing; only the bridge can downgrade
      // this to "no link", and only when it is the path actually taken.
      let denyReason: ConsentDenyReason = 'missing_decision_row';

      if (consentId) {
        record = await this.findLatest({
          consentId,
          method: mongoose.trusted({ $ne: ACCOUNT_LINK_METHOD }),
        });
      }

      if (!record && userId) {
        record = await this.findLatest({
          userId: new Types.ObjectId(userId),
          method: mongoose.trusted({ $ne: ACCOUNT_LINK_METHOD }),
        });
      }

      // #1465 — account-link bridge. The decision row (banner / in-app
      // onboarding) is written pre-login by `recordConsent`, whose `userId`
      // argument is optional and absent at that point, so it carries only a
      // consentId. The one row that reliably carries userId is the ACCOUNT_LINK
      // row — precisely the row the lookups above exclude. A server-side caller
      // holding only a userId (webhooks, cron, the analytics outbox — none of
      // which have an HTTP request to read a consent header from) therefore
      // matched nothing, deterministically, for every member who consented
      // before signing in. That is the normal flow, so the gate denied 100% of
      // attributed money events (deny_reason=missing_row, since split by #1495).
      //
      // What the bridge does and does not change:
      //  - ACCOUNT_LINK is read for ONE field, `consentId` — which anonymous
      //    installs this account owns. Its own
      //    `purposes: [{ purposeCode: 'ACCOUNT_LINK' }]` is never loaded (the
      //    projection excludes it), so it still cannot supply or shadow a grant.
      //  - The decision is then resolved across ALL linked installs through the
      //    same `$ne: 'ACCOUNT_LINK'` filter, ordered by decision recency. It
      //    deliberately does NOT follow "the most recently linked install":
      //    a user who grants on device A, links device B, then revokes on A
      //    must have the revocation win, and link order would invert that.
      //  - Scoped to callers with no consentId. A caller that supplied one is
      //    naming a specific install; letting it inherit a different install's
      //    grant would change behaviour on HTTP paths unrelated to #1465.
      //
      // Consent still comes only from a real banner / privacy-centre row, and
      // latest-decision-wins is preserved. What changes is that account-level
      // callers can now find that row at all.
      if (!record && userId && !consentId) {
        const linkedConsentIds = await this.findLinkedConsentIds(
          new Types.ObjectId(userId),
        );
        if (linkedConsentIds.length === 0) {
          denyReason = 'missing_link_row';
        }
        if (linkedConsentIds.length > 0) {
          record = await this.findLatest({
            consentId: mongoose.trusted({ $in: linkedConsentIds }),
            method: mongoose.trusted({ $ne: ACCOUNT_LINK_METHOD }),
          });
        }
      }

      if (!record) {
        return { ok: false, deny_reason: denyReason };
      }

      const purposes = new Set<ConsentPurpose>();
      for (const purpose of record.purposes ?? []) {
        const canonical = normalizeConsentPurpose(purpose.purposeCode);
        if (canonical && purpose.granted === true) {
          purposes.add(canonical);
        }
      }

      return { ok: true, purposes };
    } catch {
      return { ok: false, deny_reason: 'lookup_error' };
    }
  }

  private async lookupGrantedPurpose(
    input: {
      consentId?: string;
      purposeCode: string;
      userId?: string;
    },
    canonical: ConsentPurpose,
  ): Promise<boolean> {
    const aliases = purposeCodeAliases(canonical);
    const consentId = input.consentId?.trim();
    let record: Pick<PdpaConsent, 'purposes'> | null = null;

    if (consentId) {
      record = await this.findLatest({
        consentId,
        'purposes.purposeCode': mongoose.trusted({ $in: aliases }),
      });
    }

    if (!record && input.userId && Types.ObjectId.isValid(input.userId)) {
      record = await this.findLatest({
        'purposes.purposeCode': mongoose.trusted({ $in: aliases }),
        userId: new Types.ObjectId(input.userId),
      });
    }

    return Boolean(
      record?.purposes?.some(
        (purpose) =>
          normalizeConsentPurpose(purpose.purposeCode) === canonical &&
          purpose.granted === true,
      ),
    );
  }

  /**
   * Every anonymous install this account has linked, newest link first.
   *
   * Deliberately projects `consentId` and nothing else: these rows are identity
   * pointers, not consent decisions, and narrowing the projection is what makes
   * that structurally true rather than merely intended — `purposes` is not even
   * loaded, so it cannot leak into a grant set by accident.
   *
   * Bounded because historical versions appended one row per login and never
   * pruned them. New links are idempotent, but old accounts can still carry
   * duplicates. The cap is on links scanned, not installs resolved.
   */
  private async findLinkedConsentIds(
    userId: Types.ObjectId,
  ): Promise<string[]> {
    const rows = (await this.consentModel
      .find({ userId, method: ACCOUNT_LINK_METHOD }, { consentId: 1 })
      .sort({ createdAt: -1, _id: -1 })
      .limit(MAX_LINKED_INSTALL_SCAN)
      .lean()
      .exec()) as Array<{ consentId?: string }> | null;

    const consentIds: string[] = [];
    for (const row of rows ?? []) {
      const consentId = row?.consentId?.trim();
      if (consentId && !consentIds.includes(consentId)) {
        consentIds.push(consentId);
      }
    }
    return consentIds;
  }

  private async findLatest(
    filter: Record<string, unknown>,
  ): Promise<Pick<PdpaConsent, 'purposes'> | null> {
    return this.consentModel
      .findOne(filter, { purposes: 1 })
      .sort({ createdAt: -1, _id: -1 })
      .lean()
      .exec() as Promise<Pick<PdpaConsent, 'purposes'> | null>;
  }

  /**
   * #2292 — on account erasure (PDPA B.E. 2562 s.33), detaches the ACCOUNT_LINK
   * identity bridge rows connecting this userId to client install IDs (consentId).
   *
   * This severs persistent user-to-device tracking after an account is erased,
   * while preserving the underlying consent evidence (what policy version was agreed
   * to, what purposes were granted/denied, and the verbatim consent wording) for
   * the 5-year statutory accountability retention period (PDPA s.24(6), s.39;
   * Privacy Notice row 12).
   */
  async detachUserOnAccountDeletion(
    userId: Types.ObjectId | string,
  ): Promise<{ detached: number }> {
    const raw =
      typeof userId === 'string' ? userId.trim() : userId?.toHexString();
    if (!raw || !Types.ObjectId.isValid(raw)) {
      return { detached: 0 };
    }
    const objectUserId = new Types.ObjectId(raw);
    const result = await this.consentModel.deleteMany(
      {
        userId: objectUserId,
        method: ACCOUNT_LINK_METHOD,
      },
      { allowAccountLinkPurge: true } as never,
    );
    this.decisionCache.invalidate({ userId: raw });
    return { detached: result?.deletedCount ?? 0 };
  }
}
