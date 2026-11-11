import {
  BadGatewayException,
  BadRequestException,
  HttpException,
  Injectable,
  Optional,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';
import {
  requireObjectId,
  requireObjectIdHex,
  mongoFilter,
  requireFiniteNumber,
  requireTrimmedString,
} from 'src/common/mongo-query';
import { activationDetailProperties } from '@gogocash/analytics-schema';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { InvolveService } from 'src/involve/involve.service';
import { isTrustedInvolveTrackingLink } from 'src/affiliate/tracking-link-authority';
import {
  TrackingTapContext,
  TrackingTapService,
} from 'src/tracking-tap/tracking-tap.service';
import type { TapClient } from 'src/tracking-tap/tap-client';
import { ActivationRequestDto } from './dto/activation-request.dto';
import { DetectionRequestDto } from './dto/detection-request.dto';
import { GototrackSettingsDto } from './dto/gototrack-settings.dto';
import { assertGototrackEnabled, isGototrackEnabled } from './gototrack-gate';
import { Offer } from 'src/offer/schemas/offer.schema';
import { customerLiveOfferFilter } from 'src/offer/customer-live-offer-filter';
import { assertInvolveCardAllowsCashback } from 'src/offer/cashback-allowed';
import {
  LiveCatalogOffer,
  PublicMerchant,
  catalogOfferKey,
  toOfferCatalogMerchant,
  toPublicMerchant,
} from './public-merchant';
import {
  GototrackActivationEvent,
  GototrackActivationEventDocument,
} from './schemas/gototrack-activation-event.schema';
import {
  GOTOTRACK_DETECTION_EVENT_RETENTION_DAYS,
  GototrackDetectionEvent,
  GototrackDetectionEventDocument,
} from './schemas/gototrack-detection-event.schema';
import {
  GototrackMerchant,
  GototrackMerchantDocument,
} from './schemas/gototrack-merchant.schema';
import {
  GOTOTRACK_SCREENSHOT_JOB_RETENTION_HOURS,
  GototrackScreenshotJob,
  GototrackScreenshotJobDocument,
} from './schemas/gototrack-screenshot-job.schema';
import {
  GototrackUserSettings,
  GototrackUserSettingsDocument,
} from './schemas/gototrack-user-settings.schema';

/** ISO-2 market for the GoGoTrack catalogue; Thailand when absent or malformed. */
function normalizeCatalogCountry(country: string | undefined): string {
  const value = country?.trim() ?? '';
  return /^[A-Za-z]{2}$/.test(value) ? value.toUpperCase() : 'TH';
}

export type LeanMerchant = {
  merchant_id: string;
  brand_id?: string;
  brand_slug: string;
  merchant_name: string;
  android_packages?: string[];
  domains?: string[];
  offer_id: number;
  network_merchant_id: number;
  cashback_rate?: string;
  affiliate_network?: string;
  supported_platforms?: string[];
  enabled?: boolean;
  confidence_threshold?: number;
};

export type DetectionResponse = {
  detectionEventId?: string;
  matched: boolean;
  merchantId?: string;
  merchantName?: string;
  brandSlug?: string;
  offerId?: number;
  networkMerchantId?: number;
  cashbackRate?: string;
  confidenceScore?: number;
  recommendedAction: 'activate' | 'ignore' | 'manual_review';
};

export type ActivationResponse = {
  activationEventId: string;
  deeplink: string;
  expiresAt?: string;
};

// #2215 — derived from the schema constant so the write-time deadline and the
// TTL index that deletes the row can never describe different windows.
const SCREENSHOT_JOB_TTL_MS =
  GOTOTRACK_SCREENSHOT_JOB_RETENTION_HOURS * 60 * 60 * 1000;

const normalizePackageName = (packageName?: string) =>
  packageName?.trim().toLowerCase() || undefined;

const normalizeDomain = (urlOrDomain?: string) => {
  if (!urlOrDomain) return undefined;

  try {
    const withProtocol = /^https?:\/\//i.test(urlOrDomain)
      ? urlOrDomain
      : `https://${urlOrDomain}`;
    return new URL(withProtocol).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return (
      urlOrDomain
        .trim()
        .replace(/^www\./i, '')
        .toLowerCase() || undefined
    );
  }
};

const sanitizeDetectionUrl = (url?: string) => {
  const domain = normalizeDomain(url);
  return domain ? `https://${domain}` : undefined;
};

const sanitizeDetectionText = (text?: string) => {
  if (!text) return undefined;

  const sanitized = text
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[redacted-email]')
    .replace(/\b\d{8,}\b/g, '[redacted-number]')
    .replace(/\+?\b(?:\d[\d\s().-]{7,}\d)\b/g, '[redacted-phone]')
    .replace(/https?:\/\/\S+/gi, '[redacted-url]')
    .replace(/\s+/g, ' ')
    .trim();

  return sanitized ? sanitized.slice(0, 240) : undefined;
};

const sanitizeDetectionRequest = (request: DetectionRequestDto) => ({
  ...request,
  url: sanitizeDetectionUrl(request.url),
  notificationText: sanitizeDetectionText(request.notificationText),
  merchantHint: sanitizeDetectionText(request.merchantHint),
});

const domainMatches = (candidateDomain: string, merchantDomain: string) => {
  const normalizedMerchantDomain = normalizeDomain(merchantDomain);
  if (!normalizedMerchantDomain) return false;

  return (
    candidateDomain === normalizedMerchantDomain ||
    candidateDomain.endsWith(`.${normalizedMerchantDomain}`)
  );
};

const getDocumentId = (doc: unknown) => {
  const id = (doc as { _id?: { toString?: () => string } | string })?._id;
  return typeof id === 'string' ? id : id?.toString?.();
};

type AffiliateNetworkError = {
  response?: {
    status?: number;
    data?: {
      status_code?: number;
    };
  };
};

/** The Involve identity a merchant mints against: its offer and network merchant id. */
type MintIdentity = {
  offer_id: number;
  network_merchant_id: number;
  merchant_name?: string;
};

const GOGOSENSE_DEEPLINK_UNAVAILABLE = 'GOGOSENSE_DEEPLINK_UNAVAILABLE';
/** Stable error code: Involve failed outside the mapped 400/404/422 band. */
const GOGOSENSE_UPSTREAM_UNAVAILABLE = 'GOGOSENSE_UPSTREAM_UNAVAILABLE';

/**
 * Phase D — stamp a per-activation id onto an already-minted Involve tracking
 * link so every click is uniquely tagged without re-hitting `/deeplink/generate`.
 *
 * Involve caches its mint per (source, user_id, offer_id, merchant_id,
 * destination_hash). None of those change between clicks by the same user for
 * the same merchant, so we deliberately leave `createAffiliate` untouched —
 * routing a per-click value THROUGH the mint request would blow past the
 * 1,000-unique/30-day cap. Instead, `aff_sub2` is set on the resolved tracking
 * link AFTER the cache read: the mint call is stable, the click is unique,
 * and Involve echoes `aff_sub2` back on the conversion postback so the
 * ingest pipeline can resolve the click's activation event.
 *
 * `URL.searchParams.set` replaces any pre-existing `aff_sub2` rather than
 * appending a duplicate — Involve only echoes the FIRST occurrence of a repeated
 * param, so a duplicate would silently misattribute every click.
 *
 * Mirrors `appendUserAffSub` in `apps/app/src/api/affiliateDeeplink.ts`, which
 * is the client-side equivalent for `aff_sub` (user identity).
 */
export function withActivationSubId(
  deeplink: string,
  activationEventId: string,
): string {
  if (!deeplink) return deeplink;
  try {
    const url = new URL(deeplink);
    url.searchParams.set('aff_sub2', activationEventId);
    return url.toString();
  } catch {
    const separator = deeplink.includes('?') ? '&' : '?';
    return `${deeplink}${separator}aff_sub2=${encodeURIComponent(activationEventId)}`;
  }
}

/** Issue #972 — bare `.trim().toLowerCase()` let single-character hints
 * light up the matcher (`"shopee".includes("s")`). The matcher requires
 * at least three normalized characters before it even considers a hint. */
const MIN_MERCHANT_HINT_LENGTH = 3;

const normalizeMerchantHint = (hint?: string) => {
  const trimmed = hint?.trim().toLowerCase();
  if (!trimmed || trimmed.length < MIN_MERCHANT_HINT_LENGTH) return undefined;
  return trimmed;
};

/** Token-boundary hint match. The pre-fix code checked bare
 * `normalized.includes(merchantHint) || merchantHint.includes(normalized)`
 * — the reverse direction let hints like "shopeeflashsale" match "shopee"
 * because the hint contains the brand as a substring, and even the forward
 * direction accepted mid-word substrings. We now require the hint to sit
 * on token boundaries inside a candidate, using non-alphanumeric chars
 * (or start/end of string) as the boundary marker so domains like
 * "shopee.co.th" still match "shopee". */
const hintMatchesCandidate = (candidate: string, hint: string) => {
  const normalized = candidate.toLowerCase();
  const idx = normalized.indexOf(hint);
  if (idx < 0) return false;
  const before = idx === 0 ? '' : normalized.charAt(idx - 1);
  const afterIdx = idx + hint.length;
  const after =
    afterIdx >= normalized.length ? '' : normalized.charAt(afterIdx);
  const isBoundary = (ch: string) => ch === '' || !/[a-z0-9]/.test(ch);
  return isBoundary(before) && isBoundary(after);
};

function getAffiliateNetworkStatusCode(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') {
    return undefined;
  }

  const response = (error as AffiliateNetworkError).response;
  return response?.data?.status_code ?? response?.status;
}

function isMongoDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code: number }).code === 11000
  );
}

@Injectable()
export class GototrackService {
  constructor(
    @InjectModel(GototrackMerchant.name)
    private readonly merchantModel: Model<GototrackMerchantDocument>,
    @InjectModel(GototrackDetectionEvent.name)
    private readonly detectionEventModel: Model<GototrackDetectionEventDocument>,
    @InjectModel(GototrackActivationEvent.name)
    private readonly activationEventModel: Model<GototrackActivationEventDocument>,
    @InjectModel(GototrackScreenshotJob.name)
    private readonly screenshotJobModel: Model<GototrackScreenshotJobDocument>,
    @InjectModel(GototrackUserSettings.name)
    private readonly userSettingsModel: Model<GototrackUserSettingsDocument>,
    private readonly involveService: InvolveService,
    private readonly analytics: AnalyticsService,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
    // #2873 — optional: unwired means "not recorded", never a failed activate.
    @Optional() private readonly trackingTaps?: TrackingTapService,
  ) {}

  async listMerchants() {
    return this.merchantModel.find({ enabled: true }).lean();
  }

  async searchMerchants(query?: string) {
    const merchants = (await this.listMerchants()) as LeanMerchant[];
    const normalizedQuery = normalizeMerchantHint(query);
    if (!normalizedQuery) {
      return merchants;
    }

    return merchants.filter((merchant) =>
      [
        merchant.merchant_name,
        merchant.brand_slug,
        merchant.merchant_id,
        ...(merchant.domains || []),
        ...(merchant.android_packages || []),
      ]
        .filter(Boolean)
        .some((candidate) =>
          String(candidate).toLowerCase().includes(normalizedQuery),
        ),
    );
  }

