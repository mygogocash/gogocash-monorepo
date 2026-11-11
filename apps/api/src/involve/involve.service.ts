import {
  BadGatewayException,
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  type OnModuleInit,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';

import {
  CreateAffiliateAiDto,
  CreateAffiliateDto,
  RequestGetConversion,
} from './dto/create-involve.dto';
import { INVOLVE_GENERAL_DESTINATION_SENTINEL } from './involve-general-destination';
import { assertLegacyMintDestination } from './legacy-mint-destination';
import { UpdateInvolveDto } from './dto/update-involve.dto';
import axios from 'axios';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { InjectModel } from '@nestjs/mongoose';
import { Offer } from '../offer/schemas/offer.schema';
import mongoose, { isValidObjectId, Model, Types } from 'mongoose';
import type { Collection } from 'mongoose';
import { Deeplink, XTRA_CLICK_SOURCE } from './schemas/deeplink.schema';
import { requireObjectId } from 'src/common/mongo-query';
import {
  resolveMemberRejectionFields,
  withoutPartnerRejectionNotes,
} from 'src/common/conversion-rejection-reason';
import { User } from 'src/user/schemas/user.schema';
import { ResponseGenerateDeeplink } from './dto/deeplink.dto';
import {
  assertBrandMintCircuitAllowsAttempt,
  brandMintCircuitShouldHideCatalog,
  brandMintFailureCircuitInc,
  brandMintSuccessCircuitSet,
  mintOfferLookupAvailabilityFilter,
} from './brand-mint-circuit';
import { convertToTHB, convertToUSD } from 'src/utils/helper';
import { Category } from 'src/offer/schemas/category.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { buildUserConversionScopeFilter } from 'src/withdraw/conversion-user-id.util';
import { buildConversionOfferLookupVariables } from 'src/withdraw/conversion-offer-identity.util';
import { buildConversionPayoutStages } from 'src/withdraw/conversion-payout-stages';
import { resolveMaxCapEnforceFrom } from 'src/withdraw/withdraw-conversion-cap';
import { resolvePaidOnlyWithdrawFrom } from 'src/common/confirmed-conversion';
import {
  memberConversionStatusWord,
  memberHoldFactsProjection,
  memberPaidOnlyFactsProjection,
} from 'src/withdraw/member-conversion-status';
import {
  resolveManualActivationRetentionMs,
  resolveTrackingPeriod,
  type TrackingPeriodFields,
} from 'src/offer/tracking-period.util';
import {
  MANUAL_OFFER_PROVIDER_IDENTITY_INDEX,
  MANUAL_OFFER_PROVIDER_IDENTITY_INDEX_KEYS,
  MANUAL_OFFER_PROVIDER_IDENTITY_PARTIAL_FILTER,
} from 'src/offer/manual-offer-provider-identity';
import {
  INVOLVE_SHOP_SOURCE,
  InvolveShop,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import { STUCK_RESERVATION_GRACE_MS } from 'src/ops-alert/stuck-mint-reservation-alert.service';
import {
  isAccesstradeTrackingLink,
  isTrustedInvolveTrackingLink,
} from 'src/affiliate/tracking-link-authority';
import { memberTagUnavailable } from 'src/affiliate/member-tag';
import type {
  CatalogueSyncOptions,
  OfferLookupOptions,
} from 'src/affiliate/affiliate-provider.interface';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import {
  assertInvolveCardAllowsCashback,
  assertInvolveWrappedProgrammeAllowsCashback,
  CASHBACK_ALLOWED_CLAUSE,
  involveProgrammeForbidsCashback,
} from 'src/offer/cashback-allowed';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';
import {
  AFFILIATE_MINT_RESERVATION_COLLECTION,
  AFFILIATE_MINT_RESERVATION_LEGACY_TTL_INDEX,
  AFFILIATE_MINT_RESERVATION_PREVIOUS_TTL_INDEX,
  AFFILIATE_MINT_RESERVATION_RETENTION_MS,
  AFFILIATE_MINT_RESERVATION_STUCK_SWEEP_INDEX,
  AFFILIATE_MINT_RESERVATION_TTL_INDEX,
  AffiliateMintReservation,
  type AffiliateMintReservationFailureCode,
  type AffiliateMintReservationStatus,
} from './schemas/affiliate-mint-reservation.schema';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import {
  buildManagedAffiliateSyncUpdate,
  keepStoredPayoutCap,
  missingFromFeedUnavailableFilter,
  resolveConfiguredSyncMarket,
  unavailableAffiliateSyncPatch,
} from 'src/affiliate/affiliate-commercial-sync';
import {
  involveProgrammeIntake,
  withIntakeAnswer,
} from 'src/affiliate/programme-intake-rules';
import {
  auditCatalogueVisibility,
  auditPartnerSyncCommercialChange,
  catalogueRowName,
  catalogueSyncActor,
  hideProgrammesMissingFromFeed,
  isFeedRefused,
  partnerHiddenFields,
  readFeedBaseline,
  recordFeedVerdict,
  shortListVerdict,
  type CatalogueVisibilityRow,
  type FeedVerdict,
} from 'src/affiliate/catalogue-visibility';
import { PARTNER_SYNC_COMMERCIAL_AUDIT_FIELDS } from 'src/admin/activity/offer-programme-activity';
import {
  CAP_CURRENCY_GUARD_FIELDS,
  capCurrencyGuardMode,
  type HeldCapCurrency,
  planCapCurrencyWrite,
  reportHeldCapCurrencies,
  settleCapCurrency,
  withCapCurrencyPlan,
} from 'src/affiliate/cap-currency-guard';
import {
  flagManualMemberRateAfterPartnerSync,
  type ManualFeeFlagInput,
  manualFeeFlagPercent,
  mayFlagManualMemberRate,
  PROGRAM_FEE_FLAG_FIELDS,
} from 'src/offer/program-fee-mode';
import { PartnerFeedBaseline } from 'src/affiliate/schemas/partner-feed-baseline.schema';
import {
  dispatchCatalogueShortListAlert,
  dispatchCatalogueVisibilityAlert,
} from 'src/ops-alert/catalogue-visibility-alert';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  buildInPlaceInvolveTrackingRelinkPatch,
  findUniqueInvolveTrackingReplacement,
  liveInvolveGenerateIds,
  type InvolveTrackingFeedRow,
} from './involve-tracking-identity-relink';
import {
  mapPool,
  probeInvolveTrackingHop,
  TRACKING_HOP_PROBE_CONCURRENCY,
} from './involve-tracking-hop';
import { persistHopObservationAndMaybeHide } from './involve-tracking-liveness-persist';
import { relinkMissingInvolveTrackingIdentities } from './involve-tracking-relink-apply';
import { isTrackingLivenessProbesEnabled } from './involve-tracking-liveness-gate';
import { dispatchTrackingHopHiddenAlert } from 'src/ops-alert/tracking-hop-hidden-alert';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { InvolveMintQuotaService } from './involve-mint-quota.service';
import {
  GOTOTRACK_ACTIVATION_EVENT_COLLECTION,
  MANUAL_OFFER_ACTIVATION_SOURCE,
  MANUAL_OFFER_ACTIVATION_TTL_INDEX,
  type GototrackActivationEvent,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';

export { AFFILIATE_MINT_RESERVATION_COLLECTION } from './schemas/affiliate-mint-reservation.schema';

/** #2885 — result of `POST /involve/import-offer`. Ids and names only. */
export type InvolveOfferImportResult = {
  outcome: 'imported' | 'already_in_admin';
  offer: {
    _id: string;
    offer_id: number;
    status: string | null;
    name: string | null;
  };
};

/** #3112 S1: what one sync's missing-from-feed sweep decided and did. */
type InvolveSweepOutcome = {
  verdict: FeedVerdict | null;
  /** The sweep ran (a non-empty list the guard let through). */
  swept: boolean;
  /** Programmes this run hid that were not hidden before. */
  hidden: CatalogueVisibilityRow[];
};

/** #3112 S1: who hides a programme when its mint circuit trips. */
const MINT_CIRCUIT_ACTOR = {
  type: 'system' as const,
  id: 'mint-circuit:involve',
  label: 'Involve mint circuit',
};

export class InvolveConversionSyncError extends Error {
  readonly code: string;
  readonly statusCode?: number;
  readonly retryAfterMs?: number;

  constructor(input: {
    code: string;
    statusCode?: number;
    retryAfterMs?: number;
  }) {
    super(input.code);
    this.name = 'InvolveConversionSyncError';
    this.code = input.code;
    this.statusCode = input.statusCode;
    this.retryAfterMs = input.retryAfterMs;
  }
}

/** Stable error code: Involve /authenticate rejected our credentials. */
const GOGOSENSE_UPSTREAM_AUTH_FAILED = 'GOGOSENSE_UPSTREAM_AUTH_FAILED';
const GOGOSENSE_DEEPLINK_UNAVAILABLE = 'GOGOSENSE_DEEPLINK_UNAVAILABLE';
const AFFILIATE_SOURCE = 'involve';
const DESTINATION_IDENTITY_INDEX = 'affiliate_destination_identity_unique_v1';
// One mint can include authentication, a 401 refresh, and one retried provider
// request. Keep the lease longer than that bounded sequence so a successful
// owner still has time to durably fence the provider result.
//
// #1809: raised 10s -> 20s on the first day of live latency telemetry
// (affiliate_deeplink_provider_call): successful provider calls were observed
// at 8,550ms and 9,700ms, i.e. the provider's NORMAL success tail sat within
// 15% of the old cutoff, and each such call was one slow response away from a
// fenced reservation and a manual clear (#1808 took two in two days). This
// costs no user-visible latency: the app stops awaiting at its own
// DEFAULT_MINT_TIMEOUT_MS (2.5s) and the server call continues in the
// background, so a longer budget only converts would-be fences into cached
// successes. The lease moves with it — the worst bounded sequence at 20s per
// request approaches the old 60s lease, and a lease that expires mid-sequence
// reopens the double-mint window it exists to close.
const MINT_LEASE_MS = 120_000;
// Exported so the offer-index budget can assert it covers a full paged read.
// A whole-read deadline smaller than one page's allowance can never be met.
export const PROVIDER_TIMEOUT_MS = 20_000;

// #1331 — the Involve Bearer token was cached with NO ttl and no out-of-band
// refresh under a per-instance in-memory store, so on a cold or evicted cache
// (deploy, scale-out, restart) the full PROVIDER_TIMEOUT_MS /authenticate ran
// on a member's click, ahead of /deeplink/generate — a ~10s tax on the mint
// that the 2.5s client cap turns into the "did not activate in time" wall.
//
// Bound the cache retention and pre-warm the token out-of-band so a click reads
// a warm token instead of paying for /authenticate. Per Involve Publisher API
// v2 docs, Bearer JWTs live 2 hours (120m) and should be cached for ~110
// minutes with proactive refresh under the 2h TTL; the existing 401-refresh in
// the mint path stays as the correctness backstop if a token is rejected early.
// ttl is milliseconds (cache-manager v7).
const INVOLVE_TOKEN_CACHE_TTL_MS = 110 * 60 * 1000;
const RESERVATION_POLL_MS = 25;
const RESERVATION_WAIT_MS = PROVIDER_TIMEOUT_MS + 5_000;
const PROVIDER_RESULT_PERSIST_ATTEMPTS = 3;
const PROVIDER_REJECTION_RETRY_COOLDOWN_MS = 30_000;
/**
 * #2153 — recorded as `provider_status_code` when the provider answered 200 and
 * our own tracking-host allowlist refused the payload. Honest about what the
 * upstream did, and distinguishable from a real provider 4xx.
 */
const PROVIDER_ANSWERED_STATUS = 200;
type DestinationIdentity = {
  source: typeof AFFILIATE_SOURCE;
  user_id: Types.ObjectId;
  offer_id: number;
  merchant_id: number;
  destination_hash: string;
  destination_url: string;
};

type DeeplinkCacheRow = {
  _id?: unknown;
  source?: string;
  deeplink?: string;
  destination_hash?: string;
  destination_url?: string;
};

type AffiliateMintDiagnosticStage =
  | 'provider_call_uncertain'
  | 'provider_rejection_persist'
  | 'provider_result_persist'
  | 'provider_result_unavailable'
  | 'completion_fence_lost'
  | 'reservation_commit';

type AffiliateMintDiagnosticStatus = AffiliateMintReservationStatus | 'unknown';

type AffiliateMintDiagnosticErrorClass =
  | 'provider_http_error'
  | 'provider_response_error'
  | 'provider_transport_error'
  | 'reservation_write_error'
  | 'reservation_cas_miss'
  | 'unexpected_status'
  | 'tracked_deeplink_missing'
  | 'completion_fence_missing';

type AffiliateProviderCallOutcome =
  | 'success'
  | 'auth_rejected'
  | 'definitive_rejection'
  | 'uncertain_failure'
  | 'invalid_response';

function affiliateMintDiagnosticStatus(
  status: unknown,
): AffiliateMintDiagnosticStatus {
  switch (status) {
    case 'reserved':
    case 'pre_mint_failed':
    case 'provider_started':
    case 'provider_rejected':
    case 'provider_succeeded':
    case 'committed':
      return status;
    default:
      return 'unknown';
  }
}

function sanitizedIndexErrorContext(error: unknown): string {
  const candidate =
    typeof error === 'object' && error !== null
      ? (error as { code?: unknown; codeName?: unknown; name?: unknown })
      : {};
  const name =
    typeof candidate.name === 'string' && candidate.name.trim()
      ? candidate.name.trim()
      : 'unknown';
  const code =
    typeof candidate.code === 'number' || typeof candidate.code === 'string'
      ? String(candidate.code)
      : 'unknown';
  const codeName =
    typeof candidate.codeName === 'string' && candidate.codeName.trim()
      ? candidate.codeName.trim()
      : 'unknown';
  return `name=${name} code=${code} codeName=${codeName}`;
}

/**
 * #6103: a relink that our own read or write skipped is not a verdict on the
 * card. The partner error stays the one that is fenced. This mark tells
 * `runOwnedMintAttempt` to count the refusal without hiding the catalogue.
 */
const relinkInfraSkips = new WeakSet<object>();

function markInvolveRelinkInfraSkip(error: unknown): unknown {
  if (typeof error === 'object' && error !== null) {
    relinkInfraSkips.add(error);
  }
  return error;
}

function isInvolveRelinkInfraSkip(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && relinkInfraSkips.has(error)
  );
}

/** `loadOfferIndex` rejects the waiter's own budget as this exact message. */
function catalogueReadSkipReason(error: unknown): 'timeout' | 'error' {
  return error instanceof Error && error.message === 'OFFER_INDEX_TIMEOUT'
    ? 'timeout'
    : 'error';
}

function canonicalCredentialFreeHttpUrl(
  value: unknown,
  allowEmpty: boolean,
): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return allowEmpty ? '' : null;
  try {
    const url = new URL(trimmed);
    const safeProtocol = url.protocol === 'https:' || url.protocol === 'http:';
    if (!safeProtocol || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function canonicalRequestedDestination(value: unknown): string {
  const canonical = canonicalCredentialFreeHttpUrl(value, true);
  if (canonical === null) {
    throw new BadRequestException(
      'deeplink must be empty or a credential-free HTTP(S) URL',
    );
  }
  return canonical;
}

/**
 * #2153 — raised when the provider answered but WE refused the tracking URL it
 * returned. A distinct type, not a bare `BadGatewayException`, because the mint
 * reservation must be able to tell this apart from a provider outage: here the
 * provider demonstrably acted and we discarded the result, so the attempt is
 * not ambiguous and must not take the permanent `provider_started` fence.
 *
 * Extends `BadGatewayException` with the same string payload it used to throw,
 * so every existing caller and assertion sees an unchanged 502 shape.
 */
class ProviderTrackingUrlRejected extends BadGatewayException {}

function canonicalTrackedDestination(value: unknown): string {
  const canonical = canonicalCredentialFreeHttpUrl(value, false);
  if (canonical === null) {
    throw new ProviderTrackingUrlRejected(
      'Affiliate provider returned an invalid tracking URL',
    );
  }
  return canonical;
}

function trustedInvolveTrackingDestination(value: unknown): string {
  const canonical = canonicalTrackedDestination(value);
  if (!isTrustedInvolveTrackingLink(canonical)) {
    throw new ProviderTrackingUrlRejected(
      'Affiliate provider returned an untrusted tracking URL',
    );
  }
  return canonical;
}

function destinationHash(destination: string): string {
  return createHash('sha256').update(destination, 'utf8').digest('hex');
}

function destinationIdentityHash(destination: string): string {
  return destinationHash(
    destination ? destination : INVOLVE_GENERAL_DESTINATION_SENTINEL,
  );
}

function reservationId(identity: DestinationIdentity): string {
  return destinationHash(
    [
      identity.source,
      identity.user_id.toHexString(),
      identity.offer_id,
      identity.merchant_id,
      identity.destination_hash,
    ].join(':'),
  );
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * Involve HTTP status from an axios-shaped failure.
 * Prefers the transport status; falls back to Involve's body `status_code`.
 */
function providerHttpStatus(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null;
  const response = (
    error as {
      response?: { status?: unknown; data?: { status_code?: unknown } };
    }
  ).response;
  if (typeof response?.status === 'number' && response.status > 0) {
    return response.status;
  }
  if (
    typeof response?.data?.status_code === 'number' &&
    response.data.status_code > 0
  ) {
    return response.data.status_code;
  }
  return null;
}

/**
 * Definitive provider rejections where Involve could not have minted a link.
 *
 * Only response codes with an established no-mint meaning are reclaimable.
 * Ambiguous 4xx responses such as 408/409, timeouts, 5xx, and network drops
 * stay uncertain (`provider_started` fenced) because the provider may have
 * acted. Lazada CPS 422 "Program is not available in Involve Asia" is the
 * production recovery case for #1232.
 *
 * 429 belongs here for the same reason (#1243): the provider refused the
 * request at its cap BEFORE generating a deeplink, so no mint can have
 * occurred and reclaiming cannot double-spend the 1,000-unique/30-day
 * `/deeplink/generate` budget. Omitting it had two costs — the reservation
 * stayed `provider_started` forever, so every later Shop Now for that
 * user×offer hard-503'd (the stuck state 2b6bf6a6 fixed for the other
 * definitive 4xx codes), and the error left as a plain axios Error that the
 * global filter rendered as 500, so a provider cap reached error tracking as
 * `affiliate_mint_fallback:server_error` instead of a triageable
 * `:rate_limited:provider`. `providerRejectionFailureCode` and
 * `providerRejectionException` already had their 429 branches written; both
 * were unreachable purely because of this omission.
 */
function providerErrorMessage(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const message = (error as { response?: { data?: { message?: unknown } } })
    .response?.data?.message;
  return typeof message === 'string' && message.trim()
    ? message.trim()
    : undefined;
}

/**
 * Involve's `/deeplink/generate` returns HTTP 500 with
 * `{"status":"error","message":"Something went wrong","data":[]}` for invalid
 * `offer_id`, non-whitelisted destination URLs, and other business-rule
 * violations (documented in Involve Publisher API v2 `skill.md` & `openapi.yaml`).
 * Despite the 500 status code, this is a permanent client/input rejection where
 * no tracking link was minted, unlike a bare 500/502/503 gateway fault.
 */
function isInvolvePermanentDeeplink500Rejection(error: unknown): boolean {
  if (providerHttpStatus(error) !== 500) return false;
  const msg = providerErrorMessage(error);
  return typeof msg === 'string' && /^something went wrong$/i.test(msg);
}

/**
 * Involve returns HTTP 401 with `{"status":"error","message":"Incorrect arguments..."}`
 * when required parameters are missing (e.g. `/conversions/range` without `start_date`).
 * Per Involve API v2 docs, validation 401s must NOT trigger token re-authentication
 * or retry.
 */
function isInvolveValidation401Error(error: unknown): boolean {
  if (providerHttpStatus(error) !== 401) return false;
  const msg = providerErrorMessage(error);
  return typeof msg === 'string' && /^incorrect arguments/i.test(msg);
}

function isRetriableInvolveAuthError(error: unknown): boolean {
  return (
    providerHttpStatus(error) === 401 && !isInvolveValidation401Error(error)
  );
}

function isDefinitiveProviderRejection(error: unknown): boolean {
  const status = providerHttpStatus(error);
  return (
    status === 400 ||
    status === 404 ||
    status === 422 ||
    status === 429 ||
    isInvolvePermanentDeeplink500Rejection(error)
  );
}

function providerRejectionFailureCode(
  status: number,
): AffiliateMintReservationFailureCode {
  if (status === 422) return 'provider_program_unavailable';
  if (status === 404) return 'provider_offer_not_found';
  if (status === 429) return 'provider_rate_limited';
  return 'provider_rejected';
}

function providerRejectionException(
  status: number,
  error: unknown,
): HttpException {
  const messageFromBody = providerErrorMessage(error);
  if (status === 422) {
    return new UnprocessableEntityException({
      message:
        messageFromBody ||
        'This cashback program is not available right now. Please try another shop.',
      code: 'PROVIDER_PROGRAM_UNAVAILABLE',
    });
  }
  if (status === 429) {
    return new HttpException(
      {
        message:
          'Cashback tracking is busy right now. Please try again in a moment.',
        code: 'PROVIDER_RATE_LIMITED',
      },
      429,
    );
  }
  return new BadGatewayException({
    message:
      messageFromBody ||
      "We couldn't start cashback tracking for this shop. Please try again later.",
    code: 'PROVIDER_REJECTED',
    upstreamStatusCode: status,
  });
}

/**
 * #3054: how a mint was asked for. `shopNowPage` marks a mint whose destination is
 * the offer's Shop now page, which stays out of the brand mint circuit and the
 * tracking relink.
 */
export type InvolveMintOptions = { shopNowPage?: boolean };

@Injectable()
export class InvolveService implements OnModuleInit {
  private readonly logger = new Logger(InvolveService.name);
  private endpoint: string;
  private destinationIdentityIndexReady = false;
  private destinationIdentityIndexPromise: Promise<boolean> | null = null;
  private reservationRetentionIndexPromise: Promise<boolean> | null = null;
  private stuckReservationSweepIndexPromise: Promise<boolean> | null = null;
  private manualActivationRetentionIndexPromise: Promise<boolean> | null = null;
  private manualProviderIdentityIndexPromise: Promise<boolean> | null = null;
  private readonly inFlightAffiliateMints = new Map<
    string,
    Promise<DeeplinkCacheRow>
  >();
  constructor(
    @Inject(CACHE_MANAGER) private cacheManager: Cache,
    @InjectModel(Offer.name) private offerModel: Model<Offer>,
    @InjectModel(Deeplink.name) private readonly deeplinkModel: Model<Deeplink>,
    @InjectModel(User.name) private userModel: Model<User>,
    @InjectModel(Category.name) private categoryModel: Model<Category>,
    @InjectModel(Conversion.name) private conversionModel: Model<Conversion>,
    @InjectModel(FeeRate.name) private feeRateModel: Model<FeeRate>,
    @InjectModel(InvolveShop.name)
    private readonly involveShopModel: Model<InvolveShop>,
    private readonly categoryIntegrity: CategoryIntegrityService,
    @Optional() private readonly opsAlerts?: OpsAlertService,
    @Optional() private readonly mintQuota?: InvolveMintQuotaService,
    // #3112 S1: the hide audit trail and the short-list guard's baseline.
    // Optional only for hand-built specs: without the baseline store the guard
    // fails closed and the sync hides nothing (involve.module.spec asserts the
    // model is registered).
    @Optional() private readonly adminActivity?: AdminActivityService,
    @Optional()
    @InjectModel(PartnerFeedBaseline.name)
    private readonly feedBaselines?: Model<PartnerFeedBaseline>,
  ) {
    this.endpoint = `https://api.involve.asia/api`;
  }

  onApplicationBootstrap(): void {
    // Best effort only: a legacy duplicate or transient Mongo failure must not
    // take down unrelated API routes. Exact-destination minting separately
    // requires this index and fails closed before contacting the provider.
    void this.ensureDestinationIdentityIndex();
    // Retention is deliberately best-effort: a missing TTL index retains safe
    // records longer, while mint correctness remains enforced by reservations.
    void this.ensureMintReservationRetentionIndex();
    // IMPORTANT 4 (final whole-branch review): without this, the stuck-mint
    // sweep (every 10 minutes) and the admin list both COLLSCAN a 90-day
    // collection whose only other index is the TTL above. Best-effort like
    // its siblings: a missing index degrades sweep/list latency, it does not
    // change mint correctness.
    void this.ensureStuckReservationSweepIndex();
    // Manual activation receipts contain user-linked outbound URLs. Refuse new
    // receipts unless both retention and one-policy-per-provider invariants hold.
    void this.ensureManualActivationRetentionIndex();
    void this.ensureManualProviderIdentityIndex();
  }

  async ensureManualProviderIdentityIndex(): Promise<boolean> {
    if (this.manualProviderIdentityIndexPromise) {
      return this.manualProviderIdentityIndexPromise;
    }
    this.manualProviderIdentityIndexPromise = (async () => {
      try {
        await this.offerModel.collection.createIndex(
          MANUAL_OFFER_PROVIDER_IDENTITY_INDEX_KEYS,
          {
            name: MANUAL_OFFER_PROVIDER_IDENTITY_INDEX,
            unique: true,
            partialFilterExpression:
              MANUAL_OFFER_PROVIDER_IDENTITY_PARTIAL_FILTER,
          },
        );
        return true;
      } catch (error) {
        this.logger.warn(
          'Manual offer provider identity index is unavailable; new receipts remain disabled. ' +
            sanitizedIndexErrorContext(error),
        );
        return false;
      } finally {
        this.manualProviderIdentityIndexPromise = null;
      }
    })();
    return this.manualProviderIdentityIndexPromise;
  }

  async ensureManualActivationRetentionIndex(): Promise<boolean> {
    if (this.manualActivationRetentionIndexPromise) {
      return this.manualActivationRetentionIndexPromise;
    }
    this.manualActivationRetentionIndexPromise = (async () => {
      try {
        await this.deeplinkModel.db
          .collection(GOTOTRACK_ACTIVATION_EVENT_COLLECTION)
          .createIndex(
            { expires_at: 1 },
            {
              name: MANUAL_OFFER_ACTIVATION_TTL_INDEX,
              expireAfterSeconds: 0,
              partialFilterExpression: {
                source: MANUAL_OFFER_ACTIVATION_SOURCE,
              },
            },
          );
        return true;
      } catch (error) {
        this.logger.warn(
          'Manual offer activation retention index is unavailable; new receipts remain disabled. ' +
            sanitizedIndexErrorContext(error),
        );
        return false;
      } finally {
        this.manualActivationRetentionIndexPromise = null;
      }
    })();
    return this.manualActivationRetentionIndexPromise;
  }

  async ensureMintReservationRetentionIndex(): Promise<boolean> {
    if (this.reservationRetentionIndexPromise) {
      return this.reservationRetentionIndexPromise;
    }
    this.reservationRetentionIndexPromise = (async () => {
      try {
        const collection = this.mintReservationCollection();
        await collection.createIndex(
          { expires_at: 1 },
          {
            name: AFFILIATE_MINT_RESERVATION_TTL_INDEX,
            expireAfterSeconds: 0,
            partialFilterExpression: {
              status: {
                $in: [
                  'reserved',
                  'committed',
                  'pre_mint_failed',
                  'provider_rejected',
                ],
              },
            },
          },
        );
        // v1/v2 use the same key with narrower partial filters. Create and
        // confirm v3 first, then remove both predecessors; reversing the order
        // would open a retention gap if createIndex failed on a replica.
        for (const previousIndex of [
          AFFILIATE_MINT_RESERVATION_PREVIOUS_TTL_INDEX,
          AFFILIATE_MINT_RESERVATION_LEGACY_TTL_INDEX,
        ]) {
          await collection.dropIndex(previousIndex).catch((error: unknown) => {
            const codeName =
              typeof error === 'object' && error !== null && 'codeName' in error
                ? (error as { codeName?: unknown }).codeName
                : undefined;
            if (codeName !== 'IndexNotFound') {
              this.logger.warn(
                'Affiliate mint reservation legacy retention index could not be removed; v3 remains active.',
              );
            }
          });
        }
        return true;
      } catch {
        console.warn(
          'Affiliate mint reservation retention index is unavailable; records will be retained safely.',
        );
        return false;
      } finally {
        this.reservationRetentionIndexPromise = null;
      }
    })();
    return this.reservationRetentionIndexPromise;
  }

  /**
   * IMPORTANT 4 (final whole-branch review): `affiliate_mint_reservations`
   * retains 90 days of every mint and, before this, had only the TTL index
   * above. `StuckMintReservationAlertService.sweepAndAlert` runs
   * `{ status: 'provider_started', lease_expires_at: { $lte: cutoff },
   * ops_alerted_at: { $exists: false } }` every 10 minutes, and
   * `StuckReservationAdminService.listStuck` runs the same filter minus
   * `ops_alerted_at`; both COLLSCANned the whole collection without this.
   *
   * Field order is equality (`status`) → the field the sweep both ranges on
   * AND sorts by (`lease_expires_at`) → the existence check
   * (`ops_alerted_at`), so the same index also serves the admin list's
   * narrower two-field query. Same best-effort pattern and error handling as
   * `ensureMintReservationRetentionIndex` above: this schema has
   * `autoIndex: false`, so a schema-level `.index()` declaration alone is
   * inert and this must run explicitly.
   */
  async ensureStuckReservationSweepIndex(): Promise<boolean> {
    if (this.stuckReservationSweepIndexPromise) {
      return this.stuckReservationSweepIndexPromise;
    }
    this.stuckReservationSweepIndexPromise = (async () => {
      try {
        await this.mintReservationCollection().createIndex(
          { status: 1, lease_expires_at: 1, ops_alerted_at: 1 },
          { name: AFFILIATE_MINT_RESERVATION_STUCK_SWEEP_INDEX },
        );
        return true;
      } catch {
        console.warn(
          'Affiliate mint reservation stuck-sweep index is unavailable; the sweep and admin list will collection-scan.',
        );
        return false;
      } finally {
        this.stuckReservationSweepIndexPromise = null;
      }
    })();
    return this.stuckReservationSweepIndexPromise;
  }

  async ensureDestinationIdentityIndex(): Promise<boolean> {
    if (this.destinationIdentityIndexPromise) {
      return this.destinationIdentityIndexPromise;
    }

    // Readiness is a per-new-mint safety gate, not a boot-time assumption. An
    // operator can drop or replace an index while a replica remains alive.
    if (this.destinationIdentityIndexReady) {
      if (await this.hasDestinationIdentityIndex()) return true;
      this.destinationIdentityIndexReady = false;
    }

    this.destinationIdentityIndexPromise = (async () => {
      try {
        const duplicates = await this.deeplinkModel.aggregate([
          {
            $match: {
              destination_hash: mongoose.trusted({ $type: 'string' }),
              source: mongoose.trusted({ $type: 'string' }),
            },
          },
          {
            $group: {
              _id: {
                source: '$source',
                user_id: '$user_id',
                offer_id: '$offer_id',
                merchant_id: '$merchant_id',
                destination_hash: '$destination_hash',
              },
              count: mongoose.trusted({ $sum: 1 }),
            },
          },
          { $match: { count: mongoose.trusted({ $gt: 1 }) } },
          { $limit: 1 },
        ]);
        if (duplicates.length > 0) {
          console.warn(
            'Affiliate destination index preflight found duplicate hashed identities; exact-target minting remains disabled.',
          );
          return false;
        }

        await this.deeplinkModel.collection.createIndex(
          {
            source: 1,
            user_id: 1,
            offer_id: 1,
            merchant_id: 1,
            destination_hash: 1,
          },
          {
            name: DESTINATION_IDENTITY_INDEX,
            unique: true,
            partialFilterExpression: {
              destination_hash: { $type: 'string' },
              source: { $type: 'string' },
            },
          },
        );
        this.destinationIdentityIndexReady = true;
        return true;
      } catch {
        // Another replica can win the same createIndex race. Verify the exact
        // index by name/options before declaring it unavailable; never treat a
        // generic create error itself as proof of readiness.
        if (await this.waitForDestinationIdentityIndex()) {
          this.destinationIdentityIndexReady = true;
          return true;
        }
        console.warn(
          'Affiliate destination index is unavailable; exact-target minting remains disabled.',
        );
        return false;
      } finally {
        this.destinationIdentityIndexPromise = null;
      }
    })();

    return this.destinationIdentityIndexPromise;
  }

  private async waitForDestinationIdentityIndex(): Promise<boolean> {
    for (let attempt = 0; attempt < 20; attempt++) {
      if (await this.hasDestinationIdentityIndex()) return true;
      if (attempt < 19) {
        await new Promise((resolve) =>
          setTimeout(resolve, RESERVATION_POLL_MS),
        );
      }
    }
    return false;
  }

  private async hasDestinationIdentityIndex(): Promise<boolean> {
    try {
      const indexes = await this.deeplinkModel.collection.indexes();
      const index = indexes.find(
        (candidate) => candidate.name === DESTINATION_IDENTITY_INDEX,
      );
      const expectedKeyEntries = [
        ['source', 1],
        ['user_id', 1],
        ['offer_id', 1],
        ['merchant_id', 1],
        ['destination_hash', 1],
      ];
      const actualKeyEntries = Object.entries(index?.key ?? {});
      const exactKey =
        actualKeyEntries.length === expectedKeyEntries.length &&
        actualKeyEntries.every(
          ([field, direction], position) =>
            field === expectedKeyEntries[position][0] &&
            direction === expectedKeyEntries[position][1],
        );
      const partial = index?.partialFilterExpression;
      // No partial filter is stricter and therefore safe. If one exists, it
      // must be our exact source/hash string predicate; an extra predicate can
      // silently exclude a new cache row from uniqueness protection.
      const safePartial =
        partial === undefined ||
        (Object.keys(partial).length === 2 &&
          partial.source?.$type === 'string' &&
          partial.destination_hash?.$type === 'string');
      return Boolean(index?.unique === true && exactKey && safePartial);
    } catch {
      return false;
    }
  }
  async signIn() {
    let res: { data: { data: { token: string } } };
    try {
      res = await axios.post(
        `${this.endpoint}/authenticate`,
        {
          secret: process.env.INVOLVE_SECRET,
          key: 'general',
        },
        { timeout: PROVIDER_TIMEOUT_MS },
      );
    } catch (error) {
      // Staging incident 2026-07-10: a rejected INVOLVE_SECRET rethrew the raw
      // axios error (which embeds the request body — i.e. the secret) and Nest
      // rendered a bare 500 from /gototrack/activate. Map to a 502 with a
      // stable code, built as a FRESH object so the secret can never leak.
      const response = (
        error as {
          response?: { status?: number; data?: { status_code?: number } };
        }
      ).response;
      throw new HttpException(
        {
          message:
            "We couldn't complete your request right now. Please try again in a moment or contact support if it keeps happening.",
          code: GOGOSENSE_UPSTREAM_AUTH_FAILED,
          upstreamStatusCode: response?.data?.status_code ?? response?.status,
        },
        502,
      );
    }

    const token = res?.data?.data?.token;
    if (typeof token !== 'string' || token.trim().length === 0) {
      throw new HttpException(
        {
          message:
            "We couldn't complete your request right now. Please try again in a moment or contact support if it keeps happening.",
          code: GOGOSENSE_UPSTREAM_AUTH_FAILED,
        },
        502,
      );
    }

    await this.cacheManager.set(
      'access_token_involve',
      token,
      INVOLVE_TOKEN_CACHE_TTL_MS,
    );

    return res.data;
  }

  /**
   * #1331 — pre-warm the Involve token on boot so the first click after a
   * deploy/scale-out/restart reads a warm cache instead of paying the ~10s
   * /authenticate. Fire-and-forget and never throws: warming must not block or
   * fail app boot (cf. the #1491/#1492 boot-race fixes), and a failure simply
   * leaves the lazy `prepareInvolveAccessToken` path and the 401-refresh intact.
   *
   * Deliberately NOT behind the legacy-cron gate: the token cache is per-replica
   * in-memory, so EVERY stack must warm its own on boot (unlike the scheduled
   * refresh below, which only needs the CRON-owning stack).
   */
  onModuleInit(): void {
    void this.warmInvolveAccessToken();
  }

  /**
   * #1331 — refresh the cached token out-of-band, so a member's click never
   * triggers /authenticate on a warm instance. The @Interval schedule lives in
   * involve-token-prewarm.cron.ts (a dedicated file, so the legacy-cron-gate
   * sweep exemption covers exactly one scheduled site, not this whole
   * service); this method is the public seam it calls. Idempotent and
   * failure-swallowing; running on every service is safe.
   */
  async prewarmInvolveAccessToken(): Promise<void> {
    await this.warmInvolveAccessToken();
  }

  /**
   * Authenticate to refresh the cached token, guarded on configuration and
   * swallowing failures — shared by the boot warm and the scheduled refresh so
   * neither can surface an unhandled rejection or block app boot.
   */
  private async warmInvolveAccessToken(): Promise<void> {
    if (!process.env.INVOLVE_SECRET?.trim()) return;
    try {
      await this.signIn();
    } catch (error) {
      new Logger(InvolveService.name).warn(
        `Involve token pre-warm failed (non-fatal): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * Public accessor for the cached-or-fresh Involve Bearer token. Used by the
   * Commission Xtra sync (#586) so it shares this service's token cache
   * (REQ-CFG-1) instead of re-authenticating on its own store.
   */
  async getAccessToken(): Promise<string> {
    return this.prepareInvolveAccessToken();
  }

  private async prepareInvolveAccessToken(): Promise<string> {
    const cached = await this.cacheManager.get('access_token_involve');
    if (typeof cached === 'string' && cached.trim().length > 0) {
      return cached;
    }
    const authenticated = await this.signIn();
    const token = authenticated?.data?.token;
    if (typeof token !== 'string' || token.trim().length === 0) {
      // signIn validates this too; retain a fail-closed boundary if its return
      // contract is changed independently in the future.
      throw new HttpException(
        {
          message:
            "We couldn't complete your request right now. Please try again in a moment or contact support if it keeps happening.",
          code: GOGOSENSE_UPSTREAM_AUTH_FAILED,
        },
        502,
      );
    }
    return token;
  }

  createDeeplinkMongo(
    createInvolveDto: CreateAffiliateDto & {
      user_id: string;
      destination_url?: string;
    },
  ) {
    if (!isValidObjectId(createInvolveDto.user_id)) {
      throw new BadRequestException(
        'Invalid user_id: expected a 24-character hexadecimal ObjectId',
      );
    }
    const trackedDeeplink = trustedInvolveTrackingDestination(
      createInvolveDto.deeplink,
    );
    const destinationUrl = canonicalRequestedDestination(
      createInvolveDto.destination_url ?? '',
    );
    const createLink = this.deeplinkModel.create({
      offer_id: Number(createInvolveDto.offer_id),
      merchant_id: Number(createInvolveDto.merchant_id),
      user_id: new Types.ObjectId(createInvolveDto.user_id),
      deeplink: trackedDeeplink,
      source: AFFILIATE_SOURCE,
      destination_url: destinationUrl,
      destination_hash: destinationIdentityHash(destinationUrl),
      click_date: [new Date()],
    });
    return createLink;
  }

  async createAffiliate(
    createInvolveDto: CreateAffiliateDto,
    id: string,
    options?: InvolveMintOptions,
  ) {
    if (!isValidObjectId(id)) {
      throw new BadRequestException(
        'Invalid user_id: expected a 24-character hexadecimal ObjectId',
      );
    }
    const user = await this.userModel.findOne({ _id: new Types.ObjectId(id) });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return this.createAffiliateForUser(
      createInvolveDto,
      user._id.toString(),
      options,
    );
  }

  /**
   * #2835: POST /involve/create-affiliate only. The checks the member mint
   * makes before this route mints (see assertLegacyMintDestination). Not used
   * by the member mint, which checks in resolveMintTarget, or by GoGoTrack.
   */
  checkLegacyMintDestination(dto: CreateAffiliateDto): Promise<void> {
    return assertLegacyMintDestination(this.offerModel, dto);
  }

  /**
   * #1331 — cache-ONLY read of an already-minted link, for the non-blocking
   * mint poll. Returns the durable destination row if this member's mint has
   * completed, else null ("still pending / never minted").
   *
   * Deliberately NOT `createAffiliateForUser`'s cache branch: that one also
   * calls `touchExactDestination` (`$push click_date` — one spurious click per
   * poll) and `reconcileProviderSucceededReservationFromCache`. A poll fires
   * many times per click-out, so it must OBSERVE and never mutate: no provider
   * call, no reservation transition, no click record.
   *
   * Ownership is not a caller concern to get right: `destinationIdentity` keys
   * on the server-derived `user_id` (from the verified bearer token), which is
   * part of the unique destination index, so this can only ever surface the
   * caller's own link. `findExactDestination` additionally fails closed on a
   * source/destination mismatch and re-asserts the stored link is a trusted
   * Involve destination.
   */
  async readCachedAffiliateForUser(
    createInvolveDto: CreateAffiliateDto,
    userId: string,
  ): Promise<DeeplinkCacheRow | null> {
    if (!isValidObjectId(userId)) {
      throw new BadRequestException(
        'Invalid user_id: expected a 24-character hexadecimal ObjectId',
      );
    }
    // #3118: the poll hands back a cached link, so it refuses a programme the
    // partner forbids cashback on, as a new mint does, including the programme
    // a relinked card wraps. It only reads.
    await assertInvolveCardAllowsCashback(
      this.offerModel,
      Number(createInvolveDto.offer_id),
    );
    return this.findExactDestination(
      this.destinationIdentity(createInvolveDto, userId),
    );
  }

  /**
   * #3054 (R2-M1): the observe-only read the Shop now page fallback uses. It mirrors
   * createAffiliateForUser's cache branch and writes nothing: the #3118 check, the
   * exact row, then (general identity only) the legacy general row, which the mint
   * reuses too. No reservation, quota check or partner call. The tap time is recorded
   * only by the returned recordTap, which the mint-path fallback calls (R2-L3).
   */
  async readCachedDestinationForUser(
    createInvolveDto: CreateAffiliateDto,
    userId: string,
  ): Promise<{ deeplink: string; recordTap: () => void } | null> {
    if (!isValidObjectId(userId)) {
      throw new BadRequestException(
        'Invalid user_id: expected a 24-character hexadecimal ObjectId',
      );
    }
    const identity = this.destinationIdentity(createInvolveDto, userId);
    await assertInvolveCardAllowsCashback(this.offerModel, identity.offer_id);
    const exact = await this.findExactDestination(identity);
    if (exact) {
      return {
        deeplink: exact.deeplink,
        recordTap: () => {
          void this.recordExactTap(identity);
        },
      };
    }
    if (!identity.destination_url) {
      const legacy = await this.findLegacyGeneralDestination(identity);
      if (legacy) {
        return {
          deeplink: legacy.deeplink,
          recordTap: () => {
            void this.recordLegacyTap(legacy);
          },
        };
      }
    }
    return null;
  }

  /**
   * Record that we sent this user out to an Involve Xtra shop.
   *
   * WHY THIS EXISTS. Xtra "Shop Now" reuses a shared pre-minted tracking link
   * and receives a server-decorated `aff_sub` link, deliberately never calling
   * `/deeplink/generate` (#711 REQ-ATTR-1 — the 1,000-unique/30-day cap). So
   * unlike every other click-out there is no mint, and
   * `ConversionIngestService.hasIssuedMint` reads a missing mint as an
   * unattributable claim — which quarantined legitimate Xtra purchases as
   * forgeries. This writes the missing evidence directly: a click record, not a
   * mint. It is the only reason those conversions can pay out.
   *
   * DOES NOT CONTACT INVOLVE, and must never start doing so — a provider call
   * here would reintroduce exactly the cap pressure the Xtra flow exists to
   * avoid.
   *
   * `userId` comes from the verified Firebase token at the controller, never
   * from the request body. A caller who could name the user would be able to
   * pre-authorise attribution for someone else, turning the endpoint into the
   * forgery lever the quarantine was added to close.
   *
   * The offer must already exist in our catalogue, and the stored `deeplink` is
   * the offer's OWN `tracking_link` — the caller supplies no URL, so this can
   * never persist an attacker-chosen destination into the affiliate cache.
   */
  async registerXtraClick(
    userId: string,
    offerId: number,
    shopId: number,
  ): Promise<{
    deeplink: string;
    merchantId: number;
    brandName?: string;
    shopName?: string;
  }> {
    const userObjectId = requireObjectId(userId, 'user id');
    if (!Number.isSafeInteger(offerId) || offerId <= 0) {
      throw new BadRequestException('offer_id must be a positive safe integer');
    }
    if (!Number.isSafeInteger(shopId) || shopId <= 0) {
      throw new BadRequestException('shop_id must be a positive safe integer');
    }
    // `source` is REQUIRED here, for three separate reasons — do not drop it to
    // "widen" the lookup:
    //   1. `offer_id` is not unique on its own. offer.schema.ts dropped the
    //      single-field unique index because Optimise campaigns reuse numeric
    //      ids ("Unique per (source, offer_id)"). Without `source` a foreign
    //      network's row can match, and its `tracking_link` would be stored on
    //      this user's Involve click row — the cross-merchant contamination
    //      involve-partner-row-contamination-audit.cjs exists to measure.
    //   2. The only usable index is `{ source: 1, offer_id: 1 }`. `offer_id` is
    //      not its prefix, so an unscoped query cannot use it and would
    //      collection-scan `offers` on every click (XTRA_CLICK_RATE_LIMIT
    //      permits 60/min per edge IP).
    //   3. It is the bound on what a caller may register. This row is the
    //      evidence `hasIssuedMint` trusts, so "any offer_id in the catalogue"
    //      would let a member pre-authorise attribution against another
    //      network's inventory. Narrower still would be "must be a linked Xtra
    //      shop", but that depends on the Xtra sync having run and would deny
    //      cashback on a legitimate click whenever it lags — the failure this
    //      route exists to prevent.
    const offer = await this.offerModel
      .findOne(
        {
          offer_id: offerId,
          source: AFFILIATE_SOURCE,
          disabled: mongoose.trusted({ $ne: true }),
          status: mongoose.trusted({ $nin: ['pending_review', 'rejected'] }),
          partner_availability: mongoose.trusted({ $ne: 'unavailable' }),
          // #2874: never register a cashback click the partner forbids.
          ...CASHBACK_ALLOWED_CLAUSE,
        },
        '_id offer_id merchant_id offer_name offer_name_display',
      )
      .lean<{
        _id?: Types.ObjectId;
        merchant_id?: number;
        offer_name?: string;
        offer_name_display?: string;
      } | null>();
    if (!offer) {
      throw new NotFoundException('Offer not found');
    }
    if (
      !offer._id ||
      !Number.isSafeInteger(offer.merchant_id) ||
      Number(offer.merchant_id) <= 0
    ) {
      throw new ServiceUnavailableException(
        'Affiliate merchant identity is unavailable',
      );
    }
    // The parent Offer owns attribution identity, but each Xtra shop owns a
    // distinct pre-minted destination. Resolve the exact active shop row by its
    // server-side relationship to the parent; accepting a client URL would let
    // an authenticated caller turn this endpoint into an open redirect.
    const now = new Date();
    const shop = await this.involveShopModel
      .findOne(
        {
          source: INVOLVE_SHOP_SOURCE,
          shopId,
          offerId: offer._id,
          active: true,
          $or: [
            { periodEnd: null },
            { periodEnd: mongoose.trusted({ $exists: false }) },
            { periodEnd: mongoose.trusted({ $gte: now }) },
          ],
        },
        'trackingLink shopName',
      )
      .lean<{ trackingLink?: string; shopName?: string } | null>();
    if (!shop) {
      throw new NotFoundException('Xtra shop not found');
    }
    const trackedDestination = trustedInvolveTrackingDestination(
      shop.trackingLink,
    );
    const tracked = new URL(trackedDestination);
    tracked.searchParams.set(
      'aff_sub',
      `user_id:${userObjectId.toHexString()}`,
    );
    const deeplink = trustedInvolveTrackingDestination(tracked.toString());

    // Upsert on the (source, user, offer, merchant) identity so repeat browsing appends to
    // one row instead of adding a row per click — `hasIssuedMint` only asks
    // whether one exists, and per-click rows would bloat the collection it
    // already scans (see the comment on that method; every row added here makes
    // that scan marginally more expensive). `click_date` still grows, so click
    // history stays available for attribution debugging.
    //
    // NOT guaranteed to be exactly one row: nothing enforces uniqueness on this
    // identity. The schema's only index,
    // `affiliate_destination_identity_unique_v1`, is partial on
    // `destination_hash`, and these rows deliberately have none (below), so they
    // fall outside it — two concurrent first clicks can both insert. That is
    // harmless and does NOT justify an index migration: every consumer asks only
    // whether a row exists, never how many.
    //
    // destination_url / destination_hash are deliberately left unset: this is
    // not an exact-destination mint, and the hashless shape is also what keeps
    // these rows out of that unique index.
    await this.deeplinkModel.updateOne(
      {
        source: XTRA_CLICK_SOURCE,
        user_id: userObjectId,
        offer_id: offerId,
        merchant_id: offer.merchant_id,
      },
      {
        $setOnInsert: {
          source: XTRA_CLICK_SOURCE,
          user_id: userObjectId,
          offer_id: offerId,
          merchant_id: offer.merchant_id,
          deeplink: trackedDestination,
        },
        $push: { click_date: new Date() },
      },
      { upsert: true },
    );
    const brandName =
      offer.offer_name_display?.trim() || offer.offer_name?.trim();
    const shopName = shop.shopName?.trim();
    const merchantId = Number(offer.merchant_id);
    return {
      deeplink,
      merchantId,
      ...(brandName ? { brandName } : {}),
      ...(shopName ? { shopName } : {}),
    };
  }

  /**
   * Activate an admin-curated offer whose stored tracking link is already
   * publisher-attributed.
   *
   * Manual offer ids are stable catalogue identities, not Involve
   * offer/merchant ids. Sending them to `/deeplink/generate` deterministically
   * returns 422 and used to strand the distributed mint reservation. This path
   * never contacts the provider: it decorates the offer's server-trusted link
   * with the authenticated member id and a per-click durable receipt.
   */
  async activateManualOffer(
    userId: string,
    offerId: number,
  ): Promise<{ activationEventId: string; deeplink: string }> {
    const userObjectId = requireObjectId(userId, 'user id');
    if (!Number.isSafeInteger(offerId) || offerId <= 0) {
      throw new BadRequestException('offer_id must be a positive safe integer');
    }
    const [retentionReady, providerIdentityReady] = await Promise.all([
      this.ensureManualActivationRetentionIndex(),
      this.ensureManualProviderIdentityIndex(),
    ]);
    if (!retentionReady || !providerIdentityReady) {
      throw new ServiceUnavailableException(
        'Manual offer activation safety controls are temporarily unavailable',
      );
    }

    const offer = await this.offerModel
      .findOne(
        {
          offer_id: offerId,
          source: 'manual',
          status: 'approved',
          disabled: mongoose.trusted({ $ne: true }),
          // #2874: a manual link flagged as not allowed for cashback.
          ...CASHBACK_ALLOWED_CLAUSE,
        },
        'offer_id merchant_id tracking_link provider_offer_id provider_merchant_id tracking_period_mode tracking_days confirm_days validation_terms flow_type max_cap currency updatedAt',
      )
      .lean<
        | (TrackingPeriodFields & {
            merchant_id?: number;
            tracking_link?: string;
            provider_offer_id?: number;
            provider_merchant_id?: number;
            max_cap?: number;
            currency?: string;
            updatedAt?: Date;
          })
        | null
      >();
    if (!offer) {
      throw new NotFoundException('Manual offer not found');
    }
    if (
      !Number.isInteger(offer.provider_offer_id) ||
      Number(offer.provider_offer_id) <= 0 ||
      !Number.isInteger(offer.provider_merchant_id) ||
      Number(offer.provider_merchant_id) <= 0
    ) {
      throw new ServiceUnavailableException(
        'Manual offer provider attribution is not configured',
      );
    }
    // #3808: an AccessTrade link ignores the member tag, so an order through it
    // could never be credited. Refused before any write.
    if (isAccesstradeTrackingLink(offer.tracking_link)) {
      throw memberTagUnavailable();
    }

    // #3118: the manual link earns on the Involve programme it wraps, so that
    // programme's answer applies too, whether the Involve row keeps the
    // programme's id as offer_id or stores it in provider_offer_id after a
    // relink.
    await assertInvolveWrappedProgrammeAllowsCashback(
      this.offerModel,
      Number(offer.provider_offer_id),
    );

    const activationId = new Types.ObjectId();
    const tracked = new URL(canonicalTrackedDestination(offer.tracking_link));
    tracked.searchParams.set(
      'aff_sub',
      `user_id:${userObjectId.toHexString()}`,
    );
    tracked.searchParams.set('aff_sub2', activationId.toHexString());
    const deeplink = canonicalTrackedDestination(tracked.toString());
    const storedDestination = canonicalTrackedDestination(offer.tracking_link);
    const now = new Date();
    const trackingPeriod = resolveTrackingPeriod(offer);
    const retentionMs = resolveManualActivationRetentionMs(offer);
    const retentionDays = retentionMs / (24 * 60 * 60 * 1000);
    const fee = await this.feeRateModel
      .findOne({}, 'max_cap')
      .lean<{ max_cap?: number } | null>();
    const catalogMaxCap =
      typeof offer.max_cap === 'number' && Number.isFinite(offer.max_cap)
        ? offer.max_cap
        : fee?.max_cap;
    const catalogPolicyVersion = offer.updatedAt?.getTime();
    const catalogCurrency = String(offer.currency ?? '')
      .trim()
      .toUpperCase();
    if (
      typeof catalogMaxCap !== 'number' ||
      !Number.isFinite(catalogMaxCap) ||
      catalogMaxCap < 0 ||
      !/^[A-Z]{3,8}$/.test(catalogCurrency) ||
      !Number.isSafeInteger(catalogPolicyVersion) ||
      Number(catalogPolicyVersion) <= 0
    ) {
      throw new ServiceUnavailableException(
        'Manual offer financial policy is incomplete',
      );
    }

    try {
      await this.deeplinkModel.db
        .collection<GototrackActivationEvent>(
          GOTOTRACK_ACTIVATION_EVENT_COLLECTION,
        )
        .insertOne({
          _id: activationId,
          user_id: userObjectId.toHexString(),
          merchant_id: String(offerId),
          offer_id: offerId,
          network_merchant_id: Number(offer.merchant_id ?? offerId),
          provider_offer_id: Number(offer.provider_offer_id),
          provider_merchant_id: Number(offer.provider_merchant_id),
          catalog_offer_id: offerId,
          catalog_offer_source: 'manual',
          catalog_max_cap: catalogMaxCap,
          catalog_currency: catalogCurrency,
          catalog_policy_version: Number(catalogPolicyVersion),
          tracking_days: trackingPeriod.tracking_days,
          confirm_days: trackingPeriod.confirm_days,
          retention_days: retentionDays,
          source: MANUAL_OFFER_ACTIVATION_SOURCE,
          deeplink: storedDestination,
          expires_at: new Date(now.getTime() + retentionMs),
          createdAt: now,
          updatedAt: now,
        } as GototrackActivationEvent & {
          _id: Types.ObjectId;
          createdAt: Date;
          updatedAt: Date;
        });
    } catch {
      throw new ServiceUnavailableException(
        'Manual offer activation is temporarily unavailable',
      );
    }

    return {
      activationEventId: activationId.toHexString(),
      deeplink,
    };
  }

  async createAffiliateAi(
    createInvolveDto: CreateAffiliateAiDto,
    email: string,
  ) {
    const user = await this.userModel.findOne({ email: email });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return this.createAffiliateForUser(
      {
        offer_id: createInvolveDto.offer_id,
        merchant_id: createInvolveDto.merchant_id,
        deeplink: '',
      },
      user._id.toString(),
    );
  }

  private destinationIdentity(
    createInvolveDto: CreateAffiliateDto,
    userId: string,
  ): DestinationIdentity {
    const destinationUrl = canonicalRequestedDestination(
      createInvolveDto.deeplink,
    );
    return {
      source: AFFILIATE_SOURCE,
      user_id: new Types.ObjectId(userId),
      offer_id: Number(createInvolveDto.offer_id),
      merchant_id: Number(createInvolveDto.merchant_id),
      destination_hash: destinationIdentityHash(destinationUrl),
      destination_url: destinationUrl,
    };
  }

  private destinationHashFilter(identity: DestinationIdentity) {
    return {
      source: identity.source,
      user_id: identity.user_id,
      offer_id: identity.offer_id,
      merchant_id: identity.merchant_id,
      destination_hash: identity.destination_hash,
    };
  }

  /**
   * Throwing here is SAFE, unlike the same check in `findLegacyGeneralDestination`.
   * The asymmetry is deliberate — #1556 traced it rather than assuming.
   *
   * This validates a cached row the same way, so it looks like the same hazard: a
   * 502 that could leave a reservation fenced in `provider_started`. It cannot,
   * because no path that reaches it holds such a reservation:
   *
   *   findExactDestination @ createAffiliateForUser  — runs before any reservation
   *                                                    exists for this attempt
   *   find/touch @ finalizePersistedProviderResult   — guarded on status already
   *                                                    being provider_succeeded or
   *                                                    committed, so the reservation
   *                                                    has left provider_started
   *   find/touch @ in-flight dedup                   — the reservation belongs to the
   *                                                    winning mint, not this caller
   *
   * If a future caller reaches this while holding a `provider_started` reservation,
   * that reasoning breaks and this should become a return-null like the legacy path.
   * Check the call graph before adding one.
   */
  private assertCachedDestinationMatches(
    cached: DeeplinkCacheRow,
    identity: DestinationIdentity,
  ): void {
    if (
      cached.source !== identity.source ||
      cached.destination_url !== identity.destination_url
    ) {
      throw new ServiceUnavailableException(
        'Affiliate destination cache identity collision',
      );
    }
    trustedInvolveTrackingDestination(cached.deeplink);
  }

  private async findExactDestination(
    identity: DestinationIdentity,
  ): Promise<DeeplinkCacheRow | null> {
    const cached = (await this.deeplinkModel.findOne(
      this.destinationHashFilter(identity),
    )) as unknown as DeeplinkCacheRow | null;
    if (!cached) return null;
    this.assertCachedDestinationMatches(cached, identity);
    return cached;
  }

  private async touchExactDestination(
    identity: DestinationIdentity,
    cached: DeeplinkCacheRow,
    set?: Record<string, unknown>,
  ): Promise<DeeplinkCacheRow> {
    const update = mongoose.trusted({
      ...(set ? { $set: set } : {}),
      $push: { click_date: new Date() },
    });
    const updated = (await this.deeplinkModel.findOneAndUpdate(
      this.destinationHashFilter(identity),
      update,
      { returnDocument: 'after' },
    )) as unknown as DeeplinkCacheRow | null;
    const result = updated ?? cached;
    this.assertCachedDestinationMatches(result, identity);
    return result;
  }

  /**
   * Appends the tap time to a reused legacy row. Only `click_date` changes, so
   * the row keeps its legacy identity. Best effort: the customer's tap must
   * never fail because its time could not be saved.
   */
  private async recordLegacyTap(legacy: DeeplinkCacheRow): Promise<void> {
    try {
      await this.deeplinkModel.updateOne(
        {
          _id: legacy._id,
          destination_hash: mongoose.trusted({ $exists: false }),
        },
        { $push: { click_date: new Date() } },
      );
    } catch (error) {
      this.logger.warn(
        `Legacy tracking link ${String(legacy._id)}: tap time not recorded (${
          error instanceof Error ? error.message : 'unknown error'
        })`,
      );
    }
  }

  /**
   * Best effort, as the reuse paths are: the tap time is appended to the served exact
   * row. The member's tap must never fail because its time could not be saved.
   */
  private async recordExactTap(identity: DestinationIdentity): Promise<void> {
    try {
      await this.deeplinkModel.updateOne(this.destinationHashFilter(identity), {
        $push: { click_date: new Date() },
      });
    } catch (error) {
      this.logger.warn(
        `Tracking link tap time not recorded (${
          error instanceof Error ? error.message : 'unknown error'
        })`,
      );
    }
  }

  private async findLegacyGeneralDestination(
    identity: DestinationIdentity,
  ): Promise<DeeplinkCacheRow | null> {
    const legacy = (await this.deeplinkModel.findOne({
      user_id: identity.user_id,
      offer_id: identity.offer_id,
      merchant_id: identity.merchant_id,
      destination_hash: mongoose.trusted({ $exists: false }),
      $and: [
        {
          $or: [
            { source: AFFILIATE_SOURCE },
            { source: mongoose.trusted({ $exists: false }) },
          ],
        },
        {
          $or: [
            { destination_url: '' },
            { destination_url: mongoose.trusted({ $exists: false }) },
          ],
        },
      ],
    })) as unknown as DeeplinkCacheRow | null;
    if (!legacy) return null;

    /**
     * An untrusted CACHED row is not a provider failure — treat it as absent.
     *
     * This used to call `trustedInvolveTrackingDestination(legacy.deeplink)`, which
     * throws BadGatewayException (502) with the message "Affiliate provider returned
     * an untrusted tracking URL". The provider is not involved on this path at all:
     * this is a findOne against our own deeplinks collection, so nothing "returned"
     * anything. The row was already sitting here and the 502 blamed Involve for our
     * data, while handing the member a hard failure on a click-out we could have
     * served by minting fresh.
     *
     * CORRECTION to the original #1555 rationale, which claimed this 502 fenced the
     * reservation and produced the 503 "Cashback tracking could not be activated"
     * wall reported on 2026-08-06. It does not, and cannot: this call sits at the
     * top of `createAffiliateForUser`, roughly thirty lines BEFORE
     * `mintWithDistributedReservation` — no reservation exists yet, so there is
     * nothing to fence. The stuck reservations behind that 503 have a different,
     * still-unidentified cause. Two real faults were welded into one story from a
     * stack trace without checking the ordering; the fix below is still correct, but
     * for the simpler reason above.
     *
     * Logged rather than swallowed — a row failing this check means either data
     * corruption or a change to the trusted-host list, and both deserve to be
     * visible rather than silently costing one deeplink per click-out.
     */
    if (
      !isTrustedInvolveTrackingLink(
        canonicalTrackedDestination(legacy.deeplink),
      )
    ) {
      this.logger.warn(
        `Ignoring untrusted cached deeplink for offer ${identity.offer_id} merchant ${identity.merchant_id}; minting fresh instead of failing the click-out.`,
      );
      return null;
    }

    return legacy;
  }

  private mintReservationCollection(): Collection<AffiliateMintReservation> {
    return this.deeplinkModel.db.collection<AffiliateMintReservation>(
      AFFILIATE_MINT_RESERVATION_COLLECTION,
    );
  }

  private logAffiliateMintReservationDiagnostic(input: {
    level: 'warn' | 'error';
    identity: DestinationIdentity;
    stage: AffiliateMintDiagnosticStage;
    status: unknown;
    errorClass: AffiliateMintDiagnosticErrorClass;
    statusCode?: number | null;
  }): void {
    const fields = [
      'affiliate_mint_reservation_diagnostic',
      `reservation_id=${reservationId(input.identity)}`,
      `stage=${input.stage}`,
      `status=${affiliateMintDiagnosticStatus(input.status)}`,
      `error_class=${input.errorClass}`,
    ];
    if (
      Number.isInteger(input.statusCode) &&
      Number(input.statusCode) >= 100 &&
      Number(input.statusCode) <= 599
    ) {
      fields.push(`status_code=${input.statusCode}`);
    }
    const message = fields.join(' ');
    if (input.level === 'warn') {
      this.logger.warn(message);
      return;
    }
    this.logger.error(message);
  }

  private logAffiliateProviderCall(input: {
    startedAtMs: number;
    outcome: AffiliateProviderCallOutcome;
    statusCode?: number | null;
  }): void {
    const durationMs = Math.max(0, Math.round(Date.now() - input.startedAtMs));
    const fields = [
      'affiliate_deeplink_provider_call',
      `outcome=${input.outcome}`,
      `duration_ms=${durationMs}`,
    ];
    if (
      Number.isInteger(input.statusCode) &&
      Number(input.statusCode) >= 100 &&
      Number(input.statusCode) <= 599
    ) {
      fields.push(`status_code=${input.statusCode}`);
    }
    this.logger.log(fields.join(' '));
  }

  private assertReservationMatches(
    reservation: AffiliateMintReservation,
    identity: DestinationIdentity,
  ): void {
    if (
      reservation.source !== identity.source ||
      !reservation.user_id.equals(identity.user_id) ||
      reservation.offer_id !== identity.offer_id ||
      reservation.merchant_id !== identity.merchant_id ||
      reservation.destination_hash !== identity.destination_hash ||
      reservation.destination_url !== identity.destination_url
    ) {
      throw new ServiceUnavailableException(
        'Affiliate mint reservation identity collision',
      );
    }
  }

  private newReservation(
    identity: DestinationIdentity,
    ownerToken: string,
    attemptToken: string,
    now = new Date(),
  ): AffiliateMintReservation {
    return {
      _id: reservationId(identity),
      source: identity.source,
      user_id: identity.user_id,
      offer_id: identity.offer_id,
      merchant_id: identity.merchant_id,
      destination_hash: identity.destination_hash,
      destination_url: identity.destination_url,
      status: 'reserved',
      owner_token: ownerToken,
      attempt_token: attemptToken,
      lease_expires_at: new Date(now.getTime() + MINT_LEASE_MS),
      expires_at: new Date(
        now.getTime() + AFFILIATE_MINT_RESERVATION_RETENTION_MS,
      ),
      created_at: now,
      updated_at: now,
    };
  }

  private async acquireMintReservation(
    identity: DestinationIdentity,
    ownerToken: string,
    attemptToken: string,
  ): Promise<AffiliateMintReservation> {
    const collection = this.mintReservationCollection();
    const candidate = this.newReservation(identity, ownerToken, attemptToken);
    try {
      await collection.insertOne(candidate);
      return candidate;
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw new ServiceUnavailableException(
          'Affiliate mint reservation is temporarily unavailable',
        );
      }
      const existing = await collection.findOne({ _id: candidate._id });
      if (!existing) {
        throw new ServiceUnavailableException(
          'Affiliate mint reservation conflict',
        );
      }
      this.assertReservationMatches(existing, identity);
      return existing;
    }
  }

  private async reclaimExpiredUnstartedReservation(
    identity: DestinationIdentity,
    ownerToken: string,
    attemptToken: string,
  ): Promise<AffiliateMintReservation | null> {
    const now = new Date();
    const reclaimed = await this.mintReservationCollection().findOneAndUpdate(
      {
        _id: reservationId(identity),
        status: 'reserved',
        lease_expires_at: mongoose.trusted({ $lte: now }),
        provider_started_at: mongoose.trusted({ $exists: false }),
      },
      {
        $set: {
          owner_token: ownerToken,
          attempt_token: attemptToken,
          lease_expires_at: new Date(now.getTime() + MINT_LEASE_MS),
          expires_at: new Date(
            now.getTime() + AFFILIATE_MINT_RESERVATION_RETENTION_MS,
          ),
          updated_at: now,
        },
      },
      { returnDocument: 'after' },
    );
    if (reclaimed) this.assertReservationMatches(reclaimed, identity);
    return reclaimed;
  }

  private async reclaimPreMintFailedReservation(
    identity: DestinationIdentity,
    ownerToken: string,
    attemptToken: string,
  ): Promise<AffiliateMintReservation | null> {
    const now = new Date();
    const reclaimed = await this.mintReservationCollection().findOneAndUpdate(
      {
        _id: reservationId(identity),
        status: 'pre_mint_failed',
        provider_started_at: mongoose.trusted({ $exists: false }),
      },
      {
        $set: {
          status: 'reserved',
          owner_token: ownerToken,
          attempt_token: attemptToken,
          lease_expires_at: new Date(now.getTime() + MINT_LEASE_MS),
          expires_at: new Date(
            now.getTime() + AFFILIATE_MINT_RESERVATION_RETENTION_MS,
          ),
          updated_at: now,
        },
        $unset: {
          pre_mint_failed_at: '',
          failure_code: '',
        },
      },
      { returnDocument: 'after' },
    );
    if (reclaimed) this.assertReservationMatches(reclaimed, identity);
    return reclaimed;
  }

  private async markPreMintFailed(
    identity: DestinationIdentity,
    ownerToken: string,
    attemptToken: string,
  ): Promise<boolean> {
    const now = new Date();
    const result = await this.mintReservationCollection().updateOne(
      {
        _id: reservationId(identity),
        status: 'reserved',
        owner_token: ownerToken,
        attempt_token: attemptToken,
        provider_started_at: mongoose.trusted({ $exists: false }),
      },
      {
        $set: {
          status: 'pre_mint_failed',
          pre_mint_failed_at: now,
          failure_code: 'upstream_auth_failed',
          expires_at: new Date(
            now.getTime() + AFFILIATE_MINT_RESERVATION_RETENTION_MS,
          ),
          updated_at: now,
        },
      },
    );
    return result.matchedCount === 1;
  }

  private async markProviderStarted(
    identity: DestinationIdentity,
    ownerToken: string,
    attemptToken: string,
  ): Promise<boolean> {
    const now = new Date();
    const result = await this.mintReservationCollection().updateOne(
      {
        _id: reservationId(identity),
        status: 'reserved',
        owner_token: ownerToken,
        attempt_token: attemptToken,
        lease_expires_at: mongoose.trusted({ $gt: now }),
        provider_started_at: mongoose.trusted({ $exists: false }),
      },
      {
        $set: {
          status: 'provider_started',
          provider_started_at: now,
          lease_expires_at: new Date(now.getTime() + MINT_LEASE_MS),
          updated_at: now,
        },
        $unset: { expires_at: '' },
      },
    );
    return result.matchedCount === 1;
  }

  /**
   * Durably move a `provider_started` reservation onto the cooldown-reclaimable
   * rejection path, or fail closed.
   *
   * Extracted from the definitive-4xx branch so #2153's untrusted-host branch
   * reuses the SAME fail-closed guarantees rather than a second, weaker copy: a
   * rejection that is not durably fenced must never surface as a plain error,
   * because the reservation would then be left `provider_started` — the exact
   * permanent-lockout state this change exists to stop creating.
   */
  private async fenceProviderRejection(
    identity: DestinationIdentity,
    ownerToken: string,
    attemptToken: string,
    statusCode: number,
    failureCode?: AffiliateMintReservationFailureCode,
  ): Promise<void> {
    let fenced: boolean;
    try {
      fenced = await this.markProviderRejected(
        identity,
        ownerToken,
        attemptToken,
        statusCode,
        failureCode,
      );
    } catch {
      this.logAffiliateMintReservationDiagnostic({
        level: 'error',
        identity,
        stage: 'provider_rejection_persist',
        status: 'provider_started',
        errorClass: 'reservation_write_error',
        statusCode,
      });
      throw new ServiceUnavailableException(
        'Affiliate provider rejection could not be durably fenced',
      );
    }
    if (!fenced) {
      this.logAffiliateMintReservationDiagnostic({
        level: 'error',
        identity,
        stage: 'provider_rejection_persist',
        status: 'provider_started',
        errorClass: 'reservation_cas_miss',
        statusCode,
      });
      throw new ServiceUnavailableException(
        'Affiliate provider rejection could not be durably fenced',
      );
    }
  }

  private async markProviderRejected(
    identity: DestinationIdentity,
    ownerToken: string,
    attemptToken: string,
    statusCode: number,
    /**
     * #2153 — override for a rejection whose failure code cannot be derived
     * from an upstream status. Defaults to the status-derived code, so every
     * existing caller is unchanged.
     */
    failureCode: AffiliateMintReservationFailureCode = providerRejectionFailureCode(
      statusCode,
    ),
  ): Promise<boolean> {
    const now = new Date();
    const result = await this.mintReservationCollection().updateOne(
      {
        _id: reservationId(identity),
        status: 'provider_started',
        owner_token: ownerToken,
        attempt_token: attemptToken,
      },
      {
        $set: {
          status: 'provider_rejected',
          provider_rejected_at: now,
          provider_status_code: statusCode,
          failure_code: failureCode,
          lease_expires_at: new Date(
            now.getTime() + PROVIDER_REJECTION_RETRY_COOLDOWN_MS,
          ),
          expires_at: new Date(
            now.getTime() + AFFILIATE_MINT_RESERVATION_RETENTION_MS,
          ),
          updated_at: now,
        },
      },
    );
    return result.matchedCount === 1;
  }

  private async reclaimProviderRejectedReservation(
    identity: DestinationIdentity,
    ownerToken: string,
    attemptToken: string,
  ): Promise<AffiliateMintReservation | null> {
    const now = new Date();
    const reclaimed = await this.mintReservationCollection().findOneAndUpdate(
      {
        _id: reservationId(identity),
        status: 'provider_rejected',
        lease_expires_at: mongoose.trusted({ $lte: now }),
      },
      {
        $set: {
          status: 'reserved',
          owner_token: ownerToken,
          attempt_token: attemptToken,
          lease_expires_at: new Date(now.getTime() + MINT_LEASE_MS),
          expires_at: new Date(
            now.getTime() + AFFILIATE_MINT_RESERVATION_RETENTION_MS,
          ),
          updated_at: now,
        },
        $unset: {
          provider_started_at: '',
          provider_rejected_at: '',
          provider_status_code: '',
          failure_code: '',
        },
      },
      { returnDocument: 'after' },
    );
    if (reclaimed) this.assertReservationMatches(reclaimed, identity);
    return reclaimed;
  }

  /**
   * #2161 — thaw a timeout/5xx fence only after the stuck-reservation grace
   * and only when the unique destination cache proves we never stored a link.
   * Ambiguous or present cache evidence keeps the fence (remint would be a
   * second `/deeplink/generate` for the same member × offer × destination).
   */
  private async reclaimExpiredUncertainProviderStartedReservation(
    identity: DestinationIdentity,
    ownerToken: string,
    attemptToken: string,
  ): Promise<AffiliateMintReservation | null> {
    if (!(await this.hasDestinationIdentityIndex())) return null;
    const cached = await this.deeplinkModel.findOne(
      this.destinationHashFilter(identity),
    );
    if (cached) return null;

    const now = new Date();
    const stuckCutoff = new Date(now.getTime() - STUCK_RESERVATION_GRACE_MS);
    const reclaimed = await this.mintReservationCollection().findOneAndUpdate(
      {
        _id: reservationId(identity),
        status: 'provider_started',
        lease_expires_at: mongoose.trusted({ $lte: stuckCutoff }),
        tracked_deeplink: mongoose.trusted({ $exists: false }),
        provider_status_code: mongoose.trusted({ $exists: false }),
      },
      {
        $set: {
          status: 'reserved',
          owner_token: ownerToken,
          attempt_token: attemptToken,
          lease_expires_at: new Date(now.getTime() + MINT_LEASE_MS),
          expires_at: new Date(
            now.getTime() + AFFILIATE_MINT_RESERVATION_RETENTION_MS,
          ),
          updated_at: now,
        },
        $unset: {
          provider_started_at: '',
          ops_alerted_at: '',
        },
      },
      { returnDocument: 'after' },
    );
    if (reclaimed) this.assertReservationMatches(reclaimed, identity);
    return reclaimed;
  }

  private async persistProviderResult(
    identity: DestinationIdentity,
    ownerToken: string,
    attemptToken: string,
    trackedDeeplink: string,
  ): Promise<AffiliateMintReservation> {
    let terminalErrorClass: AffiliateMintDiagnosticErrorClass =
      'reservation_cas_miss';
    for (
      let attempt = 0;
      attempt < PROVIDER_RESULT_PERSIST_ATTEMPTS;
      attempt++
    ) {
      const now = new Date();
      let result: AffiliateMintReservation | null;
      try {
        result = await this.mintReservationCollection().findOneAndUpdate(
          {
            _id: reservationId(identity),
            status: 'provider_started',
            owner_token: ownerToken,
            attempt_token: attemptToken,
            lease_expires_at: mongoose.trusted({ $gt: now }),
          },
          {
            $set: {
              status: 'provider_succeeded',
              tracked_deeplink: trackedDeeplink,
              provider_succeeded_at: now,
              updated_at: now,
            },
            $unset: { expires_at: '' },
          },
          { returnDocument: 'after' },
        );
      } catch {
        // Retry only the durable result write. Never repeat the provider call.
        terminalErrorClass = 'reservation_write_error';
        continue;
      }
      if (result) {
        // Identity corruption is not a transient Mongo write failure. Keep the
        // assertion outside the retry catch so it retains its fail-closed error
        // instead of being retried and mislabeled as reservation_write_error.
        this.assertReservationMatches(result, identity);
        return result;
      }
      terminalErrorClass = 'reservation_cas_miss';
      break;
    }
    this.logAffiliateMintReservationDiagnostic({
      level: 'error',
      identity,
      stage: 'provider_result_persist',
      status: 'provider_started',
      errorClass: terminalErrorClass,
    });
    throw new ServiceUnavailableException(
      'Affiliate provider result could not be durably fenced; retry is unsafe',
    );
  }

  private async finalizePersistedProviderResult(
    createInvolveDto: CreateAffiliateDto,
    userId: string,
    identity: DestinationIdentity,
    reservation: AffiliateMintReservation,
    fence?: { ownerToken: string; attemptToken: string },
  ): Promise<DeeplinkCacheRow> {
    this.assertReservationMatches(reservation, identity);
    if (
      (reservation.status !== 'provider_succeeded' &&
        reservation.status !== 'committed') ||
      !reservation.tracked_deeplink
    ) {
      this.logAffiliateMintReservationDiagnostic({
        level: 'error',
        identity,
        stage: 'provider_result_unavailable',
        status: reservation.status,
        errorClass:
          reservation.status !== 'provider_succeeded' &&
          reservation.status !== 'committed'
            ? 'unexpected_status'
            : 'tracked_deeplink_missing',
      });
      throw new ServiceUnavailableException(
        'Affiliate provider result is not available for completion',
      );
    }
    const trackedDeeplink = trustedInvolveTrackingDestination(
      reservation.tracked_deeplink,
    );
    const durableReservation = await this.mintReservationCollection().findOne({
      _id: reservationId(identity),
      status: mongoose.trusted({ $in: ['provider_succeeded', 'committed'] }),
      tracked_deeplink: trackedDeeplink,
      ...(fence
        ? {
            owner_token: fence.ownerToken,
            attempt_token: fence.attemptToken,
          }
        : {}),
    });
    if (!durableReservation) {
      this.logAffiliateMintReservationDiagnostic({
        level: 'error',
        identity,
        stage: 'completion_fence_lost',
        status: reservation.status,
        errorClass: 'completion_fence_missing',
      });
      throw new ServiceUnavailableException(
        'Affiliate provider result completion fence was lost',
      );
    }
    this.assertReservationMatches(durableReservation, identity);
    const existing = await this.findExactDestination(identity);
    if (existing) {
      await this.markReservationCommitted(
        identity,
        trackedDeeplink,
        durableReservation.status,
      );
      return this.touchExactDestination(identity, existing);
    }
    let cacheRow: DeeplinkCacheRow;
    try {
      cacheRow = (await this.createDeeplinkMongo({
        ...createInvolveDto,
        offer_id: identity.offer_id,
        merchant_id: identity.merchant_id,
        user_id: userId,
        deeplink: trackedDeeplink,
        destination_url: identity.destination_url,
      })) as unknown as DeeplinkCacheRow;
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw new ServiceUnavailableException(
          'Affiliate cache completion is temporarily unavailable',
        );
      }
      const winner = await this.findExactDestination(identity);
      if (!winner) {
        throw new ServiceUnavailableException(
          'Affiliate destination cache concurrency conflict',
        );
      }
      cacheRow = winner;
    }

    await this.markReservationCommitted(
      identity,
      trackedDeeplink,
      durableReservation.status,
    );
    return cacheRow;
  }

  private async markReservationCommitted(
    identity: DestinationIdentity,
    trackedDeeplink: string,
    reservationStatus: AffiliateMintReservationStatus,
  ): Promise<void> {
    let result: { matchedCount: number };
    try {
      result = await this.mintReservationCollection().updateOne(
        {
          _id: reservationId(identity),
          status: mongoose.trusted({
            $in: ['provider_succeeded', 'committed'],
          }),
          tracked_deeplink: trackedDeeplink,
        },
        {
          $set: {
            status: 'committed',
            committed_at: new Date(),
            updated_at: new Date(),
            expires_at: new Date(
              Date.now() + AFFILIATE_MINT_RESERVATION_RETENTION_MS,
            ),
          },
        },
      );
    } catch {
      this.logAffiliateMintReservationDiagnostic({
        level: 'error',
        identity,
        stage: 'reservation_commit',
        status: reservationStatus,
        errorClass: 'reservation_write_error',
      });
      return;
    }
    if (result.matchedCount !== 1) {
      this.logAffiliateMintReservationDiagnostic({
        level: 'error',
        identity,
        stage: 'reservation_commit',
        status: reservationStatus,
        errorClass: 'reservation_cas_miss',
      });
    }
  }

  private async reconcileProviderSucceededReservationFromCache(
    identity: DestinationIdentity,
    cached: DeeplinkCacheRow,
  ): Promise<void> {
    try {
      const trackedDeeplink = trustedInvolveTrackingDestination(
        cached.deeplink,
      );
      const now = new Date();
      await this.mintReservationCollection().updateOne(
        {
          _id: reservationId(identity),
          status: 'provider_succeeded',
          source: identity.source,
          user_id: identity.user_id,
          offer_id: identity.offer_id,
          merchant_id: identity.merchant_id,
          destination_hash: identity.destination_hash,
          destination_url: identity.destination_url,
          tracked_deeplink: trackedDeeplink,
        },
        {
          $set: {
            status: 'committed',
            committed_at: now,
            updated_at: now,
            expires_at: new Date(
              now.getTime() + AFFILIATE_MINT_RESERVATION_RETENTION_MS,
            ),
          },
        },
      );
    } catch {
      // A valid durable cache row remains authoritative. Retry this bounded,
      // exact reconciliation on the next hit without exposing identity data.
      this.logger.warn(
        'Affiliate reservation cache reconciliation failed; it will retry on the next cache hit.',
      );
    }
  }

  private async recordBrandMintCircuitFailure(
    offerObjectId: Types.ObjectId | undefined,
    options?: { hideCatalog?: boolean },
  ): Promise<void> {
    if (!offerObjectId) return;
    const now = new Date();
    const hideCatalog = options?.hideCatalog !== false;
    let updated: {
      consecutive_mint_failures?: number;
      tracking_liveness_skip_auto_hide?: boolean;
      offer_id?: number;
      offer_name?: string;
      offer_name_display?: string;
    } | null = null;
    try {
      updated = await this.offerModel
        .findOneAndUpdate(
          { _id: offerObjectId },
          {
            $inc: { consecutive_mint_failures: 1 },
            $set: brandMintFailureCircuitInc(now),
          },
          {
            returnDocument: 'after',
            projection:
              'consecutive_mint_failures tracking_liveness_skip_auto_hide offer_id offer_name offer_name_display',
          },
        )
        .lean();
    } catch {
      return;
    }
    if (
      !hideCatalog ||
      !updated ||
      !brandMintCircuitShouldHideCatalog(
        updated.consecutive_mint_failures ?? 0,
      ) ||
      updated.tracking_liveness_skip_auto_hide === true
    ) {
      return;
    }
    // #4108 N1: the hide decides whether the programme was serving, as the probe
    // hide does (involve-tracking-liveness-persist.ts). The first write hides only
    // a row that is customer-live when it lands (ACTIVE_OFFER_FILTER), and marks it
    // live. A row still listed but not live gets the second write, marked not live.
    // The counter write's snapshot is not used: a row switched off after it was
    // read is not live when it is hidden. The same answer feeds the audit and the
    // ops email below.
    const liveHide = await this.offerModel
      .updateOne(
        {
          _id: offerObjectId,
          tracking_liveness_skip_auto_hide: mongoose.trusted({ $ne: true }),
          ...ACTIVE_OFFER_FILTER,
        },
        {
          $set: {
            ...unavailableAffiliateSyncPatch(now),
            ...partnerHiddenFields(
              'mint_failures',
              MINT_CIRCUIT_ACTOR,
              now,
              true,
            ),
          },
        },
      )
      .catch(() => undefined);
    const live = (liveHide?.matchedCount ?? 0) > 0;
    // #3112 S1: the hide saves why, but only on a row not hidden already,
    // so an older hide keeps its own reason and date. A row already hidden
    // gets the same write as before.
    const fresh = live
      ? liveHide
      : await this.offerModel
          .updateOne(
            {
              _id: offerObjectId,
              tracking_liveness_skip_auto_hide: mongoose.trusted({ $ne: true }),
              partner_availability: mongoose.trusted({ $ne: 'unavailable' }),
            },
            {
              $set: {
                ...unavailableAffiliateSyncPatch(now),
                ...partnerHiddenFields(
                  'mint_failures',
                  MINT_CIRCUIT_ACTOR,
                  now,
                  false,
                ),
              },
            },
          )
          .catch(() => undefined);
    if ((fresh?.matchedCount ?? 0) > 0) {
      await auditCatalogueVisibility(this.adminActivity, {
        kind: 'hidden',
        reason: 'mint_failures',
        actor: MINT_CIRCUIT_ACTOR,
        rows: [{ _id: offerObjectId, name: catalogueRowName(updated), live }],
        now,
      });
      // #4108 M1: ops hears of a circuit hide as it hears of a sweep hide. The
      // write above hid a row that was not unavailable, and the live-only write
      // says whether it was serving. The helper's own switch decides the send,
      // and it never throws, so a failed email cannot fail this mint. Not
      // awaited: a member's mint must not wait on an ops email. #4108 N3: the
      // hide time is the occurrence, so each circuit hide emails once.
      if (live) {
        void dispatchCatalogueVisibilityAlert(this.opsAlerts, {
          kind: 'hidden',
          source: 'involve',
          programmeIds: [String(offerObjectId)],
          names: [catalogueRowName(updated)],
          reason: 'mint_failures',
          now,
          occurredAt: now,
        });
      }
      return;
    }
    await this.offerModel
      .updateOne(
        {
          _id: offerObjectId,
          tracking_liveness_skip_auto_hide: mongoose.trusted({ $ne: true }),
        },
        { $set: unavailableAffiliateSyncPatch(now) },
      )
      .catch(() => undefined);
  }

  /**
   * Resets the circuit only. A mint never writes availability, so a row the
   * circuit hid stays hidden after a success.
   */
  private async recordBrandMintCircuitSuccess(
    offerObjectId: Types.ObjectId | undefined,
  ): Promise<void> {
    if (!offerObjectId) return;
    const now = new Date();
    await this.offerModel
      .updateOne(
        { _id: offerObjectId },
        { $set: brandMintSuccessCircuitSet(now) },
      )
      .catch(() => undefined);
  }

  private async runOwnedMintAttempt(
    createInvolveDto: CreateAffiliateDto,
    userId: string,
    identity: DestinationIdentity,
    ownerToken: string,
    attemptToken: string,
    options?: InvolveMintOptions,
  ): Promise<DeeplinkCacheRow> {
    const storedOffer = await this.offerModel
      .findOne(
        {
          offer_id: identity.offer_id,
          source: mongoose.trusted({ $in: ['involve', null] }),
          disabled: mongoose.trusted({ $ne: true }),
          status: mongoose.trusted({ $nin: ['pending_review', 'rejected'] }),
          // #2874: a programme the partner forbids cashback on falls through
          // to the "not available" refusal below, like a disabled row.
          ...CASHBACK_ALLOWED_CLAUSE,
          // A mint_failures hide loads once the circuit has tripped, so a
          // half-open trial can run. Any other hide stays unloadable.
          ...mintOfferLookupAvailabilityFilter(),
        },
        'offer_id merchant_id offer_name preview_url tracking_link provider_offer_id provider_merchant_id consecutive_mint_failures mint_circuit_last_failure_at',
      )
      .lean<{
        _id?: Types.ObjectId;
        offer_id?: number;
        merchant_id?: number;
        offer_name?: string;
        preview_url?: string;
        tracking_link?: string;
        provider_offer_id?: number;
        provider_merchant_id?: number;
        consecutive_mint_failures?: number;
        mint_circuit_last_failure_at?: Date | null;
      } | null>();
    if (!storedOffer) {
      // #2156 — a delisted/disabled row must not mint under the caller's
      // leftover offer_id. A total miss (tests, brand-new ids) still falls
      // through to identity ids.
      const dead = await this.offerModel
        .findOne(
          {
            offer_id: identity.offer_id,
            source: mongoose.trusted({ $in: ['involve', null] }),
          },
          '_id',
        )
        .lean();
      if (dead) {
        throw new UnprocessableEntityException({
          message:
            'This cashback program is not available right now. Please try another shop.',
          code: 'PROVIDER_PROGRAM_UNAVAILABLE',
        });
      }
    }
    assertBrandMintCircuitAllowsAttempt(storedOffer);
    // A half-open trial mints on the row as it stands. Nothing here changes
    // its availability.
    const liveIds = storedOffer ? liveInvolveGenerateIds(storedOffer) : null;
    const providerInput = {
      offer_id: liveIds?.offer_id ?? identity.offer_id,
      merchant_id: liveIds?.merchant_id ?? identity.merchant_id,
      deeplink: canonicalRequestedDestination(identity.destination_url),
      user_id: userId,
    };
    let token: string;
    try {
      // Authentication is definitively pre-provider. A failure here is safe to
      // mark and reclaim because no /deeplink/generate request has started.
      token = await this.prepareInvolveAccessToken();
    } catch (error) {
      await this.markPreMintFailed(identity, ownerToken, attemptToken).catch(
        () => false,
      );
      throw error;
    }

    if (!(await this.markProviderStarted(identity, ownerToken, attemptToken))) {
      throw new ServiceUnavailableException(
        'Affiliate mint lease was lost before provider start',
      );
    }

    // From this point on the provider may have acted. Uncertain failures
    // (timeout / 5xx / mid-flight 401) keep the provider_started fence so we
    // never double-mint. Definitive 4xx rejections are fenced with a bounded
    // cooldown before they can be reclaimed.
    let deep: ResponseGenerateDeeplink;
    try {
      deep = await this.generateInvolveDeeplinkWithTrackingRelink(
        providerInput,
        token,
        storedOffer,
        options,
      );
    } catch (error) {
      // #2153 — the provider answered and we refused its tracking host. Not
      // ambiguous: no second `/deeplink/generate` can be in doubt, because the
      // first one demonstrably returned. Fence it on the cooldown-reclaimable
      // rejection path so the member recovers once the allowlist is corrected,
      // instead of the permanent `provider_started` fence that left SHEIN at
      // 0/31 for 30 days (#2149). The cooldown still bounds retry spend.
      if (error instanceof ProviderTrackingUrlRejected) {
        // #3054: a Shop now page refusal never counts toward the brand circuit.
        if (!options?.shopNowPage) {
          await this.recordBrandMintCircuitFailure(storedOffer?._id);
        }
        await this.fenceProviderRejection(
          identity,
          ownerToken,
          attemptToken,
          PROVIDER_ANSWERED_STATUS,
          'provider_untrusted_tracking_url',
        );
        throw error;
      }
      if (isDefinitiveProviderRejection(error)) {
        const status = providerHttpStatus(error) ?? 400;
        if (!options?.shopNowPage) {
          // #6103: an infrastructure skip of the relink is not evidence the
          // card is dead. Count the refusal, and leave the card listed.
          await this.recordBrandMintCircuitFailure(
            storedOffer?._id,
            isInvolveRelinkInfraSkip(error)
              ? { hideCatalog: false }
              : undefined,
          );
        }
        await this.fenceProviderRejection(
          identity,
          ownerToken,
          attemptToken,
          status,
        );
        throw providerRejectionException(status, error);
      }
      if (!options?.shopNowPage) {
        await this.recordBrandMintCircuitFailure(storedOffer?._id, {
          hideCatalog: false,
        });
      }
      const statusCode = providerHttpStatus(error);
      this.logAffiliateMintReservationDiagnostic({
        level: 'warn',
        identity,
        stage: 'provider_call_uncertain',
        status: 'provider_started',
        errorClass:
          statusCode !== null
            ? 'provider_http_error'
            : error instanceof HttpException
              ? 'provider_response_error'
              : 'provider_transport_error',
        statusCode,
      });
      // Not a definitive rejection: a timeout, 5xx, or network drop where the
      // provider may already have minted. The reservation deliberately stays
      // `provider_started` (never auto-reminted, or a retry could double-spend
      // the 1,000-unique/30-day /deeplink/generate cap) — that fence is
      // unchanged here.
      //
      // What changes is only how it leaves the service (#1262). The raw axios
      // error was rethrown unwrapped, and the global filter renders a
      // non-HttpException as HTTP 500 "Internal server error", so an upstream
      // outage was indistinguishable from a genuine fault in our own code — on
      // the wire and in error tracking. Map it to the same
      // 502-with-a-stable-code shape the pre-mint auth failure already uses
      // (GOGOSENSE_UPSTREAM_AUTH_FAILED), carrying no upstream text.
      throw new BadGatewayException({
        message:
          'Cashback tracking is temporarily unavailable for this shop. Please try again shortly.',
        code: 'PROVIDER_UNAVAILABLE',
      });
    }
    const trackedDeeplink = trustedInvolveTrackingDestination(
      deep.data.tracking_link,
    );
    const persisted = await this.persistProviderResult(
      identity,
      ownerToken,
      attemptToken,
      trackedDeeplink,
    );
    // #3054: a Shop now page success counts toward the circuit too. It shows the
    // programme mints, so it resets the count like any other success.
    await this.recordBrandMintCircuitSuccess(storedOffer?._id);
    return this.finalizePersistedProviderResult(
      createInvolveDto,
      userId,
      identity,
      persisted,
      { ownerToken, attemptToken },
    );
  }

  private async mintWithDistributedReservation(
    createInvolveDto: CreateAffiliateDto,
    userId: string,
    identity: DestinationIdentity,
    options?: InvolveMintOptions,
  ): Promise<DeeplinkCacheRow> {
    const ownerToken = randomUUID();
    const attemptToken = randomUUID();
    let reservation = await this.acquireMintReservation(
      identity,
      ownerToken,
      attemptToken,
    );
    const deadline = Date.now() + RESERVATION_WAIT_MS;

    while (true) {
      this.assertReservationMatches(reservation, identity);
      if (
        reservation.status === 'provider_succeeded' ||
        reservation.status === 'committed'
      ) {
        return this.finalizePersistedProviderResult(
          createInvolveDto,
          userId,
          identity,
          reservation,
        );
      }

      const ownsReservation =
        reservation.owner_token === ownerToken &&
        reservation.attempt_token === attemptToken;
      if (reservation.status === 'reserved' && ownsReservation) {
        return this.runOwnedMintAttempt(
          createInvolveDto,
          userId,
          identity,
          ownerToken,
          attemptToken,
          options,
        );
      }

      if (reservation.status === 'pre_mint_failed') {
        const reclaimed = await this.reclaimPreMintFailedReservation(
          identity,
          ownerToken,
          attemptToken,
        );
        if (reclaimed) {
          reservation = reclaimed;
          continue;
        }
      }

      if (reservation.status === 'provider_rejected') {
        const rejectionCooldownElapsed =
          reservation.lease_expires_at.getTime() <= Date.now();
        if (rejectionCooldownElapsed) {
          const reclaimed = await this.reclaimProviderRejectedReservation(
            identity,
            ownerToken,
            attemptToken,
          );
          if (reclaimed) {
            reservation = reclaimed;
            continue;
          }
        }
        throw new HttpException(
          {
            message:
              'Cashback tracking is unavailable for this merchant right now.',
            code: GOGOSENSE_DEEPLINK_UNAVAILABLE,
            upstreamStatusCode: reservation.provider_status_code,
          },
          422,
        );
      }

      const leaseExpired = reservation.lease_expires_at.getTime() <= Date.now();
      if (reservation.status === 'reserved' && leaseExpired) {
        const reclaimed = await this.reclaimExpiredUnstartedReservation(
          identity,
          ownerToken,
          attemptToken,
        );
        if (reclaimed) {
          reservation = reclaimed;
          continue;
        }
      }

      if (reservation.status === 'provider_started' && leaseExpired) {
        const reclaimed =
          await this.reclaimExpiredUncertainProviderStartedReservation(
            identity,
            ownerToken,
            attemptToken,
          );
        if (reclaimed) {
          reservation = reclaimed;
          continue;
        }
        throw new ServiceUnavailableException(
          'Affiliate provider attempt is uncertain; automatic remint is disabled',
        );
      }
      if (Date.now() >= deadline) {
        throw new ServiceUnavailableException(
          'Affiliate mint is still pending; retry later',
        );
      }

      await new Promise((resolve) => setTimeout(resolve, RESERVATION_POLL_MS));
      const refreshed = await this.mintReservationCollection().findOne({
        _id: reservationId(identity),
      });
      if (!refreshed) {
        throw new ServiceUnavailableException(
          'Affiliate mint reservation disappeared',
        );
      }
      reservation = refreshed;
    }
  }

  private async createAffiliateForUser(
    createInvolveDto: CreateAffiliateDto,
    userId: string,
    options?: InvolveMintOptions,
  ): Promise<DeeplinkCacheRow> {
    const identity = this.destinationIdentity(createInvolveDto, userId);
    // #3118: before the cache read. A cached or legacy link was made before the
    // partner's "No" and would otherwise be handed back unchecked. A new mint is
    // refused here too, before any quota or reservation is spent. The check is
    // not inside findExactDestination: the mint ledger calls that as well.
    // #3118 follow-up: an in-place relinked card mints the programme in its
    // provider_offer_id (runOwnedMintAttempt, liveInvolveGenerateIds), so that
    // programme's own "No" refuses the card too, even when the card's row is
    // unflagged.
    await assertInvolveCardAllowsCashback(this.offerModel, identity.offer_id);
    const cached = await this.findExactDestination(identity);
    if (cached) {
      // A matching row is only a unique durable authority while the exact
      // identity index exists. If an operator drops it, return the historical
      // cache response but never expire a reservation based on an ambiguous
      // `findOne` result; the guarded reconciliation command will also refuse.
      if (!(await this.hasDestinationIdentityIndex())) {
        this.logger.warn(
          'Affiliate reservation cache reconciliation skipped because the exact destination index is unavailable.',
        );
        return cached;
      }
      await this.reconcileProviderSucceededReservationFromCache(
        identity,
        cached,
      );
      return this.touchExactDestination(identity, cached);
    }

    if (!identity.destination_url) {
      const legacy = await this.findLegacyGeneralDestination(identity);
      if (legacy) {
        // Hashless legacy general rows predate reservation identity. Reuse them
        // without converting them: mutating one into the sentinel identity can
        // race another replica and is not necessary to preserve existing
        // tracked links. The tap time is still appended, as on every other
        // reuse, so a missing-conversion claim can see this tap.
        await this.recordLegacyTap(legacy);
        return legacy;
      }
    }
    // #2258 — quota is spent only on a cache miss. Do this before the
    // reservation so a rationed member is not fenced as provider_started.
    await this.mintQuota?.assertAllows(userId, identity.merchant_id);
    if (!(await this.ensureDestinationIdentityIndex())) {
      throw new ServiceUnavailableException(
        'Affiliate destination cache is temporarily unavailable',
      );
    }

    const inFlightKey = [
      identity.source,
      identity.user_id.toHexString(),
      identity.offer_id,
      identity.merchant_id,
      identity.destination_hash,
    ].join(':');
    const activeMint = this.inFlightAffiliateMints.get(inFlightKey);
    if (activeMint) {
      const winner = await activeMint;
      const persisted = await this.findExactDestination(identity);
      return persisted
        ? this.touchExactDestination(identity, persisted)
        : winner;
    }

    const mint = this.mintWithDistributedReservation(
      createInvolveDto,
      userId,
      identity,
      options,
    );
    this.inFlightAffiliateMints.set(inFlightKey, mint);
    try {
      return await mint;
    } finally {
      if (this.inFlightAffiliateMints.get(inFlightKey) === mint) {
        this.inFlightAffiliateMints.delete(inFlightKey);
      }
    }
  }

  async createDeeplinkInvolve(
    createInvolveDto: CreateAffiliateDto & {
      user_id: string;
      aff_sub2?: string;
      aff_sub3?: string;
      aff_sub4?: string;
      aff_sub5?: string;
    },
    authRetriesRemaining = 1,
  ): Promise<ResponseGenerateDeeplink> {
    const token = await this.prepareInvolveAccessToken();
    return this.createDeeplinkInvolveWithToken(
      createInvolveDto,
      token,
      authRetriesRemaining,
    );
  }

  private async createDeeplinkInvolveWithToken(
    createInvolveDto: CreateAffiliateDto & {
      user_id: string;
      aff_sub2?: string;
      aff_sub3?: string;
      aff_sub4?: string;
      aff_sub5?: string;
    },
    token: string,
    authRetriesRemaining = 1,
  ): Promise<ResponseGenerateDeeplink> {
    const canonicalDestination = canonicalRequestedDestination(
      createInvolveDto.deeplink,
    );
    const optionalSubIds: Record<string, string> = {};
    for (const key of [
      'aff_sub2',
      'aff_sub3',
      'aff_sub4',
      'aff_sub5',
    ] as const) {
      const value = createInvolveDto[key];
      if (typeof value === 'string' && value.trim()) {
        optionalSubIds[key] = value.trim();
      }
    }
    const startedAtMs = Date.now();
    try {
      const res = await axios.post(
        `${this.endpoint}/deeplink/generate`,
        {
          offer_id: createInvolveDto.offer_id,
          merchant_id: createInvolveDto.merchant_id,
          url: canonicalDestination,
          deeplink: canonicalDestination,
          aff_sub: `user_id:${createInvolveDto.user_id}`,
          ...optionalSubIds,
        },
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
          timeout: PROVIDER_TIMEOUT_MS,
        },
      );
      const response = res.data as ResponseGenerateDeeplink;
      const trackingLink = trustedInvolveTrackingDestination(
        response.data?.tracking_link,
      );
      this.logAffiliateProviderCall({
        startedAtMs,
        outcome: 'success',
        statusCode: typeof res.status === 'number' ? res.status : 200,
      });
      return {
        ...response,
        data: {
          ...response.data,
          tracking_link: trackingLink,
        },
      };
    } catch (error: any) {
      const statusCode = providerHttpStatus(error);
      this.logAffiliateProviderCall({
        startedAtMs,
        outcome:
          error instanceof HttpException
            ? 'invalid_response'
            : statusCode === 401
              ? 'auth_rejected'
              : isDefinitiveProviderRejection(error)
                ? 'definitive_rejection'
                : 'uncertain_failure',
        statusCode,
      });
      // URL validation above deliberately maps an unsafe provider response to
      // a stable 502. Preserve that boundary instead of wrapping it as a plain
      // Error (which Nest would render as an opaque 500).
      if (error instanceof HttpException) {
        throw error;
      }
      if (isRetriableInvolveAuthError(error) && authRetriesRemaining > 0) {
        const authenticated = await this.signIn();
        return this.createDeeplinkInvolveWithToken(
          createInvolveDto,
          authenticated.data.token,
          authRetriesRemaining - 1,
        );
      }
      const wrappedError = new Error(
        error.message || 'Failed to create deeplink',
      ) as Error & { response?: unknown };
      wrappedError.response = error.response;
      throw wrappedError;
    }
  }

  /**
   * Cached index of the provider catalogue, keyed by `offer_id`.
   *
   * WHY THIS EXISTS INSTEAD OF A FILTERED REQUEST. `/offers/all` ignores its
   * `filter` object entirely. Verified against the live API on 2026-08-11: a
   * request for one specific `offer_id` with `limit: 100` returns 100 rows, and a
   * request with no filter at all returns the identical first row. Every filter
   * spelling tried — `filter.offer_id`, `filter.offer_ids`, `filter.id`, a
   * top-level `offer_id`, the id as a string — came back with the same offer.
   *
   * The consequence was silent and total: `findOfferByOfferId` asked for one offer,
   * got the numerically-first offer of the whole catalogue, correctly rejected it
   * on the identity guard below, and returned null. EVERY time, for every offer.
   * So the admin commission fetch-best quietly stopped refreshing anything and the
   * GoGoTrack mapping audit reported all 29 candidate brands as "identity unproven"
   * — which read as a supply problem and was not one.
   *
   * Paging is what this endpoint can actually support. The whole catalogue is ~202
   * offers over 3 pages of 100, so one fetch answers every lookup; doing it
   * per-lookup would turn a 29-brand audit into 87 requests. Cached with a short
   * TTL and coalesced, so a loop of lookups triggers exactly one fetch.
   *
   * The catalogue rows carry NO `application_status`, `offer_status` or
   * `offer_type` field, so those three filter keys cannot be reproduced locally —
   * they are simply unavailable from this endpoint. Do not add a local filter that
   * pretends otherwise; the returned set is whatever the account can see, which
   * demonstrably includes CPA offers despite `offer_type: 'cps'` being requested.
   */
  private offerIndexCache: {
    at: number;
    index: Map<number, Record<string, unknown>>;
  } | null = null;
  private offerIndexInFlight: Promise<
    Map<number, Record<string, unknown>>
  > | null = null;
  private static readonly OFFER_INDEX_TTL_MS = 5 * 60 * 1000;
  /**
   * Runaway guard for the sequential paging loop, NOT the expected page count.
   * The catalogue is ~202 offers over 3 pages; the cap carries headroom for
   * growth. It exists because `fetchInvolveCommercialOffers` trusts the
   * provider's `nextPage` flag, and a provider that keeps returning a truthy
   * one produces a read that never settles. Since the coalescing guard is
   * released only when the read settles, a never-settling read would wedge
   * `offerIndexInFlight` non-null for the lifetime of the process and every
   * later caller would burn its full budget before failing.
   */
  static readonly OFFER_INDEX_MAX_PAGES = 10;
  /**
   * Budget for the WHOLE paged read, so it must exceed the per-page allowance
   * or it is unmeetable by construction. It was 15_000 against a 20_000
   * PROVIDER_TIMEOUT_MS covering ~3 sequential pages: any provider slower than
   * ~5s/page timed the waiter out on a perfectly healthy read, which is what
   * drove the GoGoTrack audit's 25 false `identity unproven` verdicts. The
   * herd made it worse; this inversion is what started it.
   */
  static readonly OFFER_INDEX_FETCH_TIMEOUT_MS = 70_000;

  peekWarmOfferIndex(): Map<number, Record<string, unknown>> | null {
    const fresh =
      this.offerIndexCache &&
      Date.now() - this.offerIndexCache.at < InvolveService.OFFER_INDEX_TTL_MS;
    return fresh ? this.offerIndexCache.index : null;
  }

  async loadOfferIndex(): Promise<Map<number, Record<string, unknown>>> {
    const fresh =
      this.offerIndexCache &&
      Date.now() - this.offerIndexCache.at < InvolveService.OFFER_INDEX_TTL_MS;
    if (fresh) {
      return this.offerIndexCache.index;
    }
    // Coalesce: 29 sequential lookups must not each page the catalogue.
    //
    // The guard's lifetime tracks the READ, not any one caller's patience. An
    // earlier version raced the read against the timeout INSIDE this promise and
    // cleared the guard in a `finally` on the awaiter. `Promise.race` cancels
    // nothing, so a timeout left the paging run alive and unobserved while the
    // guard went null, and the next caller started another full read. Under the
    // GoGoTrack mapping audit's 47 sequential lookups that compounded into a
    // self-inflicted thundering herd: 25 lookups failed, each abandoned read
    // making the next one slower. Every failure surfaced to the caller as "no
    // row for this offer" — an infra timeout dressed up as a finding about
    // supply. Keep the timeout on the waiter and the guard on the work.
    if (!this.offerIndexInFlight) {
      const run = (async () => {
        const rows = await this.fetchInvolveCommercialOffers();
        const index = new Map<number, Record<string, unknown>>();
        for (const row of rows) {
          const id = Number(row?.offer_id);
          // First row wins: a duplicate id from the provider must not silently
          // replace the one already indexed.
          if (Number.isFinite(id) && !index.has(id)) {
            index.set(id, row);
          }
        }
        this.offerIndexCache = { at: Date.now(), index };
        return index;
      })();
      this.offerIndexInFlight = run;
      // Release the guard when the read settles either way — a failed read must
      // not poison the slot permanently. The `catch` is what keeps the rejection
      // observed after every waiter has already timed out and walked away; the
      // identity check keeps a late settle from clearing a newer run's guard.
      void run
        .catch(() => undefined)
        .finally(() => {
          if (this.offerIndexInFlight === run) {
            this.offerIndexInFlight = null;
          }
        });
    }
    const shared = this.offerIndexInFlight;
    let timer: ReturnType<typeof setTimeout> | undefined;
    return await Promise.race([
      shared,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('OFFER_INDEX_TIMEOUT')),
          InvolveService.OFFER_INDEX_FETCH_TIMEOUT_MS,
        );
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  /** Live lookup of a single Involve offer (used by admin commission fetch-best). */
  async findOfferByOfferId(
    offerId: number,
    options: OfferLookupOptions = {},
  ): Promise<Record<string, unknown> | null> {
    if (!Number.isFinite(offerId)) {
      return null;
    }
    try {
      const index = await this.loadOfferIndex();
      const row = index.get(offerId);
      // `/offers/all` is a LIST endpoint — Involve has no per-offer route, so
      // identity is NOT structural here the way it is for optimise/accesstrade
      // (GET /campaigns/{id}). The index above is keyed on `offer_id`, so this
      // guard should now always hold — it stays because the cost of being wrong is
      // severe: the admin "Auto applying with N% fee" path PERSISTS what we return
      // onto the brand being edited (commission-management mergePartnerFeed), so a
      // mismatched row would overwrite one brand's commissions AND tracking_link
      // with another merchant's. Prove identity; never assume it.
      if (!row || Number(row.offer_id) !== offerId) {
        return null;
      }
      return row;
    } catch (error: any) {
      // Expired-token recovery lives in `getOfferAll`, one level down, because
      // that is where the provider's 401 actually surfaces — it re-authenticates
      // and retries the SAME page once, then gives up. By the time a failure
      // reaches here it has already been re-thrown as a plain Error carrying no
      // `.response`, so a 401 branch at this level could never fire. There is no
      // half-built index to discard either: `loadOfferIndex` only assigns the
      // cache after a complete read.
      console.error(
        'Error findOfferByOfferId:',
        error.response?.data || error.message,
      );
      // #2881: the catalogue could not be read, so absence is unproven. A
      // caller that must tell an outage from a delisting gets the error
      // (`getOfferAll` re-throws a plain Error carrying only the message).
      if (options.throwOnRequestError) throw error;
      return null;
    }
  }

  async getOfferAll(
    pageFilter?: {
      page?: number;
      limit?: number;
      filters?: Record<string, string | number>;
    },
    isRetry = false,
  ) {
    try {
      let token = await this.cacheManager.get('access_token_involve');
      if (!token) {
        await this.signIn();
        token = await this.cacheManager.get('access_token_involve');
      }
      const filter = {
        page: pageFilter?.page || 1,
        limit: pageFilter?.limit || 100,
      };
      // Involve Publisher API v2 expects plural `filters` (`filters[offer_id]`,
      // `filters[application_status]`, `filters[offer_status]`,
      // `filters[offer_type]`, `filters[offer_country]`), NOT singular `filter`.
      // Note that `loadOfferIndex` still caches and indexes locally by `offer_id`
      // so 29+ sequential lookups coalesce into a single catalogue read.
      const filters: Record<string, string | number> = {
        application_status: 'Approved', // Approved|Blocked|Pending|Rejected
        offer_status: 'Active', // Active|Paused
        offer_type: 'cps', // cps|cpa|cpa_both|cpc|cpm
        ...(pageFilter?.filters || {}),
      };
      const res = await axios.post(
        `${this.endpoint}/offers/all`,
        { page: filter.page, limit: filter.limit, filters },
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
          timeout: PROVIDER_TIMEOUT_MS,
        },
      );

      return res.data;
    } catch (error: any) {
      console.error('Error get offers:', error.response?.data || error.message);
      if (isRetriableInvolveAuthError(error) && !isRetry) {
        // Retry the SAME page. The previous version re-invoked with no arguments,
        // so a token expiring on page 2 re-read page 1 and handed it back as
        // page 2 — `fetchInvolveCommercialOffers` then saw page 1's `nextPage`
        // again, asked for page 3, got page 1 once more, and never terminated
        // while the offer it was sent for stayed permanently out of reach.
        //
        // `isRetry` bounds it at one attempt: a credential the provider keeps
        // rejecting now throws out to the caller instead of recursing forever.
        await this.signIn();
        return this.getOfferAll(pageFilter, true);
      }
      throw new Error(error.message || 'Failed to get offers');
    }
  }

  /**
   * Involve Publisher API v2 `POST /offers/last-updated-range` (`2024-06-26` +
   * `2024-10-01` status filters): pulls only offers whose `datetime_updated`
   * falls within `[start_date, end_date]` (`YYYY-MM-DD HH:MM:SS`).
   */
  async getOffersLastUpdatedRange(
    range: {
      start_date: string;
      end_date: string;
      page?: number;
      limit?: number;
      filters?: Record<string, string | number>;
    },
    isRetry = false,
  ) {
    try {
      let token = await this.cacheManager.get('access_token_involve');
      if (!token) {
        await this.signIn();
        token = await this.cacheManager.get('access_token_involve');
      }
      const filters: Record<string, string | number> = {
        application_status: 'Approved',
        offer_status: 'Active',
        ...(range.filters || {}),
      };
      const res = await axios.post(
        `${this.endpoint}/offers/last-updated-range`,
        {
          start_date: range.start_date,
          end_date: range.end_date,
          page: range.page || 1,
          limit: range.limit || 100,
          filters,
        },
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
          timeout: PROVIDER_TIMEOUT_MS,
        },
      );
      return res.data;
    } catch (error: any) {
      console.error(
        'Error get offers last-updated-range:',
        error.response?.data || error.message,
      );
      if (isRetriableInvolveAuthError(error) && !isRetry) {
        await this.signIn();
        return this.getOffersLastUpdatedRange(range, true);
      }
      throw new Error(
        error.message || 'Failed to get offers last-updated-range',
      );
    }
  }

  private async generateInvolveDeeplinkWithTrackingRelink(
    providerInput: CreateAffiliateDto & { user_id: string },
    token: string,
    storedOffer: {
      _id?: Types.ObjectId;
      offer_id?: number;
      merchant_id?: number;
      offer_name?: string;
      preview_url?: string;
      tracking_link?: string;
      provider_offer_id?: number;
      provider_merchant_id?: number;
    } | null,
    options?: InvolveMintOptions,
  ): Promise<ResponseGenerateDeeplink> {
    try {
      return await this.createDeeplinkInvolveWithToken(providerInput, token);
    } catch (error) {
      // #3054: a Shop now page refusal is never relinked. The relink rewrites the
      // offer row to another campaign, which a refused page does not justify.
      if (options?.shopNowPage) throw error;
      const status = providerHttpStatus(error);
      if (
        !isDefinitiveProviderRejection(error) ||
        (status !== 422 && !isInvolvePermanentDeeplink500Rejection(error))
      ) {
        throw error;
      }
      const relinked = await this.relinkInvolveTrackingIdentity(storedOffer);
      // 'skipped' is our read or write, not "no replacement". The partner
      // refusal stays definite, and the mark keeps the card listed.
      if (relinked === 'skipped') throw markInvolveRelinkInfraSkip(error);
      if (!relinked) throw error;
      // #6126: a card that already holds a live replacement minted on it the
      // first time, so the relink names the programme that just refused. One
      // tap makes one partner call per refusal: the refusal stands.
      if (relinked.provider_offer_id === providerInput.offer_id) {
        throw error;
      }
      return this.createDeeplinkInvolveWithToken(
        {
          ...providerInput,
          offer_id: relinked.provider_offer_id,
          merchant_id: relinked.provider_merchant_id,
        },
        token,
      );
    }
  }

  private async relinkInvolveTrackingIdentity(
    storedOffer: {
      _id?: Types.ObjectId;
      offer_id?: number;
      merchant_id?: number;
      offer_name?: string;
      preview_url?: string;
      tracking_link?: string;
      provider_offer_id?: number;
      provider_merchant_id?: number;
    } | null,
  ): Promise<
    | {
        provider_offer_id: number;
        provider_merchant_id: number;
      }
    | 'skipped'
    | null
  > {
    if (!storedOffer?._id) return null;
    // #6103: like the flag read below (#4414), a failed read of the partner
    // catalogue returns 'skipped', not null. Null means there was nothing to
    // relink, and the caller's definite refusal may hide the card. 'skipped'
    // means our own read failed, so the caller fences the partner refusal and
    // counts it without hiding the card. A read error that escaped would look
    // like an uncertain partner failure instead, leaving the reservation
    // provider_started and the member a 502. The cost is a relink that a later
    // attempt might have made.
    let index: Map<number, Record<string, unknown>>;
    try {
      index = await this.loadOfferIndex();
    } catch (error) {
      this.logger.warn(
        `Involve relink skipped for offer ${storedOffer.offer_id}: the partner catalogue could not be read (reason=${catalogueReadSkipReason(error)}), so the partner refusal stands.`,
      );
      return 'skipped';
    }
    const already = liveInvolveGenerateIds(storedOffer);
    if (
      already &&
      already.offer_id !== storedOffer.offer_id &&
      index.has(already.offer_id)
    ) {
      return {
        provider_offer_id: already.offer_id,
        provider_merchant_id: already.merchant_id,
      };
    }
    const replacement = findUniqueInvolveTrackingReplacement(storedOffer, [
      ...index.values(),
    ]);
    if (!replacement) return null;
    const built = buildInPlaceInvolveTrackingRelinkPatch(replacement);
    if (!built) return null;
    // #3118: never move a card onto a programme the partner forbids cashback
    // on. Returning null makes the caller answer with the partner's own
    // refusal, exactly as when no replacement is found.
    // #4414: a failed read of that flag returns 'skipped' too. The partner has
    // already refused this mint for certain, so the caller fences it and the
    // member gets the partner's own answer, and the card stays listed: a flag
    // that was not read might have allowed the repair. A read error that
    // escaped would look like an uncertain partner failure instead, leaving
    // the reservation provider_started and the member a 502. A flag that was
    // not read never relinks or mints. A flag that was read and forbids
    // cashback stays null, so the card can still be hidden.
    let replacementForbidsCashback: boolean;
    try {
      replacementForbidsCashback = await involveProgrammeForbidsCashback(
        this.offerModel,
        built.provider_offer_id,
      );
    } catch (error) {
      this.logger.warn(
        `Involve relink skipped for offer ${storedOffer.offer_id}: the cashback flag of replacement programme ${built.provider_offer_id} could not be read (${sanitizedIndexErrorContext(error)}), so the partner refusal stands.`,
      );
      return 'skipped';
    }
    if (replacementForbidsCashback) return null;
    // The link is repaired and the id claimed, but a mint never revives the
    // row. The shared builder also sets availability for the gated admin
    // relink, so it is dropped at this call site only.
    const { partner_availability: _availability, ...patch } = built;
    // #6103: a failed write returns 'skipped' too. It is one document and one
    // fixed $set, so it landed whole or not at all, and making it again on a
    // later attempt gives the same row. The mint never goes out on a claim
    // that was not saved: a conversion on a programme the card does not point
    // at cannot be matched back to its mint (relinkedInvolveMintIdentity in
    // conversion-ingest.service.ts). If the write did land and only its
    // acknowledgement was lost, the next attempt after the rejection cooldown
    // mints on the saved programme directly. The card stays listed: the write
    // that did not complete might have repaired it.
    try {
      await this.offerModel.updateOne(
        { _id: storedOffer._id },
        { $set: patch },
      );
    } catch (error) {
      this.logger.error(
        `Involve relink skipped for offer ${storedOffer.offer_id}: the repair of replacement programme ${patch.provider_offer_id} could not be saved (${sanitizedIndexErrorContext(error)}), so the partner refusal stands.`,
      );
      return 'skipped';
    }
    return {
      provider_offer_id: patch.provider_offer_id,
      provider_merchant_id: patch.provider_merchant_id,
    };
  }

  async findAll(options: CatalogueSyncOptions = {}) {
    // Never hold the integrity transaction open while paging a provider API.
    // The fetched array is commercial input only; persistence remains fenced
    // below and still cannot mutate Brand/Offer presentation or curation.
    const feed = await this.fetchInvolveCommercialFeed();
    const offers = feed.rows;
    const sweep: InvolveSweepOutcome = {
      verdict: null,
      swept: false,
      hidden: [],
    };
    // #5438: the capped programs whose currency the run kept, reported once
    // the run is saved.
    const heldCurrencies: HeldCapCurrency[] = [];
    const persistOptions = {
      feedComplete: feed.complete,
      sweep,
      keepPayoutCap: options.keepPayoutCap === true,
      heldCurrencies,
    };
    // #5466: on the transactional path the Manual fee flags wait for the
    // commit (`flagManualFeeAfterWrite`).
    const manualFeeFlags: ManualFeeFlagInput[] = [];
    const persisted = await this.categoryIntegrity.withNormalWrite({
      legacy: () =>
        this.persistInvolveCommercialData(offers, undefined, persistOptions),
      enforced: () =>
        this.categoryIntegrity.withIntegrityMutation((session) =>
          this.persistInvolveCommercialData(offers, session, {
            ...persistOptions,
            manualFeeFlags,
          }),
        ),
    });
    await this.appendManualFeeFlags(manualFeeFlags);
    await this.reportHeldCurrencies(heldCurrencies);
    // The audit trail, the baseline and the emails follow the write, so a
    // rolled-back sync never reports a hide it did not make.
    await this.finishCatalogueSweep(sweep, new Date());
    // Hop probes are HTTP. Keep them outside the integrity transaction.
    await this.hidePausedInvolveTrackingHops();
    return persisted;
  }

  /**
   * #3112 S1, after the sync is saved: record the run against the short-list
   * guard's baseline, audit each programme the run hid, and send the emails.
   * A refused run hid nothing; it is recorded beside the baseline (never as
   * the new one) and alerts the ops mailbox instead.
   */
  private async finishCatalogueSweep(
    sweep: InvolveSweepOutcome,
    now: Date,
  ): Promise<void> {
    const verdict = sweep.verdict;
    if (!verdict) return;
    if (isFeedRefused(verdict)) {
      this.logger.warn(
        `Involve catalogue sync hid nothing: short-list guard refused (${verdict.why}); ` +
          `list ${verdict.feedCount}, last good ${verdict.baselineCount ?? 'none'}, ` +
          `minimum ${verdict.minimumCount ?? 'n/a'}`,
      );
      await recordFeedVerdict(this.feedBaselines, 'involve', verdict, now);
      await dispatchCatalogueShortListAlert(this.opsAlerts, {
        source: 'involve',
        why: verdict.why,
        feedCount: verdict.feedCount,
        baselineCount: verdict.baselineCount,
        minimumCount: verdict.minimumCount,
        now,
      });
      return;
    }
    if (!sweep.swept) return;
    await recordFeedVerdict(this.feedBaselines, 'involve', verdict, now);
    if (sweep.hidden.length === 0) return;
    const actor = catalogueSyncActor('involve');
    await auditCatalogueVisibility(this.adminActivity, {
      kind: 'hidden',
      reason: 'partner_dropped',
      actor,
      rows: sweep.hidden,
      now,
    });
    const live = sweep.hidden.filter((row) => row.live === true);
    if (live.length === 0) return;
    this.logger.warn(
      `Involve catalogue sync hid ${live.length} live brand(s) the partner no longer lists`,
    );
    await dispatchCatalogueVisibilityAlert(this.opsAlerts, {
      kind: 'hidden',
      source: 'involve',
      programmeIds: live.map((row) => String(row._id)),
      names: live.map((row) => row.name),
      reason: 'partner_dropped',
      now,
    });
  }

  /**
   * #2885 — bring ONE Involve-approved brand into admin as a review draft,
   * without the catalogue-wide sync.
   *
   * Deliberately narrower than `persistInvolveCommercialData`:
   *  - no missing-from-feed sweep: with a one-row feed that sweep would mark
   *    every other Involve brand unavailable;
   *  - no identity relink: `relinkMissingInvolveTrackingIdentities` retargets a
   *    brand when its match is UNIQUE in the feed, and uniqueness in a one-row
   *    feed proves nothing about the real catalogue;
   *  - insert-only: an offer admin already holds (by `offer_id` or a relinked
   *    `provider_offer_id`) is returned untouched, so this can never overwrite
   *    an admin's approval, name, tracking link or rates.
   *
   * The insert writes the same fields as the monthly sync's
   * `buildManagedAffiliateSyncUpdate`, so the draft is born `pending_review` +
   * `disabled` with `cashback_allowed: null` (#3112), and still needs a name,
   * a "Partner allows cashback" answer, review and the Active switch before
   * customers see it. It sets no rates or caps of its own: commissions are the
   * partner feed's values. Every field rides in `$setOnInsert`, so a row that
   * appears between the lookup and the write is matched and left untouched.
   *
   * Involve's `/offers/all` is a list endpoint with no per-offer route (see
   * `findOfferByOfferId`), so the approved catalogue is read through the same
   * paged client and timeouts as the monthly sync and matched locally by
   * `offer_id`. The read is fresh rather than the 5-minute index cache, because
   * the admin is typically acting on an approval that happened minutes ago.
   * Nothing calls Involve unless an admin asks for this import.
   */
  async importOfferFromFeed(
    offerId: number,
  ): Promise<InvolveOfferImportResult> {
    if (!Number.isInteger(offerId) || offerId <= 0) {
      throw new BadRequestException(
        'Enter the Involve offer ID as a whole number, for example 5116.',
      );
    }

    const existing = await this.findImportedInvolveOffer(offerId);
    if (existing) {
      return { outcome: 'already_in_admin', offer: existing };
    }

    let rows: Record<string, unknown>[];
    try {
      rows = await this.fetchInvolveCommercialOffers();
    } catch (error) {
      console.error(
        '[involve] single-offer import could not read the catalogue:',
        error instanceof Error ? error.message : error,
      );
      throw new ServiceUnavailableException(
        'Could not reach Involve to look up this brand. Nothing was saved. Please try again in a few minutes.',
      );
    }

    const row = rows.find(
      (candidate) => Number(candidate?.offer_id) === offerId,
    );
    if (!row) {
      throw new NotFoundException(
        `Involve does not list offer ${offerId} for our account. Check the offer ID in Involve, and that Involve has approved our application and the offer is active. Nothing was saved.`,
      );
    }

    const update = buildManagedAffiliateSyncUpdate(
      'involve',
      row,
      new Date(),
      resolveConfiguredSyncMarket(process.env.INVOLVE_MARKET),
    );
    if (!update) {
      throw new UnprocessableEntityException(
        `Involve returned offer ${offerId} without a usable merchant ID, so it cannot be imported. Nothing was saved.`,
      );
    }

    // Insert-only: `$set` is folded into `$setOnInsert`, so an upsert that
    // matches a row created since the lookup above changes nothing on it.
    const insertOnly = mongoose.trusted({
      $setOnInsert: { ...update.$setOnInsert, ...update.$set },
    });
    const insert = (session?: import('mongoose').ClientSession) =>
      this.offerModel.updateOne(
        {
          source: mongoose.trusted({ $in: ['involve', null] }),
          offer_id: offerId,
        },
        insertOnly,
        { upsert: true, ...(session ? { session } : {}) },
      );
    let inserted: boolean;
    try {
      const result = await this.categoryIntegrity.withNormalWrite({
        legacy: () => insert(),
        enforced: () =>
          this.categoryIntegrity.withIntegrityMutation((session) =>
            insert(session),
          ),
      });
      inserted = (result?.upsertedCount ?? 0) > 0;
    } catch (error) {
      // Two admins importing the same offer: the unique (source, offer_id)
      // index lets exactly one insert win. The loser reports the winner's row.
      if ((error as { code?: unknown })?.code === 11000) {
        const winner = await this.findImportedInvolveOffer(offerId);
        if (winner) return { outcome: 'already_in_admin', offer: winner };
      }
      throw error;
    }

    const created = await this.findImportedInvolveOffer(offerId);
    if (!created) {
      throw new ServiceUnavailableException(
        `Offer ${offerId} was sent to the database but could not be read back. Refresh the Brands list before trying again.`,
      );
    }
    return {
      outcome: inserted ? 'imported' : 'already_in_admin',
      offer: created,
    };
  }

  private async findImportedInvolveOffer(
    offerId: number,
  ): Promise<InvolveOfferImportResult['offer'] | null> {
    const row = await this.offerModel
      .findOne(
        {
          source: mongoose.trusted({ $in: ['involve', null] }),
          $or: [{ offer_id: offerId }, { provider_offer_id: offerId }],
        },
        {
          _id: 1,
          offer_id: 1,
          status: 1,
          offer_name_display: 1,
          offer_name: 1,
          partner_display_name: 1,
        },
      )
      .lean<{
        _id: Types.ObjectId;
        offer_id?: number;
        status?: string | null;
        offer_name_display?: string;
        offer_name?: string;
        partner_display_name?: string;
      }>();
    if (!row) return null;
    const name =
      [row.offer_name_display, row.offer_name, row.partner_display_name]
        .map((value) => (typeof value === 'string' ? value.trim() : ''))
        .find(Boolean) ?? null;
    return {
      _id: String(row._id),
      offer_id: Number(row.offer_id ?? offerId),
      status: row.status ?? null,
      name,
    };
  }

  /**
   * Fetch every provider page before a transaction starts. The rows are only
   * used by the commercial-field allowlist in persistInvolveCommercialData.
   */
  async fetchInvolveCommercialOffers(): Promise<Record<string, unknown>[]> {
    return (await this.fetchInvolveCommercialFeed()).rows;
  }

  /**
   * The paged catalogue read, saying whether it reached the last page.
   * `complete: false` means the read stopped at `OFFER_INDEX_MAX_PAGES` with
   * the partner still reporting more, so the list is known to be short and
   * the #3112 S1 guard must not hide anything missing from it.
   */
  private async fetchInvolveCommercialFeed(): Promise<{
    rows: Record<string, unknown>[];
    complete: boolean;
  }> {
    const res = await this.getOfferAll();
    let allOffers = res.data.data;
    let currentPage = 1;
    while (
      res.data.nextPage &&
      currentPage < InvolveService.OFFER_INDEX_MAX_PAGES
    ) {
      currentPage++;
      const nextOffers = await this.getOfferAll({ page: currentPage });
      allOffers = allOffers.concat(nextOffers.data.data);
      res.data.nextPage = nextOffers.data.nextPage;
    }
    if (res.data.nextPage) {
      // Stop rather than page forever. Returning the truncated set keeps the
      // read settling, which is what releases the coalescing guard; a silent
      // infinite loop here would wedge every later caller.
      console.error(
        `[involve] catalogue paging hit OFFER_INDEX_MAX_PAGES=${InvolveService.OFFER_INDEX_MAX_PAGES}; ` +
          `returning ${Array.isArray(allOffers) ? allOffers.length : 0} offers, provider still reports more`,
      );
    }
    return {
      rows: Array.isArray(allOffers)
        ? (allOffers as Record<string, unknown>[])
        : [],
      complete: !res.data.nextPage,
    };
  }

  /**
   * Delta commercial sync via Involve v2 `POST /offers/last-updated-range`
   * (`YYYY-MM-DD HH:MM:SS`). Pulls only offers whose `datetime_updated` falls
   * within the window and refreshes their commercial fields without marking
   * unreturned catalog offers as unavailable.
   */
  async syncRecentlyUpdatedOffers(windowHours = 24) {
    const endDate = new Date();
    const startDate = new Date(endDate.getTime() - windowHours * 3600 * 1000);
    const formatTimestamp = (d: Date) =>
      d.toISOString().replace('T', ' ').slice(0, 19);
    const start_date = formatTimestamp(startDate);
    const end_date = formatTimestamp(endDate);

    const first = await this.getOffersLastUpdatedRange({
      start_date,
      end_date,
      page: 1,
      limit: 100,
    });
    let deltaOffers: Record<string, unknown>[] = Array.isArray(
      first?.data?.data,
    )
      ? first.data.data
      : [];
    let currentPage = 1;
    let nextPage = first?.data?.nextPage;
    while (nextPage && currentPage < InvolveService.OFFER_INDEX_MAX_PAGES) {
      currentPage++;
      const next = await this.getOffersLastUpdatedRange({
        start_date,
        end_date,
        page: currentPage,
        limit: 100,
      });
      if (Array.isArray(next?.data?.data)) {
        deltaOffers = deltaOffers.concat(next.data.data);
      }
      nextPage = next?.data?.nextPage;
    }
    if (deltaOffers.length === 0) {
      return [];
    }
    // #5466: as `findAll`, the Manual fee flags follow the commit.
    const manualFeeFlags: ManualFeeFlagInput[] = [];
    // #5438: as `findAll`, the held currencies follow the write.
    const heldCurrencies: HeldCapCurrency[] = [];
    const persisted = await this.categoryIntegrity.withNormalWrite({
      legacy: () =>
        this.persistInvolveCommercialData(deltaOffers, undefined, {
          markMissingUnavailable: false,
          heldCurrencies,
        }),
      enforced: () =>
        this.categoryIntegrity.withIntegrityMutation((session) =>
          this.persistInvolveCommercialData(deltaOffers, session, {
            markMissingUnavailable: false,
            manualFeeFlags,
            heldCurrencies,
          }),
        ),
    });
    await this.appendManualFeeFlags(manualFeeFlags);
    await this.reportHeldCurrencies(heldCurrencies);
    return persisted;
  }

  /**
   * #4969: after a partner write, a new partner rate above a Manual
   * program's typed rate is flagged for ops. #5466: inside a transaction
   * (`deferred` given) the flag waits for the commit, as finishCatalogueSweep's
   * audit does: a `withTransaction` retry runs the writes again, and an
   * aborted run saved nothing, so a flag appended inside would come twice or
   * name a change that was never made. Only a write that can flag is kept
   * (`mayFlagManualMemberRate`). Without a transaction the write is already
   * saved, so its flag is appended at once.
   */
  private async flagManualFeeAfterWrite(
    deferred: ManualFeeFlagInput[] | undefined,
    input: ManualFeeFlagInput,
  ): Promise<void> {
    if (!deferred) {
      await flagManualMemberRateAfterPartnerSync(this.adminActivity, input);
      return;
    }
    if (mayFlagManualMemberRate(input)) deferred.push(input);
  }

  /**
   * #5438: after the run is saved, the record and the ops email for each
   * capped program whose currency the run kept (or, in dry-run, would keep).
   * Best effort; never throws.
   */
  private async reportHeldCurrencies(
    held: readonly HeldCapCurrency[],
  ): Promise<void> {
    await reportHeldCapCurrencies(this.adminActivity, this.opsAlerts, {
      source: 'involve',
      actor: catalogueSyncActor('involve'),
      held,
      now: new Date(),
      // #5438 slice 3: marks each record reported once it is out.
      offers: this.offerModel as never,
    });
  }

  /**
   * #5466: the Manual fee flags a committed transaction kept, in write order.
   * Each is best effort and never throws (`flagManualMemberRateAfterPartnerSync`).
   */
  private async appendManualFeeFlags(
    flags: readonly ManualFeeFlagInput[],
  ): Promise<void> {
    for (const input of flags) {
      await flagManualMemberRateAfterPartnerSync(this.adminActivity, input);
    }
  }

  /**
   * The catalogue feed is commercial data only. It cannot replace authored
   * Brand/Offer presentation, category routing, curation, or R2 media.
   */
  private async persistInvolveCommercialData(
    offers: readonly Record<string, unknown>[],
    session?: import('mongoose').ClientSession,
    options?: {
      markMissingUnavailable?: boolean;
      /** #3112 S1: false when the read stopped before the last page. */
      feedComplete?: boolean;
      /** #3112 S1: filled with what the missing-from-feed sweep did. */
      sweep?: InvolveSweepOutcome;
      /** #3112 S3: keep each stored programme's `max_cap`. */
      keepPayoutCap?: boolean;
      /**
       * #5466: on the transactional path, where the Manual fee flags wait
       * until the transaction commits (`flagManualFeeAfterWrite`). Absent on
       * the legacy path, which has no transaction: each write is saved as it
       * is made, so its flag is appended right after it.
       */
      manualFeeFlags?: ManualFeeFlagInput[];
      /**
       * #5438: filled with each capped program whose currency this run kept
       * (or would keep), reported once the run is saved.
       */
      heldCurrencies?: HeldCapCurrency[];
    },
  ) {
    const now = new Date();
    // A transaction may run this callback again: start from a clean outcome.
    if (options?.sweep) {
      options.sweep.verdict = null;
      options.sweep.swept = false;
      options.sweep.hidden = [];
    }
    if (options?.manualFeeFlags) options.manualFeeFlags.length = 0;
    if (options?.heldCurrencies) options.heldCurrencies.length = 0;
    // #5438: read once per run, so the whole run is off, dry-run or on.
    const guardMode = capCurrencyGuardMode();
    const heldCurrencies = options?.heldCurrencies ?? [];
    const market = resolveConfiguredSyncMarket(process.env.INVOLVE_MARKET);
    const feedRows: InvolveTrackingFeedRow[] = [];
    for (const mapped of offers) {
      const offerId = Number(mapped.offer_id);
      if (!Number.isFinite(offerId) || offerId <= 0) continue;
      feedRows.push(mapped);
    }

    const catalog = await this.offerModel
      .find({
        source: mongoose.trusted({ $in: ['involve', null] }),
        disabled: mongoose.trusted({ $ne: true }),
        status: mongoose.trusted({ $nin: ['pending_review', 'rejected'] }),
      })
      .select(
        'offer_id merchant_id offer_name preview_url tracking_link provider_offer_id provider_merchant_id partner_availability',
      )
      .lean<
        Array<{
          _id: Types.ObjectId;
          offer_id?: number;
          merchant_id?: number;
          offer_name?: string;
          preview_url?: string;
          tracking_link?: string;
          provider_offer_id?: number;
          provider_merchant_id?: number;
          partner_availability?: string;
        }>
      >();

    const claimedFeedOfferIds = await relinkMissingInvolveTrackingIdentities(
      this.offerModel,
      catalog,
      feedRows,
      now,
      session,
      // A sync never revives a hidden row. The relink still repairs the link and
      // claims the id, but leaves availability alone.
      async () => false,
    );

    const ids: number[] = [];
    const writeOptions = session ? { session } : {};
    const syncActor = catalogueSyncActor('involve');
    const commercialSelect = [
      ...new Set([
        '_id',
        'brand_id',
        'offer_name',
        'offer_name_display',
        'currency',
        'source',
        'offer_id',
        ...PARTNER_SYNC_COMMERCIAL_AUDIT_FIELDS,
        // #4969: the mode and typed rates the Manual fee flag reads.
        ...PROGRAM_FEE_FLAG_FIELDS,
        // #5438: the currency and both caps the currency guard reads.
        ...CAP_CURRENCY_GUARD_FIELDS,
      ]),
    ].join(' ');
    // #4969: Fee Structure's fee for the Manual fee flag, once per run, and
    // only while PROGRAM_MANUAL_FEE_ENABLED=1.
    const manualFeePercent = await manualFeeFlagPercent(this.feeRateModel);
    for (const mapped of feedRows) {
      const offerId = Number(mapped.offer_id);
      const built = buildManagedAffiliateSyncUpdate(
        'involve',
        mapped,
        now,
        market,
      );
      if (!built) continue;
      const update = options?.keepPayoutCap
        ? keepStoredPayoutCap(built)
        : built;
      ids.push(offerId);
      if (claimedFeedOfferIds.has(offerId)) {
        // Brand already exists; refresh commercial fields on that card only.
        const claimedFilter: Record<string, unknown> = {
          source: mongoose.trusted({ $in: ['involve', null] }),
          $or: [{ offer_id: offerId }, { provider_offer_id: offerId }],
        };
        const claimedQuery = this.offerModel
          .findOne(claimedFilter)
          .select(commercialSelect);
        if (session) claimedQuery.session(session);
        const beforeClaimed = (await claimedQuery
          .lean()
          .exec()) as unknown as Record<string, unknown> | null;
        // #5438: a capped program keeps its currency (cap-currency-guard.ts).
        const claimedCurrency = planCapCurrencyWrite(
          guardMode,
          beforeClaimed,
          update.$set,
        );
        // The write takes the row the guard read: the either-id filter can
        // match two rows, and the guard decided for this one.
        await this.offerModel.updateOne(
          beforeClaimed?._id == null
            ? claimedFilter
            : { ...claimedFilter, _id: beforeClaimed._id },
          { $set: claimedCurrency.$set },
          writeOptions,
        );
        const claimedPatch = {
          ...claimedCurrency.$set,
          ...(await settleCapCurrency(
            this.offerModel,
            claimedCurrency,
            beforeClaimed,
            heldCurrencies,
            session,
          )),
        };
        // #3982: best-effort partner sync rate/cap history; never fails the sync.
        await auditPartnerSyncCommercialChange(this.adminActivity, {
          actor: syncActor,
          before: beforeClaimed,
          afterPatch: claimedPatch,
          now,
        });
        // #4969: a new partner rate above a Manual rate is flagged for ops.
        await this.flagManualFeeAfterWrite(options?.manualFeeFlags, {
          actor: syncActor,
          before: beforeClaimed,
          afterPatch: claimedPatch,
          feePercent: manualFeePercent,
          now,
        });
        continue;
      }
      // #3884: a NEW programme enters by the partner's own terms
      // (programme-intake-rules.ts). Off, or a programme already stored:
      // exactly as before. A skipped insert still refreshes a stored row.
      const intake = involveProgrammeIntake(mapped);
      const refreshFilter: Record<string, unknown> = {
        source: mongoose.trusted({ $in: ['involve', null] }),
        offer_id: offerId,
      };
      const refreshQuery = this.offerModel
        .findOne(refreshFilter)
        .select(commercialSelect);
      if (session) refreshQuery.session(session);
      const beforeRefresh = (await refreshQuery
        .lean()
        .exec()) as unknown as Record<string, unknown> | null;
      // #5438: a capped program keeps its currency (cap-currency-guard.ts).
      const refreshCurrency = planCapCurrencyWrite(
        guardMode,
        beforeRefresh,
        update.$set,
      );
      const intakeUpdate = withIntakeAnswer(
        withCapCurrencyPlan(update, refreshCurrency),
        intake,
      );
      const written = await this.offerModel.updateOne(
        refreshFilter,
        intakeUpdate,
        { upsert: intake.insert, ...writeOptions },
      );
      // #3982: refresh of a stored programme — record commercial before/after.
      if (beforeRefresh && written.upsertedId == null) {
        const refreshPatch = {
          ...(intakeUpdate.$set ?? {}),
          ...(await settleCapCurrency(
            this.offerModel,
            refreshCurrency,
            beforeRefresh,
            heldCurrencies,
            session,
          )),
        };
        await auditPartnerSyncCommercialChange(this.adminActivity, {
          actor: syncActor,
          before: beforeRefresh,
          afterPatch: refreshPatch,
          now,
        });
        // #4969: a new partner rate above a Manual rate is flagged for ops.
        await this.flagManualFeeAfterWrite(options?.manualFeeFlags, {
          actor: syncActor,
          before: beforeRefresh,
          afterPatch: refreshPatch,
          feePercent: manualFeePercent,
          now,
        });
      }
      // #3884: an answer the sync seeded on a NEW programme gets a system row,
      // so admin can tell it from a person's answer. On the transactional path
      // the row takes the insert's session; the legacy path has none, so there
      // the row is not atomic with the insert. A refresh matches a stored row
      // (no upsertedId).
      if (
        intake.insert &&
        intake.cashbackAllowed !== null &&
        written.upsertedId != null
      ) {
        const actor = catalogueSyncActor('involve');
        // #4419: the market this insert seeded (seedInsertCountries), so an admin
        // scoped to a country sees the row. A global row has no market key.
        const seededMarket = intakeUpdate.$setOnInsert.countries_iso;
        await this.adminActivity?.appendRequired(
          {
            occurred_at: now,
            actor_type: 'system',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'offer.cashback_allowed.updated',
            entity_type: 'offer',
            entity_id: String(written.upsertedId),
            summary: `Set "Partner allows cashback" to ${intake.cashbackAllowed ? 'Yes' : 'No'} from the partner terms`,
            metadata: {
              cashback_allowed_before: null,
              cashback_allowed: intake.cashbackAllowed,
              ...(Array.isArray(seededMarket) && seededMarket.length > 0
                ? { market: seededMarket }
                : {}),
            },
          },
          session,
        );
      }
    }
    if (options?.markMissingUnavailable !== false) {
      // #3112 S1: "refuse to hide anything when the list is under ~80% of the
      // last good run; alert instead." The alert and the baseline write follow
      // the sync's own write (finishCatalogueSweep).
      const baseline = await readFeedBaseline(this.feedBaselines, 'involve');
      const verdict = shortListVerdict({
        feedCount: new Set(ids).size,
        feedComplete: options?.feedComplete !== false,
        baselineCount: baseline.count,
        baselineUnavailable: baseline.unavailable,
      });
      if (options?.sweep) options.sweep.verdict = verdict;
      if (ids.length > 0 && verdict.hide) {
        const hidden = await hideProgrammesMissingFromFeed({
          offerModel: this.offerModel,
          filter: missingFromFeedUnavailableFilter(ids),
          patch: unavailableAffiliateSyncPatch(now),
          actor: catalogueSyncActor('involve'),
          now,
          session,
        });
        if (options?.sweep) {
          options.sweep.swept = true;
          options.sweep.hidden = hidden;
        }
      }
    }
    return offers;
  }

  /**
   * Involve can still list a campaign while the tracking hop is a pause
   * interstitial. Mark those catalog cards unavailable so Shop Now cannot
   * send a member there. Never unhides: a sync no longer revives a hidden row,
   * and `CatalogueAutoReturnService` is the automatic way back.
   */
  private async hidePausedInvolveTrackingHops() {
    if (!isTrackingLivenessProbesEnabled()) return;
    const rows = await this.offerModel
      .find({
        source: mongoose.trusted({ $in: ['involve', null] }),
        tracking_link: mongoose.trusted({ $type: 'string' }),
        ...ACTIVE_OFFER_FILTER,
      })
      .select('_id offer_id offer_name offer_name_display tracking_link')
      .lean<
        Array<{
          _id: Types.ObjectId;
          offer_id?: number;
          offer_name?: string;
          offer_name_display?: string;
          tracking_link?: string;
        }>
      >();

    let hidden = 0;
    const hiddenNames: string[] = [];
    const actor = {
      type: 'system' as const,
      id: 'cron:offer-sync',
      label: 'monthly-findAll',
    };
    await mapPool(rows, TRACKING_HOP_PROBE_CONCURRENCY, async (row) => {
      const url = safeTrackingUrlOrNull(row.tracking_link);
      if (!url) return;
      const observation = await probeInvolveTrackingHop(url);
      const name = String(
        row.offer_name_display || row.offer_name || row.offer_id,
      );
      const persist = await persistHopObservationAndMaybeHide({
        offerModel: this.offerModel,
        offerId: row._id,
        observation,
        actor,
        activity: this.adminActivity,
        label: name,
      });
      if (persist.hidden) {
        hidden += 1;
        hiddenNames.push(name);
      }
    });
    if (hidden > 0) {
      this.logger.warn(
        `Involve tracking hop paused; hid ${hidden} catalog brand(s)`,
      );
      const utcDate = new Date().toISOString().slice(0, 10);
      await dispatchTrackingHopHiddenAlert(this.opsAlerts, {
        count: hidden,
        names: hiddenNames,
        reference: `monthly-findAll:${utcDate}`,
      });
    }
  }

  async getCategoryList() {
    const categoriesAll = await this.offerModel
      .find({})
      .select('categories')
      .exec();
    const uniqueCategories = new Set();
    categoriesAll.forEach((offer) => {
      if (offer.categories) {
        const categoriesArray = offer.categories;
        uniqueCategories.add(categoriesArray);
      }
    });
    return Array.from(uniqueCategories);
  }

  async checkOfferDuplicate() {
    const duplicateOffers = await this.offerModel.aggregate([
      { $group: { _id: '$offer_id', count: mongoose.trusted({ $sum: 1 }) } },
      { $match: { count: mongoose.trusted({ $gt: 1 }) } },
      { $sort: { count: -1 } },
    ]);
    return duplicateOffers;
  }

  update(id: number, updateInvolveDto: UpdateInvolveDto) {
    this.logger.debug(`updateInvolveDto: ${JSON.stringify(updateInvolveDto)}`);

    return `This action updates a #${id} involve`;
  }

  remove(id: number) {
    return `This action removes a #${id} involve`;
  }
  async getConversion(
    offer_id: string,
    payload: RequestGetConversion,
    id: string,
    allowAuthRetry = true,
  ) {
    if (!isValidObjectId(id)) {
      throw new NotFoundException('User not found');
    }
    const user = await this.userModel.findOne({ _id: new Types.ObjectId(id) });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    const id_user = user._id.toString();
    let token = await this.cacheManager.get('access_token_involve');
    if (!token) {
      await this.signIn();
      token = await this.cacheManager.get('access_token_involve');
    }
    try {
      const res = await axios.post(
        `${this.endpoint}/conversions/all`,
        {
          page: payload.page || 1,
          limit: payload.limit || 100,
          filters: {
            offer_id: Number(offer_id),
          },
        },
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
          timeout: PROVIDER_TIMEOUT_MS,
        },
      );
      const dt = res.data?.data?.data?.filter((item) =>
        item.aff_sub1?.includes(`user_id:${id_user}`),
      );
      const obj = {
        ...res.data,
        data: {
          ...res.data.data,
          count: dt.length,
          data: dt,
        },
      };
      return obj;
    } catch (error: any) {
      console.error(
        'Error get conversion:',
        error.response?.data || error.message,
      );
      if (isRetriableInvolveAuthError(error) && allowAuthRetry) {
        await this.signIn();
        return this.getConversion(offer_id, payload, id, false);
      }
      throw new Error(error.message || 'Failed to get conversion');
    }
    // return this.deeplinkModel.countDocuments({ offer_id: Number(offer_id) });
  }

  async getConversionAll(
    payload: RequestGetConversion,
    filter: any = null,
    allowAuthRetry = true,
  ) {
    let token = await this.cacheManager.get('access_token_involve');
    if (!token) {
      await this.signIn();
      token = await this.cacheManager.get('access_token_involve');
    }
    try {
      const filters = {
        page: payload.page || 1,
        limit: payload.limit || 100,
      };
      if (filter) {
        filters['filters'] = filter;
      }
      const res = await axios.post(
        `${this.endpoint}/conversions/all`,
        {
          ...filters,
          // filters: {
          //   offer_id: Number(offer_id),
          // },
        },
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
          timeout: PROVIDER_TIMEOUT_MS,
        },
      );
      return res.data;
    } catch (error: any) {
      const upstreamStatus = Number(
        error?.response?.data?.status_code ?? error?.response?.status,
      );
      if (isRetriableInvolveAuthError(error) && allowAuthRetry) {
        await this.signIn();
        return this.getConversionAll(payload, filter, false);
      }
      const retryAfterMs =
        upstreamStatus === 429
          ? parseRetryAfterMs(error?.response?.headers?.['retry-after'])
          : undefined;
      const code =
        upstreamStatus === 429
          ? 'INVOLVE_CONVERSION_SYNC_RATE_LIMITED'
          : upstreamStatus === 401
            ? 'INVOLVE_CONVERSION_SYNC_AUTH_FAILED'
            : 'INVOLVE_CONVERSION_SYNC_UPSTREAM_FAILED';
      this.logger.warn(
        `involve_conversion_sync_failed code=${code} status=${
          Number.isFinite(upstreamStatus) ? upstreamStatus : 'unknown'
        }`,
      );
      throw new InvolveConversionSyncError({
        code,
        ...(Number.isFinite(upstreamStatus)
          ? { statusCode: upstreamStatus }
          : {}),
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      });
    }
  }

  async getConversionRange(
    payload: RequestGetConversion,
    range: { start_date: string; end_date: string },
    filters: any = null,
    allowAuthRetry = true,
  ) {
    let token = await this.cacheManager.get('access_token_involve');
    if (!token) {
      await this.signIn();
      token = await this.cacheManager.get('access_token_involve');
    }
    try {
      const page = {
        page: payload.page?.toString() || '1',
        limit: payload.limit?.toString() || '100',
      };

      const res = await axios.post(
        `${this.endpoint}/conversions/range`,
        {
          ...page,
          ...range,
          filters: { ...filters },
        },
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
          timeout: PROVIDER_TIMEOUT_MS,
        },
      );
      return res.data;
    } catch (error: any) {
      console.error(
        'Error get conversion:',
        error.response?.data || error.message,
      );
      if (isRetriableInvolveAuthError(error) && allowAuthRetry) {
        await this.signIn();
        return this.getConversionRange(payload, range, filters, false);
      }
      throw new Error(error.message || 'Failed to get conversion');
    }
  }

  /**
   * Involve Publisher API v2 `POST /conversions/data-range`: accepts
   * second-precision timestamps (`YYYY-MM-DD HH:MM:SS`) for sub-day overlapping
   * incremental sync windows.
   */
  async getConversionDataRange(
    payload: RequestGetConversion,
    range: { start_date: string; end_date: string },
    filters: any = null,
    allowAuthRetry = true,
  ) {
    let token = await this.cacheManager.get('access_token_involve');
    if (!token) {
      await this.signIn();
      token = await this.cacheManager.get('access_token_involve');
    }
    try {
      const page = {
        page: payload.page?.toString() || '1',
        limit: payload.limit?.toString() || '100',
      };

      const res = await axios.post(
        `${this.endpoint}/conversions/data-range`,
        {
          ...page,
          ...range,
          filters: { ...filters },
        },
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
          timeout: PROVIDER_TIMEOUT_MS,
        },
      );
      return res.data;
    } catch (error: any) {
      console.error(
        'Error get conversion data-range:',
        error.response?.data || error.message,
      );
      if (isRetriableInvolveAuthError(error) && allowAuthRetry) {
        await this.signIn();
        return this.getConversionDataRange(payload, range, filters, false);
      }
      throw new Error(error.message || 'Failed to get conversion data-range');
    }
  }

  async getConversationAllPage(payload: RequestGetConversion, id: string) {
    // const conversions = await this.getConversionAll({
    //   page: payload.page || '1',
    //   limit: payload.limit || '10',
    // });

    // let allConversions = conversions.data.data;
    // let currentPage = 1;

    // while (conversions.data.nextPage) {
    //   currentPage++;
    //   const nextConversions = await this.getConversionAll({
    //     page: currentPage.toString(),
    //     limit: payload.limit || '10',
    //   });
    //   allConversions = allConversions.concat(nextConversions.data.data);
    //   conversions.data.nextPage = nextConversions.data.nextPage;
    // }
    // old version
    if (payload && 'data' in payload && payload.data) {
      payload = payload.data as RequestGetConversion;
    }
    if (!isValidObjectId(id)) {
      throw new NotFoundException('User not found');
    }
    const user = await this.userModel.findOne({ _id: new Types.ObjectId(id) });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    const fee = await this.feeRateModel.findOne().exec();
    if (!fee) {
      throw new HttpException({ message: 'Fee rate not found' }, 400);
    }
    // #998: same disclosure cutoff as checkWithdraw / listCheckWithdrawNew
    // (F7 lockstep) — pre-cutoff conversions are fee-only, no Max cap.
    const maxCapEnforceFrom = resolveMaxCapEnforceFrom(
      process.env.MAX_CAP_ENFORCE_FROM,
    );
    // #3107 D3: the cut-over the member's words read. Unset, blank or
    // invalid is off: no order waits for the partner's payment.
    const paidOnlyFrom = resolvePaidOnlyWithdrawFrom();
    // const allConversions = await this.conversionModel
    //   .find({
    //     aff_sub1: { $regex: `user_id:${id}` },
    //   })
    //   .sort({ datetime_conversion: -1 })
    //   .lean();
    const allConversions = await this.conversionModel
      .aggregate([
        {
          $match: buildUserConversionScopeFilter(user._id),
        },
        {
          // #3095, #3107: the stored facts the member's word reads, taken
          // before the next stage rewrites conversion_status (a legacy
          // `paid` row counts as partner-paid only while it still reads
          // `paid`). Removed from every row below, so no fact reaches a
          // response.
          $addFields: {
            member_hold: {
              ...memberHoldFactsProjection(),
              original_conversion_status: '$raw.original_conversion_status',
            },
            ...(paidOnlyFrom
              ? { member_paid_only: memberPaidOnlyFactsProjection() }
              : {}),
          },
        },
        {
          // Canonicalise conversion_status ONCE, up front: lowercased, and
          // `paid` folded into `approved`. Every downstream stage and every
          // `=== 'approved'` filter below then sees a single vocabulary.
          //
          // Without this a legacy `paid` row is excluded from the approved
          // totals AND rendered to the member with a "Paid" label while
          // contributing 0 to their balance. Also closes the casing gap.
          $addFields: {
            conversion_status: mongoose.trusted({
              $let: {
                vars: {
                  // Missing status stays EMPTY, never 'pending'. This is a read
                  // path: defaulting here would push status-less legacy rows
                  // into the `=== 'pending'` filters below and inflate the
                  // pending USD/THB totals with money of unknown state. Empty
                  // matches neither the approved nor the pending filter, which
                  // is the pre-existing behaviour for those rows.
                  // Mirrors canonicalConversionStatus: TRIM then lowercase.
                  // Without $trim a padded legacy value like '  PAID  ' lowers
                  // to '  paid  ', fails the fold below, and drops out of the
                  // approved USD/THB totals this endpoint returns.
                  lowered: {
                    $toLower: {
                      $trim: { input: { $ifNull: ['$conversion_status', ''] } },
                    },
                  },
                },
                in: {
                  $cond: [
                    { $eq: ['$$lowered', 'paid'] },
                    'approved',
                    '$$lowered',
                  ],
                },
              },
            }),
          },
        },
        {
          // Source-constrained lookup: offer_id is only unique WITHIN a source
          // (Involve vs Optimise/Accesstrade can share a numeric offer_id). A
          // naive localField/foreignField join would match both and $unwind
          // would double-count the conversion's payout. Pin offer.source to the
          // CONVERSION's own source ($ifNull -> 'involve' for legacy rows that
          // predate the schema field) so each conversion joins only its own
          // network's offer. For Involve-only data $$src === 'involve', i.e.
          // byte-identical to the previous hardcoded literal.
          $lookup: {
            from: 'offers',
            let: buildConversionOfferLookupVariables(),
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: [{ $ifNull: ['$source', 'involve'] }, '$$src'] },
                      { $eq: ['$offer_id', '$$oid'] },
                    ],
                  },
                },
              },
              { $limit: 1 },
            ],
            as: 'offer',
          },
        },
        { $unwind: { path: '$offer', preserveNullAndEmptyArrays: true } },
        // #2848: the wallet's own payoutNew rule, so a member's purchase list
        // shows what the wallet pays — including referral bonuses and
        // quest-synthetic rewards, which are paid in full. Legacy `paid` rows
        // fold into the approved totals and are pre-cutoff by construction.
        ...buildConversionPayoutStages({
          feeSystemPercent: fee.system,
          feeMaxCap: fee.max_cap,
          maxCapEnforceFrom,
        }),
        {
          $project: {
            conversion_id: 1,
            adv_sub1: 1,
            adv_sub2: 1,
            adv_sub3: 1,
            adv_sub4: 1,
            adv_sub5: 1,
            aff_sub1: 1,
            aff_sub2: 1,
            aff_sub3: 1,
            aff_sub4: 1,
            aff_sub5: 1,
            affiliate_remarks: 1,
            // #3131 — the stored type; the member fields are built below.
            rejection_reason_type: 1,
            base_payout: 1,
            bonus_payout: 1,
            conversion_status: 1,
            currency: 1,
            datetime_conversion: 1,
            merchant_id: 1,
            offer_id: 1,
            offer_name: 1,
            // #3131 — the admin display name, for the shop in the notice.
            offer_name_display: mongoose.trusted({
              $ifNull: [
                '$offer.offer_name_display',
                { $ifNull: ['$offer.offer_name', null] },
              ],
            }),
            payout: 1,
            sale_amount: 1,
            add_point: 1,
            payoutNew: 1,
            catalog_policy_resolved: 1,
            _id: 1,
            // #3095, #3107: the facts added above, removed in the loop below.
            member_hold: 1,
            ...(paidOnlyFrom ? { member_paid_only: 1 } : {}),
          },
        },
        // {
        //   $group: {
        //     _id: {
        //       merchant_id: '$merchant_id',
        //       offer_name: '$offer.offer_name',
        //     },
        //     count: { $sum: 1 },
        //     totalPayout: { $sum: '$payoutNew' },
        //   },
        // },
        {
          $sort: { datetime_conversion: -1 },
        },
      ])
      .exec();
    // #3131 — the same server-decided rejection fields as list-check, from
    // the stored status. This route is member-only, so a typed rejected
    // order also loses the partner's own note in the rows it returns.
    // #3095, #3107: then each row is sent as pending, approved or rejected
    // (`memberConversionStatusWord`), so the totals below follow the
    // member's words. Amounts are not read or changed here.
    for (const item of allConversions) {
      // The facts never leave this loop.
      const holdFacts = item.member_hold;
      const paidOnlyFacts = item.member_paid_only;
      delete item.member_hold;
      delete item.member_paid_only;
      Object.assign(item, resolveMemberRejectionFields(item));
      const word = memberConversionStatusWord(
        {
          conversion_status: item.conversion_status,
          original_conversion_status: holdFacts?.original_conversion_status,
        },
        holdFacts,
        paidOnlyFacts,
        paidOnlyFrom,
      );
      if (word !== item.conversion_status) item.conversion_status = word;
    }
    const memberConversions = withoutPartnerRejectionNotes(allConversions);
    // const fee = await this.feeRateModel.findOne().exec();

    // const conversationByUser = [];
    // for (const conversion of allConversions) {
    //   // const payout =
    //   //   conversion.offer_name === 'reward_conversion_quest'
    //   //     ? conversion.payout
    //   //     : conversion.payout >= fee.max_cap
    //   //       ? fee.max_cap
    //   //       : conversion.payout;
    //   // @TODO ลบ feePercent ออก 30%

    //   const payout = conversion.payoutNew || 0;
    //   conversationByUser.push({ ...conversion, payout: payout });
    // }
    const totalUSDApproved = await allConversions
      ?.filter((ele) => ele.conversion_status === 'approved')
      ?.reduce(async (accPromise, item) => {
        const acc = await accPromise;
        // const payout =
        //   Number(item.payout || 0) >= fee.max_cap
        //     ? Number(fee.max_cap)
        //     : Number(item.payout || 0);
        const payout = item.payoutNew || 0;
        if (item.currency === 'USD') {
          return acc + payout;
        } else {
          // For non-USD currencies, you'll need to handle conversion separately
          // This assumes you have the USD equivalent stored or calculated elsewhere
          const { usdAmount } = await convertToUSD(item.currency, payout);
          if (usdAmount) {
            return acc + usdAmount;
          } else {
            return acc;
          }
          // return acc + Number(item.payout_amount);
        }
      }, 0);

    const totalUSDPending = await allConversions
      ?.filter((ele) => ele.conversion_status === 'pending')
      .reduce(async (accPromise, item) => {
        const acc = await accPromise;
        // const payout =
        //   Number(item.payout || 0) >= fee.max_cap
        //     ? Number(fee.max_cap)
        //     : Number(item.payout || 0);
        const payout = item.payoutNew || 0;
        if (item.currency === 'USD') {
          return acc + payout;
        } else {
          // For non-USD currencies, you'll need to handle conversion separately
          // This assumes you have the USD equivalent stored or calculated elsewhere
          const { usdAmount } = await convertToUSD(item.currency, payout);
          if (usdAmount) {
            return acc + usdAmount;
          } else {
            return acc;
          }
          // return acc + Number(item.payout_amount);
        }
      }, 0);

    const totalTHBPending = await allConversions
      ?.filter((ele) => ele.conversion_status === 'pending')
      .reduce(async (accPromise, item) => {
        const acc = await accPromise;
        // const payout =
        //   Number(item.payout || 0) >= fee.max_cap
        //     ? Number(fee.max_cap)
        //     : Number(item.payout || 0);
        const payout = item.payoutNew || 0;
        if (item.currency === 'THB') {
          return acc + payout;
        } else {
          // For non-USD currencies, you'll need to handle conversion separately
          // This assumes you have the USD equivalent stored or calculated elsewhere
          const { amount } = await convertToTHB(item.currency, payout);
          if (amount) {
            return acc + amount;
          } else {
            return acc;
          }
          // return acc + Number(item.payout_amount);
        }
      }, 0);

    const totalTHBApproved = await allConversions
      ?.filter((ele) => ele.conversion_status === 'approved')
      .reduce(async (accPromise, item) => {
        const acc = await accPromise;
        const payout = item.payoutNew || 0;
        if (item.currency === 'THB') {
          return acc + payout;
        } else {
          // For non-USD currencies, you'll need to handle conversion separately
          // This assumes you have the USD equivalent stored or calculated elsewhere
          const { amount } = await convertToTHB(item.currency, payout);
          if (amount) {
            return acc + amount;
          } else {
            return acc;
          }
          // return acc + Number(item.payout_amount);
        }
      }, 0);

    return {
      data: memberConversions,
      totalUSD: { pending: totalUSDPending, approved: totalUSDApproved },
      totalTHB: { pending: totalTHBPending, approved: totalTHBApproved },
      pagination: {
        total: allConversions.length,
        limit: payload?.limit || 10,
        page: payload?.page || 1,
        totalPages: Math.ceil(
          allConversions.length / Number(payload?.limit || 10),
        ),
      },
    };
  }
}

function parseRetryAfterMs(
  value: unknown,
  nowMs = Date.now(),
): number | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  if (typeof first === 'number' && Number.isFinite(first)) {
    return boundedRetryAfterMs(first * 1_000);
  }
  if (typeof first !== 'string' || !first.trim()) return undefined;
  const seconds = Number(first);
  if (Number.isFinite(seconds)) {
    return boundedRetryAfterMs(seconds * 1_000);
  }
  const at = Date.parse(first);
  return Number.isNaN(at)
    ? undefined
    : boundedRetryAfterMs(Math.max(0, at - nowMs));
}

function boundedRetryAfterMs(value: number): number {
  return Math.min(24 * 60 * 60 * 1_000, Math.max(1_000, Math.ceil(value)));
}
