import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import {
  normalizeConsentPurpose,
  purposeCodeAliases,
  type ConsentPurpose,
} from '@gogocash/analytics-schema';
import { Model, Types } from 'mongoose';

import {
  emitConsentAnalyticsAfterCommit,
  type ConsentAnalyticsCapture,
} from 'src/analytics/pdpa-consent-analytics.hooks';
import { ConsentDecisionCacheService } from './consent-decision-cache.service';
import { RecordConsentDto } from './dto/record-consent.dto';
import { PdpaConsent } from './schemas/pdpa-consent.schema';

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
  'missing_consent_id' | 'missing_row' | 'lookup_error';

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
    const created = await this.consentModel.create({
      consentId: dto.consentId,
      userId:
        userId && Types.ObjectId.isValid(userId)
          ? new Types.ObjectId(userId)
          : undefined,
      method: dto.method,
      purposes: dto.purposes,
      locale: dto.locale,
    });
    this.decisionCache.invalidate({
      consentId: dto.consentId,
      userId: userId && Types.ObjectId.isValid(userId) ? userId : undefined,
    });
    // After durable write + cache invalidate — never before commit.
    emitConsentAnalyticsAfterCommit(this.analytics, dto, userId);
    return { recorded: true, id: created._id.toString() };
  }

  /**
   * Append-only account link: when an anonymous install consentId becomes
   * associated with a signed-in user (login/register), write a new
   * ACCOUNT_LINK row. Never mutates prior consent history.
   */
  async linkConsentToUser(
    consentId: string,
    userId: string,
  ): Promise<{ linked: boolean; id?: string }> {
    const trimmed = consentId?.trim();
    if (!trimmed || !userId || !Types.ObjectId.isValid(userId)) {
      return { linked: false };
    }

    const created = await this.consentModel.create({
      consentId: trimmed,
      userId: new Types.ObjectId(userId),
      method: 'ACCOUNT_LINK',
      purposes: [{ purposeCode: 'ACCOUNT_LINK', granted: true }],
    });
    this.decisionCache.invalidate({ consentId: trimmed, userId });
    return { linked: true, id: created._id.toString() };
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

      if (consentId) {
        record = await this.findLatest({
          consentId,
          method: { $ne: 'ACCOUNT_LINK' },
        });
      }

      if (!record && userId) {
        record = await this.findLatest({
          userId: new Types.ObjectId(userId),
          method: { $ne: 'ACCOUNT_LINK' },
        });
      }

      if (!record) {
        return { ok: false, deny_reason: 'missing_row' };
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
        'purposes.purposeCode': { $in: aliases },
      });
    }

    if (!record && input.userId && Types.ObjectId.isValid(input.userId)) {
      record = await this.findLatest({
        'purposes.purposeCode': { $in: aliases },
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

  private async findLatest(
    filter: Record<string, unknown>,
  ): Promise<Pick<PdpaConsent, 'purposes'> | null> {
    return this.consentModel
      .findOne(filter, { purposes: 1 })
      .sort({ createdAt: -1, _id: -1 })
      .lean()
      .exec() as Promise<Pick<PdpaConsent, 'purposes'> | null>;
  }
}