  /**
   * The customer catalogue: every mapped merchant (detection-ready), then
   * every live offer that has no mapped row, alphabetically (owner,
   * 2026-10-19: GoGoTrack covers every live brand). Offer-derived entries carry
   * no Android packages and stay out of `listMerchants`, so detection and
   * activation still only ever see mapped, Involve-verified rows.
   */
  async listCatalogMerchants(country?: string): Promise<PublicMerchant[]> {
    // Loosely typed like OfferService.findAll's filter: Mongoose 9's strict
    // query typing does not accept a filter built outside the call.
    const liveFilter: any = customerLiveOfferFilter(
      normalizeCatalogCountry(country),
    );
    const [merchants, offers] = await Promise.all([
      this.listMerchants() as Promise<LeanMerchant[]>,
      this.offerModel
        .find(liveFilter)
        .select(
          'offer_id offer_name offer_name_display source preview_url commission_store product_type',
        )
        .lean() as Promise<LiveCatalogOffer[]>,
    ]);
    const mapped = new Set(
      merchants
        .filter((merchant) => Number(merchant.offer_id) > 0)
        .map((merchant) =>
          catalogOfferKey(merchant.affiliate_network, merchant.offer_id),
        ),
    );
    // One entry per brand name: a market can carry two programmes for one
    // store (Taobao's deeplinkable and non-deeplinkable offers; Expedia MY
    // listed in TH). GoGoLink attributes by store URL, so either one works.
    const listedNames = new Set(
      merchants.map((merchant) => merchant.merchant_name.trim().toLowerCase()),
    );
    const fromOffers = offers
      .filter(
        (offer) => !mapped.has(catalogOfferKey(offer.source, offer.offer_id)),
      )
      .map(toOfferCatalogMerchant)
      .filter((merchant): merchant is PublicMerchant => merchant !== null)
      .sort(
        (a, b) =>
          (a.merchant_name ?? '').localeCompare(b.merchant_name ?? '') ||
          (a.merchant_id ?? '').localeCompare(b.merchant_id ?? ''),
      )
      .filter((merchant) => {
        const name = (merchant.merchant_name ?? '').trim().toLowerCase();
        if (listedNames.has(name)) return false;
        listedNames.add(name);
        return true;
      });
    return [...merchants.map(toPublicMerchant), ...fromOffers];
  }

  async searchPublicMerchants(
    query?: string,
    country?: string,
  ): Promise<PublicMerchant[]> {
    const merchants = await this.listCatalogMerchants(country);
    const normalizedQuery = normalizeMerchantHint(query);
    if (!normalizedQuery) {
      return merchants;
    }
    return merchants.filter((merchant) =>
      [
        merchant.merchant_name,
        merchant.brand_slug,
        merchant.merchant_id,
        ...(merchant.domains || []),
        ...(merchant.android_packages || []),
      ]
        .filter(Boolean)
        .some((candidate) =>
          String(candidate).toLowerCase().includes(normalizedQuery),
        ),
    );
  }

  async matchMerchant(
    request: DetectionRequestDto,
  ): Promise<DetectionResponse> {
    const merchants = (await this.listMerchants()) as LeanMerchant[];
    const packageName = normalizePackageName(request.packageName);
    const domain = normalizeDomain(request.url);
    const text = request.notificationText?.trim().toLowerCase();
    const merchantHint = normalizeMerchantHint(request.merchantHint);

    /** Issue #972 — collect every candidate that meets its threshold and
     * pick the highest-confidence one. The pre-fix loop returned on the
     * first match, so collection order silently decided ties (and made
     * genuinely worse matches — hint-only — beat better ones like
     * packageMatch when the weaker merchant sat earlier in the list). */
    let bestMatch: (DetectionResponse & { matched: true }) | null = null;

    for (const merchant of merchants) {
      const packageMatch =
        packageName &&
        (merchant.android_packages || []).some(
          (candidate) => normalizePackageName(candidate) === packageName,
        );
      const domainMatch =
        domain &&
        (merchant.domains || []).some((candidate) =>
          domainMatches(domain, candidate),
        );
      const textMatch =
        text &&
        [
          merchant.merchant_name,
          merchant.brand_slug,
          ...(merchant.domains || []),
        ]
          .filter(Boolean)
          .some((candidate) => text.includes(String(candidate).toLowerCase()));
      const hintMatch =
        merchantHint &&
        [
          merchant.merchant_name,
          merchant.brand_slug,
          merchant.merchant_id,
          ...(merchant.domains || []),
        ]
          .filter(Boolean)
          .some((candidate) =>
            hintMatchesCandidate(String(candidate), merchantHint),
          );

      const confidenceScore =
        packageMatch || domainMatch ? 1 : hintMatch ? 0.9 : textMatch ? 0.8 : 0;
      const threshold = merchant.confidence_threshold ?? 0.75;

      if (
        confidenceScore >= threshold &&
        (!bestMatch || confidenceScore > bestMatch.confidenceScore)
      ) {
        /** Issue #971 dead-nudge gate — a merchant row without a wired
         * Involve identity cannot mint an affiliate deeplink, so surfacing
         * it as `activate` would nudge users into a broken flow. Downgrade
         * to `manual_review` so the app can quietly park it for ops. */
        const recommendedAction =
          !merchant.offer_id || !merchant.network_merchant_id
            ? ('manual_review' as const)
            : ('activate' as const);
        bestMatch = {
          matched: true,
          merchantId: merchant.merchant_id,
          merchantName: merchant.merchant_name,
          brandSlug: merchant.brand_slug,
          offerId: merchant.offer_id,
          networkMerchantId: merchant.network_merchant_id,
          cashbackRate: merchant.cashback_rate,
          confidenceScore,
          recommendedAction,
        };
      }
    }

    if (bestMatch) return bestMatch;

    return {
      matched: false,
      recommendedAction: 'ignore',
    };
  }

  async detect(
    userId: string,
    request: DetectionRequestDto,
  ): Promise<DetectionResponse> {
    assertGototrackEnabled();
    const validatedUserId = this.validatedUserId(userId);
    const detectionRequest = sanitizeDetectionRequest(request);
    // Load the raw row (or null). Opt-in is fail-closed (`enabled !== true`);
    // detection subflags are fail-open — only an explicit `false` blocks
    // (missing doc / missing field behave the same). Do not use getSettings()
    // here: that materializes UI defaults and would falsely disable detect.
    // Query the canonical hex user id — same key activate()/updateSettings use.
    const settings = await this.userSettingsModel
      .findOne({ user_id: validatedUserId })
      .lean();
    if (settings?.enabled !== true) {
      throw new BadRequestException('GoGoTrack tracking is disabled');
    }
    if (
      detectionRequest.method === 'android_package' &&
      settings.usage_stats_enabled === false
    ) {
      throw new BadRequestException('Usage access detection is disabled');
    }
    if (
      detectionRequest.method === 'notification' &&
      settings.notification_listener_enabled === false
    ) {
      throw new BadRequestException('Notification detection is disabled');
    }
    if (
      detectionRequest.method === 'screenshot_ocr' &&
      settings.screenshot_recovery_enabled === false
    ) {
      throw new BadRequestException('Screenshot recovery is disabled');
    }
    if (
      detectionRequest.method === 'screenshot_ocr' &&
      !detectionRequest.screenshotJobId
    ) {
      throw new BadRequestException(
        'Screenshot recovery job is required for screenshot OCR detection',
      );
    }
    const match = await this.matchMerchant(detectionRequest);
    if (detectionRequest.screenshotJobId) {
      const screenshotJob = await this.getScreenshotJob(
        validatedUserId,
        detectionRequest.screenshotJobId,
      );
      if (!screenshotJob) {
        throw new BadRequestException(
          'Screenshot recovery job is invalid or expired',
        );
      }
    }
    const observedAt = new Date(request.observedAt);
    // #973 — only a MATCHED detection may keep what was observed. `package_name`
    // is a durable record of which app the member opened; `url` and
    // `notification_text` are the browser and notification equivalents. On an
    // unmatched row they have no consumer at all — the sole reader of this
    // collection is the activation-evidence lookup in
    // `assertDetectionEvidence`, which filters `matched: true` and never reads
    // any of the three — so persisting them bought nothing and contradicted the
    // store privacy contract's own non-goals ("No raw UsageEvents timeline
    // upload", "No broad installed-app inventory upload"), which the Play
    // restricted-permission declaration is written from.
    const observation = match.matched
      ? {
          package_name: request.packageName,
          url: detectionRequest.url,
          notification_text: detectionRequest.notificationText,
        }
      : {};
    const event = await this.detectionEventModel.create({
      user_id: validatedUserId,
      detection_method: request.method,
      merchant_id: match.merchantId,
      merchant_name: match.merchantName,
      brand_slug: match.brandSlug,
      offer_id: match.offerId,
      network_merchant_id: match.networkMerchantId,
      cashback_rate: match.cashbackRate,
      confidence_score: match.confidenceScore,
      matched: match.matched,
      ...observation,
      screenshot_job_id: detectionRequest.screenshotJobId,
      observed_at: observedAt,
      // Retention is stamped from the observation, not from now, so a delayed
      // upload cannot buy the row extra lifetime.
      expires_at: new Date(
        observedAt.getTime() +
          GOTOTRACK_DETECTION_EVENT_RETENTION_DAYS * 24 * 60 * 60 * 1000,
      ),
      platform: request.platform,
      app_version: request.appVersion,
      recommended_action: match.recommendedAction,
    });

    if (match.matched) {
      await this.analytics.capture(
        'gototrack_merchant_detected',
        { platform: 'api', userId: validatedUserId },
        {
          merchant_id: match.merchantId ?? 'unknown',
          detection_method: request.method,
          confidence: match.confidenceScore,
        },
      );
    }

    return {
      ...match,
      detectionEventId: getDocumentId(event),
    };
  }

  /**
   * #2873 — records one tracking-tap row per activation attempt (success or
   * failure) and returns the untouched outcome. The offer identity is filled
   * in once the server resolves it, so a refusal before that point is still
   * recorded, just without an offer.
   */
  async activate(
    userId: string,
    request: ActivationRequestDto,
    /** #3096 — the app build from `readTapClient(req)`; tap row only. */
    client?: TapClient,
  ): Promise<ActivationResponse> {
    const tap: TrackingTapContext = {
      flow: 'gototrack_activate',
      partner: 'involve',
      userId,
      offerId: null,
      merchantId: null,
      startedAtMs: Date.now(),
      client,
      // #3109 — the row's id, chosen now so the link can carry it.
      tapId: new Types.ObjectId(),
    };
    let response: ActivationResponse;
    try {
      response = await this.activateUnrecorded(userId, request, tap);
    } catch (error) {
      try {
        this.trackingTaps?.recordFailure(tap, error);
      } catch {
        // Telemetry only; the caller gets the original error.
      }
      throw error;
    }
    try {
      this.trackingTaps?.recordSuccess(tap);
      // #3109 — the tap ID goes on the member's copy only, after the
      // activation receipt (`aff_sub2`) was stamped and the activation saved:
      // the stored activation link never carries it.
      if (this.trackingTaps) {
        response = this.trackingTaps.stampResult(tap, response);
      }
    } catch {
      // Telemetry only; the caller gets the link.
    }
    return response;
  }

  private async activateUnrecorded(
    userId: string,
    request: ActivationRequestDto,
    tap: TrackingTapContext,
  ): Promise<ActivationResponse> {
    assertGototrackEnabled();
    const validatedUserId = this.validatedUserId(userId);
    // Issue #971 — apply the settings/consent gate to every source, and
    // treat a missing settings row as opt-out. The pre-fix code only
    // gated the gototrack* sources and read `settings?.enabled === false`,
    // which fails open when the user has no settings row at all. Removing
    // the bypass sources plus this gate closes the mint bypass.
    const settings = await this.userSettingsModel
      .findOne({ user_id: validatedUserId })
      .lean();
    if (settings?.enabled !== true) {
      throw new BadRequestException('GoGoTrack tracking is disabled');
    }
    const mintIdentity = await this.resolveMintIdentity(request.merchantId);
    tap.offerId = mintIdentity.offer_id;
    tap.merchantId = mintIdentity.network_merchant_id;
    await this.assertDetectionEventMatchesActivation(
      validatedUserId,
      request,
      mintIdentity.network_merchant_id,
    );
    // #3118: no link for a programme the partner forbids cashback on, new or
    // stored, including the programme a relinked card wraps. Checked before the
    // stored-activation lookup, which would otherwise hand back a link made
    // before the flag.
    await assertInvolveCardAllowsCashback(
      this.offerModel,
      mintIdentity.offer_id,
    );

    if (request.detectionEventId) {
      const existingActivation = await this.activationEventModel
        .findOne(
          mongoFilter({
            user_id: validatedUserId,
            detection_event_id: requireObjectIdHex(
              request.detectionEventId,
              'detection event id',
            ),
          }),
        )
        .lean();

      if (existingActivation) {
        // F8 — activation is idempotent on (user, detection_event). Retries
        // from the native prompt / deeplink resume / agent path all hit
        // this branch and would previously see a 400 "already activated"
        // error, which the client surfaced as failure copy. Return the
        // prior row's deeplink instead so the retry is a no-op success.
        const existingDeeplink =
          (existingActivation as { deeplink?: string })?.deeplink ?? '';
        const existingActivationId = getDocumentId(existingActivation) || '';

        if (existingDeeplink && existingActivationId) {
          // #3118: the stored link tracks the programme on its own row, which
          // can differ from the merchant's mapping once a merchant is remapped.
          const storedOfferId = (existingActivation as { offer_id?: unknown })
            .offer_id;
          if (
            typeof storedOfferId === 'number' &&
            Number.isSafeInteger(storedOfferId) &&
            storedOfferId > 0 &&
            storedOfferId !== mintIdentity.offer_id
          ) {
            await assertInvolveCardAllowsCashback(
              this.offerModel,
              storedOfferId,
            );
          }
          if (!isTrustedInvolveTrackingLink(existingDeeplink)) {
            throw new BadGatewayException({
              message:
                'Cashback tracking is temporarily unavailable for this shop.',
              code: 'GOTOTRACK_UNTRUSTED_TRACKING_LINK',
            });
          }
          return {
            activationEventId: existingActivationId,
            deeplink: withActivationSubId(
              existingDeeplink,
              existingActivationId,
            ),
          };
        }

        // Empty deeplink = the reserved-row branch inserted the (user,
        // detection_event) claim but hasn't finished the Involve mint yet.
        // A second caller arriving in that gap MUST NOT steal the mint —
        // return 409 so the client retries after a short delay rather
        // than surfacing this to the user as a hard failure.
        throw new HttpException(
          {
            message:
              'GoGoTrack activation is already in progress. Please retry in a moment.',
            code: 'GOTOTRACK_ACTIVATION_IN_FLIGHT',
          },
          409,
        );
      }
    }

    if (request.detectionEventId) {
      return this.activateWithReservedDetectionEvent(
        validatedUserId,
        request,
        mintIdentity,
      );
    }

    // Phase D — pre-generate the activation event's `_id` so the aff_sub2 we
    // stamp on the tracking link and the row we persist share ONE identity.
    // Letting Mongo assign _id on insert would race the click: the click URL
    // needs the id to be known before the redirect, and Involve's echo of
    // aff_sub2 back through the conversion postback needs to resolve to a row
    // that actually carries that id.
    const activationId = new Types.ObjectId();
    const deeplinkDoc = await this.createAffiliateDeeplink(
      validatedUserId,
      request,
      mintIdentity,
    );
    const deeplink = withActivationSubId(
      this.resolveAffiliateDeeplink(deeplinkDoc),
      activationId.toHexString(),
    );

    const activation = await this.activationEventModel.create({
      _id: activationId,
      user_id: validatedUserId,
      detection_event_id: request.detectionEventId,
      merchant_id: request.merchantId,
      offer_id: mintIdentity.offer_id,
      network_merchant_id: mintIdentity.network_merchant_id,
      source: request.source,
      deeplink,
    });

    await this.analytics.capture(
      'gototrack_activation_completed',
      { platform: 'api', userId },
      {
        merchant_id: request.merchantId,
        offer_id: mintIdentity.offer_id,
        network_merchant_id: mintIdentity.network_merchant_id,
        source: request.source,
        ...activationDetailProperties({
          inventoryKind: 'gototrack',
          brandName: mintIdentity.merchant_name,
        }),
      },
    );

    return {
      activationEventId: getDocumentId(activation) || '',
      deeplink,
    };
  }

  private async activateWithReservedDetectionEvent(
    validatedUserId: string,
    request: ActivationRequestDto,
    mintIdentity: MintIdentity,
  ): Promise<ActivationResponse> {
    // Phase D — same pre-generation rationale as the un-reserved branch: the
    // aff_sub2 stamped on the click and the row's `_id` must be one identity,
    // and the reservation-INSERT is what claims the (user, detection_event)
    // unique row, so the id has to be known before that insert.
    const activationId = new Types.ObjectId();
    let activation: GototrackActivationEventDocument;
    try {
      activation = await this.activationEventModel.create({
        _id: activationId,
        user_id: validatedUserId,
        detection_event_id: request.detectionEventId,
        merchant_id: request.merchantId,
        offer_id: mintIdentity.offer_id,
        network_merchant_id: mintIdentity.network_merchant_id,
        source: request.source,
        deeplink: '',
      });
    } catch (error) {
      if (isMongoDuplicateKeyError(error)) {
        // F8 — a duplicate-key on the reserved insert means a concurrent
        // caller already claimed the (user, detection_event) slot and its
        // mint is in flight. 409 so the client retries — the retry then
        // hits the pre-insert idempotency branch above and returns the
        // finished deeplink once the racer's mint has resolved.
        throw new HttpException(
          {
            message:
              'GoGoTrack activation is already in progress. Please retry in a moment.',
            code: 'GOTOTRACK_ACTIVATION_IN_FLIGHT',
          },
          409,
        );
      }

      throw error;
    }

    try {
      const deeplinkDoc = await this.createAffiliateDeeplink(
        validatedUserId,
        request,
        mintIdentity,
      );
      const deeplink = withActivationSubId(
        this.resolveAffiliateDeeplink(deeplinkDoc),
        activationId.toHexString(),
      );
      const updatedActivation =
        await this.activationEventModel.findByIdAndUpdate(
          activation._id,
          { deeplink },
          { returnDocument: 'after' },
        );
      if (!updatedActivation) {
        throw new BadRequestException(
          'GoGoTrack activation could not be saved',
        );
      }

      await this.analytics.capture(
        'gototrack_activation_completed',
        { platform: 'api', userId: validatedUserId },
        {
          merchant_id: request.merchantId,
          offer_id: mintIdentity.offer_id,
          network_merchant_id: mintIdentity.network_merchant_id,
          source: request.source,
          ...activationDetailProperties({
            inventoryKind: 'gototrack',
            brandName: mintIdentity.merchant_name,
          }),
        },
      );

      return {
        activationEventId: getDocumentId(updatedActivation) || '',
        deeplink,
      };
    } catch (error) {
      await this.activationEventModel.deleteOne({ _id: activation._id });
      throw error;
    }
  }

  /**
   * The mint identity is OURS, not the caller's.
   *
   * Activation used to mint with the `offerId`/`networkMerchantId` the client
   * sent, so any authenticated caller could mint an arbitrary offer/merchant
   * pair against the paid provider — and varying them per call defeated the
   * in-flight de-dupe cache. Both now come from the merchant record, keyed by
   * `merchantId` alone.
   *
   * Seeded merchants ship with placeholder zero ids, so a zero is a
   * configuration error, never a real Involve identifier — reject rather than
   * call the provider with zeros.
   */
  private async resolveMintIdentity(merchantId: string): Promise<MintIdentity> {
    const merchant = (await this.merchantModel
      .findOne(
        mongoFilter({
          merchant_id: requireTrimmedString(merchantId, 128, 'merchant id'),
          enabled: true,
        }),
      )
      .lean()) as LeanMerchant | null;

    if (!merchant) {
      throw new BadRequestException('Unknown or disabled GoGoTrack merchant');
    }
    if (!merchant.offer_id || !merchant.network_merchant_id) {
      throw new BadRequestException(
        'GoGoTrack merchant is not activatable yet',
      );
    }
    return {
      offer_id: merchant.offer_id,
      network_merchant_id: merchant.network_merchant_id,
      merchant_name: merchant.merchant_name,
    };
  }

  private async createAffiliateDeeplink(
    validatedUserId: string,
    request: ActivationRequestDto,
    identity: MintIdentity,
  ): Promise<unknown> {
    try {
      return await this.involveService.createAffiliate(
        {
          offer_id: identity.offer_id,
          merchant_id: identity.network_merchant_id,
          deeplink: '',
        },
        validatedUserId,
      );
    } catch (error) {
      // Already-shaped errors (e.g. InvolveService.signIn's 502
      // GOGOSENSE_UPSTREAM_AUTH_FAILED) pass through unwrapped.
      if (error instanceof HttpException) {
        throw error;
      }

      const upstreamStatusCode = getAffiliateNetworkStatusCode(error);
      if ([400, 404, 422].includes(upstreamStatusCode ?? 0)) {
        throw new HttpException(
          {
            message:
              'GoGoTrack deeplink is unavailable for this merchant activation.',
            code: GOGOSENSE_DEEPLINK_UNAVAILABLE,
            upstreamStatusCode,
          },
          422,
        );
      }

      // Staging incident 2026-07-10: everything else (upstream 5xx/401/429,
      // network failures) rethrew raw and Nest rendered a bare 500. An
      // affiliate-network failure is a gateway problem — surface it as 502.
      throw new HttpException(
        {
          message:
            'This service is temporarily unavailable. Please try again in a moment or contact support if it keeps happening.',
          code: GOGOSENSE_UPSTREAM_UNAVAILABLE,
          upstreamStatusCode,
        },
        502,
      );
    }
  }

  private resolveAffiliateDeeplink(deeplinkDoc: unknown): string {
    return (
      (deeplinkDoc as { deeplink?: string; tracking_link?: string })
        ?.deeplink ||
      (deeplinkDoc as { tracking_link?: string })?.tracking_link ||
      ''
    );
  }

  private async assertDetectionEventMatchesActivation(
    userId: string,
    request: ActivationRequestDto,
    networkMerchantId: number,
  ) {
    if (!request.detectionEventId) {
      // Issue #971 — every remaining activation source (gototrack,
      // gototrack_background_prompt, gototrack_agent) originates from a
      // detection event, so the id is unconditionally required.
      throw new BadRequestException(
        'GoGoTrack activation requires a detection event',
      );
    }

    const detectionEventId = requireObjectId(
      request.detectionEventId,
      'detection event id',
    );

    const detectionEvent = await this.detectionEventModel
      .findOne(
        mongoFilter({
          _id: detectionEventId,
          user_id: userId,
          merchant_id: requireTrimmedString(
            request.merchantId,
            128,
            'merchant id',
          ),
          network_merchant_id: requireFiniteNumber(
            networkMerchantId,
            'network merchant id',
          ),
          matched: true,
        }),
      )
      .lean();

    if (!detectionEvent) {
      throw new BadRequestException(
        'Invalid GoGoTrack detection event for activation',
      );
    }
  }

  async getTimeline(userId: string) {
    const validatedUserId = this.validatedUserId(userId);
    const [detections, activations] = await Promise.all([
      this.detectionEventModel
        .find({ user_id: validatedUserId })
        .sort({ observed_at: -1 })
        .limit(50)
        .lean(),
      this.activationEventModel
        .find({ user_id: validatedUserId })
        .sort({ createdAt: -1 })
        .limit(50)
        .lean(),
    ]);

    return { detections, activations };
  }

  /**
   * `GET /gototrack/timeline`: the member's history without any stored
   * activation link (#3130). A manual offer's row stores the offer's raw
   * partner link without the member tag (the tagged copy goes only to the
   * activate response). The history is read-only; a member reopens a shop
   * through Shop Now, which mints a tagged link. The agent timeline keeps
   * reading `getTimeline`, which only uses the link's presence.
   */
  async getMemberTimeline(userId: string) {
    const { detections, activations } = await this.getTimeline(userId);
    return {
      detections,
      activations: activations.map(({ deeplink: _storedLink, ...row }) => row),
    };
  }

  async createScreenshotJob(userId: string) {
    const validatedUserId = this.validatedUserId(userId);
    const settings = await this.userSettingsModel
      .findOne({ user_id: validatedUserId })
      .lean();
    // #953 — fail-closed: missing row / missing field / explicit false all
    // refuse. Pre-fix `settings && (...)` let null skip the gate entirely.
    if (
      settings?.enabled !== true ||
      settings.screenshot_recovery_enabled === false
    ) {
      throw new BadRequestException('Screenshot recovery is disabled');
    }
    return this.screenshotJobModel.create({
      user_id: validatedUserId,
      status: 'pending',
      expires_at: new Date(Date.now() + SCREENSHOT_JOB_TTL_MS),
    });
  }

  async getScreenshotJob(userId: string, jobId: string) {
    const validatedUserId = this.validatedUserId(userId);
    const validatedJobId = requireObjectId(jobId, 'screenshot job id');
    return this.screenshotJobModel
      .findOne({
        _id: validatedJobId,
        user_id: validatedUserId,
        expires_at: mongoose.trusted({ $gt: new Date() }),
      })
      .lean();
  }

  async getSettings(userId: string) {
    const validatedUserId = this.validatedUserId(userId);
    const settings = await this.userSettingsModel
      .findOne({ user_id: validatedUserId })
      .lean();
    // #A1 — `feature_enabled` mirrors the server kill-switch so the
    // mobile client can render a "paused" surface without needing to
    // decode a 503 body. This is the L2 half of the kill-switch stack:
    // the server tells the client "we're off", and the client hides
    // GoGoTrack CTAs (Phase B ships the client half).
    //
    // Missing-row and explicit-default rows must share one shape so
    // detect/activate fail-closed identically (`enabled !== true`).
    const feature_enabled = isGototrackEnabled();
    return {
      user_id: validatedUserId,
      enabled: false,
      usage_stats_enabled: false,
      notification_listener_enabled: false,
      screenshot_recovery_enabled: true,
      background_prompts_enabled: false,
      ...settings,
      feature_enabled,
    };
  }

  async updateSettings(userId: string, settings: GototrackSettingsDto) {
    assertGototrackEnabled();
    const validatedUserId = this.validatedUserId(userId);
    const update: Record<string, boolean> = {};

    if (settings.enabled !== undefined) {
      update.enabled = settings.enabled;
    }
    if (settings.usageStatsEnabled !== undefined) {
      update.usage_stats_enabled = settings.usageStatsEnabled;
    }
    if (settings.notificationListenerEnabled !== undefined) {
      update.notification_listener_enabled =
        settings.notificationListenerEnabled;
    }
    if (settings.screenshotRecoveryEnabled !== undefined) {
      update.screenshot_recovery_enabled = settings.screenshotRecoveryEnabled;
    }
    if (settings.backgroundPromptsEnabled !== undefined) {
      update.background_prompts_enabled = settings.backgroundPromptsEnabled;
    }

    if (
      (settings.backgroundPromptsEnabled === true ||
        settings.usageStatsEnabled === true) &&
      settings.enabled !== false
    ) {
      update.enabled = true;
    }
    // F1 — background prompts require usage-stats detection. A partial
    // upsert that only sets `background_prompts_enabled` would otherwise
    // materialize schema default `usage_stats_enabled: false` and make
    // every subsequent detect 400 forever.
    if (
      settings.backgroundPromptsEnabled === true &&
      settings.usageStatsEnabled !== false
    ) {
      update.usage_stats_enabled = true;
    }

    return this.userSettingsModel
      .findOneAndUpdate(
        { user_id: validatedUserId },
        {
          $set: update,
        },
        { returnDocument: 'after', upsert: true },
      )
      .lean();
  }

  private validatedUserId(userId: string): string {
    return requireObjectId(userId, 'user id').toHexString();
  }
}
