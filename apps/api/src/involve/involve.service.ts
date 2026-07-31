import {
  BadGatewayException,
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';

import {
  CreateAffiliateAiDto,
  CreateAffiliateDto,
  RequestGetConversion,
} from './dto/create-involve.dto';
import { UpdateInvolveDto } from './dto/update-involve.dto';
import axios from 'axios';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { InjectModel } from '@nestjs/mongoose';
import { Offer } from '../offer/schemas/offer.schema';
import { isValidObjectId, Model, Types } from 'mongoose';
import type { Collection } from 'mongoose';
import { Deeplink, XTRA_CLICK_SOURCE } from './schemas/deeplink.schema';
import { requireObjectId } from 'src/common/mongo-query';
import { User } from 'src/user/schemas/user.schema';
import { ResponseGenerateDeeplink } from './dto/deeplink.dto';
import { convertToTHB, convertToUSD } from 'src/utils/helper';
import { Category } from 'src/offer/schemas/category.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { buildUserConversionScopeFilter } from 'src/withdraw/conversion-user-id.util';
import {
  buildConversionMaxCapExpression,
  buildConversionOfferLookupVariables,
  buildConversionPolicyResolvedExpression,
} from 'src/withdraw/conversion-offer-identity.util';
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
  AFFILIATE_MINT_RESERVATION_COLLECTION,
  AFFILIATE_MINT_RESERVATION_LEGACY_TTL_INDEX,
  AFFILIATE_MINT_RESERVATION_PREVIOUS_TTL_INDEX,
  AFFILIATE_MINT_RESERVATION_RETENTION_MS,
  AFFILIATE_MINT_RESERVATION_TTL_INDEX,
  AffiliateMintReservation,
  type AffiliateMintReservationFailureCode,
} from './schemas/affiliate-mint-reservation.schema';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { PolicyMediaAssetRegistryService } from 'src/policy/policy-media-asset-registry.service';
import { PolicyMediaCleanupService } from 'src/policy/policy-media-cleanup.service';
import type { CommandOwnedStoredMediaAsset } from 'src/media/stored-media.service';
import {
  GOTOTRACK_ACTIVATION_EVENT_COLLECTION,
  MANUAL_OFFER_ACTIVATION_SOURCE,
  MANUAL_OFFER_ACTIVATION_TTL_INDEX,
  type GototrackActivationEvent,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';

export { AFFILIATE_MINT_RESERVATION_COLLECTION } from './schemas/affiliate-mint-reservation.schema';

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
const GENERAL_DESTINATION_SENTINEL =
  'gogocash:affiliate:general-destination:v1';
// One mint can include authentication, a 401 refresh, and one retried provider
// request. Keep the lease longer than that bounded sequence so a successful
// owner still has time to durably fence the provider result.
const MINT_LEASE_MS = 60_000;
const PROVIDER_TIMEOUT_MS = 10_000;
const RESERVATION_POLL_MS = 25;
const RESERVATION_WAIT_MS = PROVIDER_TIMEOUT_MS + 5_000;
const PROVIDER_RESULT_PERSIST_ATTEMPTS = 3;
const PROVIDER_REJECTION_RETRY_COOLDOWN_MS = 30_000;
const INVOLVE_LOGO_FIELDS = [
  'logo',
  'logo_desktop',
  'logo_mobile',
  'logo_circle',
] as const;
const INVOLVE_BANNER_FIELDS = ['banner', 'banner_mobile'] as const;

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

function commandOwnedProviderDisplacement(
  value: unknown,
): CommandOwnedStoredMediaAsset | undefined {
  if (value == null) return undefined;
  if (
    typeof value !== 'object' ||
    (value as { provider?: unknown }).provider !== 'r2' ||
    (value as { ownership?: unknown }).ownership !== 'command-owned' ||
    typeof (value as { owner_key?: unknown }).owner_key !== 'string' ||
    typeof (value as { owner_attempt_token?: unknown }).owner_attempt_token !==
      'string' ||
    typeof (value as { url?: unknown }).url !== 'string' ||
    typeof (value as { bucket?: unknown }).bucket !== 'string' ||
    typeof (value as { object_key?: unknown }).object_key !== 'string' ||
    typeof (value as { sha256?: unknown }).sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test((value as { sha256: string }).sha256) ||
    typeof (value as { original_name?: unknown }).original_name !== 'string'
  ) {
    throw new ServiceUnavailableException(
      'Involve media sync found invalid tracked media proof; overwrite was refused',
    );
  }
  return value as CommandOwnedStoredMediaAsset;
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

function providerGroupReplacesAsset(
  provider: Record<string, unknown>,
  fields: readonly string[],
  asset: CommandOwnedStoredMediaAsset,
) {
  const touched = fields.some((field) =>
    Object.prototype.hasOwnProperty.call(provider, field),
  );
  if (!touched) return false;
  const supplied = fields
    .map((field) => provider[field])
    .filter(
      (value): value is string =>
        typeof value === 'string' && Boolean(value.trim()),
    )
    .map((value) => value.trim());
  return supplied.length === 0 || supplied.some((url) => url !== asset.url);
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

function canonicalTrackedDestination(value: unknown): string {
  const canonical = canonicalCredentialFreeHttpUrl(value, false);
  if (canonical === null) {
    throw new BadGatewayException(
      'Affiliate provider returned an invalid tracking URL',
    );
  }
  return canonical;
}

function destinationHash(destination: string): string {
  return createHash('sha256').update(destination, 'utf8').digest('hex');
}

function destinationIdentityHash(destination: string): string {
  return destinationHash(
    destination ? destination : GENERAL_DESTINATION_SENTINEL,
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
function isDefinitiveProviderRejection(error: unknown): boolean {
  const status = providerHttpStatus(error);
  return status === 400 || status === 404 || status === 422 || status === 429;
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
  const messageFromBody = (() => {
    if (typeof error !== 'object' || error === null) return undefined;
    const message = (error as { response?: { data?: { message?: unknown } } })
      .response?.data?.message;
    return typeof message === 'string' && message.trim()
      ? message.trim()
      : undefined;
  })();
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

@Injectable()
export class InvolveService {
  private readonly logger = new Logger(InvolveService.name);
  private endpoint: string;
  private destinationIdentityIndexReady = false;
  private destinationIdentityIndexPromise: Promise<boolean> | null = null;
  private reservationRetentionIndexPromise: Promise<boolean> | null = null;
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
    private readonly categoryIntegrity: CategoryIntegrityService,
    private readonly policyMediaRegistry: PolicyMediaAssetRegistryService,
    private readonly policyMediaCleanup: PolicyMediaCleanupService,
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
              destination_hash: { $type: 'string' },
              source: { $type: 'string' },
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
              count: { $sum: 1 },
            },
          },
          { $match: { count: { $gt: 1 } } },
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

    await this.cacheManager.set('access_token_involve', token);

    return res.data;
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

  async signInOld() {
    const res = await axios.post(
      `${this.endpoint}/authenticate`,
      {
        secret: process.env.INVOLVE_SECRET_OLD,
        key: 'general',
      },
      { timeout: PROVIDER_TIMEOUT_MS },
    );

    await this.cacheManager.set(
      'access_token_involve_old',
      res.data.data.token,
    );

    return res.data;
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
    const trackedDeeplink = canonicalTrackedDestination(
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

  async createAffiliate(createInvolveDto: CreateAffiliateDto, id: string) {
    if (!isValidObjectId(id)) {
      throw new BadRequestException(
        'Invalid user_id: expected a 24-character hexadecimal ObjectId',
      );
    }
    const user = await this.userModel.findOne({ _id: new Types.ObjectId(id) });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return this.createAffiliateForUser(createInvolveDto, user._id.toString());
  }

  /**
   * Record that we sent this user out to an Involve Xtra shop.
   *
   * WHY THIS EXISTS. Xtra "Shop Now" reuses a shared pre-minted tracking link
   * and appends `aff_sub` client-side, deliberately never calling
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
  async registerXtraClick(userId: string, offerId: number): Promise<void> {
    const userObjectId = requireObjectId(userId, 'user id');
    if (!Number.isSafeInteger(offerId) || offerId <= 0) {
      throw new BadRequestException('offer_id must be a positive safe integer');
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
          disabled: { $ne: true },
        },
        'offer_id merchant_id tracking_link',
      )
      .lean<{
        merchant_id?: number;
        tracking_link?: string;
      } | null>();
    if (!offer) {
      throw new NotFoundException('Offer not found');
    }

    // Upsert on the (source, user, offer) identity so repeat browsing appends to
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
      },
      {
        $setOnInsert: {
          source: XTRA_CLICK_SOURCE,
          user_id: userObjectId,
          offer_id: offerId,
          merchant_id: offer.merchant_id ?? 0,
          deeplink: offer.tracking_link ?? '',
        },
        $push: { click_date: new Date() },
      },
      { upsert: true },
    );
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
          disabled: { $ne: true },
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
    canonicalTrackedDestination(cached.deeplink);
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
    const update = {
      ...(set ? { $set: set } : {}),
      $push: { click_date: new Date() },
    };
    const updated = (await this.deeplinkModel.findOneAndUpdate(
      this.destinationHashFilter(identity),
      update,
      { returnDocument: 'after' },
    )) as unknown as DeeplinkCacheRow | null;
    return updated ?? cached;
  }

  private async findLegacyGeneralDestination(
    identity: DestinationIdentity,
  ): Promise<DeeplinkCacheRow | null> {
    const legacy = (await this.deeplinkModel.findOne({
      user_id: identity.user_id,
      offer_id: identity.offer_id,
      merchant_id: identity.merchant_id,
      destination_hash: { $exists: false },
      $and: [
        {
          $or: [{ source: AFFILIATE_SOURCE }, { source: { $exists: false } }],
        },
        {
          $or: [
            { destination_url: '' },
            { destination_url: { $exists: false } },
          ],
        },
      ],
    })) as unknown as DeeplinkCacheRow | null;
    if (!legacy) return null;
    canonicalTrackedDestination(legacy.deeplink);
    return legacy;
  }

  private mintReservationCollection(): Collection<AffiliateMintReservation> {
    return this.deeplinkModel.db.collection<AffiliateMintReservation>(
      AFFILIATE_MINT_RESERVATION_COLLECTION,
    );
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
        lease_expires_at: { $lte: now },
        provider_started_at: { $exists: false },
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
        provider_started_at: { $exists: false },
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
        provider_started_at: { $exists: false },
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
        lease_expires_at: { $gt: now },
        provider_started_at: { $exists: false },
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

  private async markProviderRejected(
    identity: DestinationIdentity,
    ownerToken: string,
    attemptToken: string,
    statusCode: number,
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
          failure_code: providerRejectionFailureCode(statusCode),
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
        lease_expires_at: { $lte: now },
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

  private async persistProviderResult(
    identity: DestinationIdentity,
    ownerToken: string,
    attemptToken: string,
    trackedDeeplink: string,
  ): Promise<AffiliateMintReservation> {
    for (
      let attempt = 0;
      attempt < PROVIDER_RESULT_PERSIST_ATTEMPTS;
      attempt++
    ) {
      const now = new Date();
      try {
        const result = await this.mintReservationCollection().findOneAndUpdate(
          {
            _id: reservationId(identity),
            status: 'provider_started',
            owner_token: ownerToken,
            attempt_token: attemptToken,
            lease_expires_at: { $gt: now },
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
        if (result) {
          this.assertReservationMatches(result, identity);
          return result;
        }
        break;
      } catch {
        // Retry only the durable result write. Never repeat the provider call.
      }
    }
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
      throw new ServiceUnavailableException(
        'Affiliate provider result is not available for completion',
      );
    }
    const trackedDeeplink = canonicalTrackedDestination(
      reservation.tracked_deeplink,
    );
    const durableReservation = await this.mintReservationCollection().findOne({
      _id: reservationId(identity),
      status: { $in: ['provider_succeeded', 'committed'] },
      tracked_deeplink: trackedDeeplink,
      ...(fence
        ? {
            owner_token: fence.ownerToken,
            attempt_token: fence.attemptToken,
          }
        : {}),
    });
    if (!durableReservation) {
      throw new ServiceUnavailableException(
        'Affiliate provider result completion fence was lost',
      );
    }
    this.assertReservationMatches(durableReservation, identity);
    const existing = await this.findExactDestination(identity);
    if (existing) {
      await this.markReservationCommitted(identity, trackedDeeplink);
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

    await this.markReservationCommitted(identity, trackedDeeplink);
    return cacheRow;
  }

  private async markReservationCommitted(
    identity: DestinationIdentity,
    trackedDeeplink: string,
  ): Promise<void> {
    await this.mintReservationCollection()
      .updateOne(
        {
          _id: reservationId(identity),
          status: { $in: ['provider_succeeded', 'committed'] },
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
      )
      .catch(() => undefined);
  }

  private async reconcileProviderSucceededReservationFromCache(
    identity: DestinationIdentity,
    cached: DeeplinkCacheRow,
  ): Promise<void> {
    try {
      const trackedDeeplink = canonicalTrackedDestination(cached.deeplink);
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

  private async runOwnedMintAttempt(
    createInvolveDto: CreateAffiliateDto,
    userId: string,
    identity: DestinationIdentity,
    ownerToken: string,
    attemptToken: string,
  ): Promise<DeeplinkCacheRow> {
    const providerInput = {
      offer_id: identity.offer_id,
      merchant_id: identity.merchant_id,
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
      deep = await this.createDeeplinkInvolveWithToken(providerInput, token);
    } catch (error) {
      if (isDefinitiveProviderRejection(error)) {
        const status = providerHttpStatus(error) ?? 400;
        const fenced = await this.markProviderRejected(
          identity,
          ownerToken,
          attemptToken,
          status,
        ).catch(() => false);
        if (!fenced) {
          throw new ServiceUnavailableException(
            'Affiliate provider rejection could not be durably fenced',
          );
        }
        throw providerRejectionException(status, error);
      }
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
    const trackedDeeplink = canonicalTrackedDestination(
      deep.data.tracking_link,
    );
    const persisted = await this.persistProviderResult(
      identity,
      ownerToken,
      attemptToken,
      trackedDeeplink,
    );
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
  ): Promise<DeeplinkCacheRow> {
    const identity = this.destinationIdentity(createInvolveDto, userId);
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
        // read-only; mutating one into the sentinel identity can race another
        // replica and is not necessary to preserve existing tracked links.
        return legacy;
      }
    }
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
    createInvolveDto: CreateAffiliateDto & { user_id: string },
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
    createInvolveDto: CreateAffiliateDto & { user_id: string },
    token: string,
    authRetriesRemaining = 1,
  ): Promise<ResponseGenerateDeeplink> {
    const canonicalDestination = canonicalRequestedDestination(
      createInvolveDto.deeplink,
    );
    try {
      const res = await axios.post(
        `${this.endpoint}/deeplink/generate`,
        {
          offer_id: createInvolveDto.offer_id,
          merchant_id: createInvolveDto.merchant_id,
          aff_sub: `user_id:${createInvolveDto.user_id}`,
          deeplink: canonicalDestination,
        },
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
          timeout: PROVIDER_TIMEOUT_MS,
        },
      );
      const response = res.data as ResponseGenerateDeeplink;
      return {
        ...response,
        data: {
          ...response.data,
          tracking_link: canonicalTrackedDestination(
            response.data?.tracking_link,
          ),
        },
      };
    } catch (error: any) {
      // URL validation above deliberately maps an unsafe provider response to
      // a stable 502. Preserve that boundary instead of wrapping it as a plain
      // Error (which Nest would render as an opaque 500).
      if (error instanceof HttpException) {
        throw error;
      }
      if (
        error.response?.data?.status_code === 401 &&
        authRetriesRemaining > 0
      ) {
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

  /** Live lookup of a single Involve offer (used by admin commission fetch-best). */
  async findOfferByOfferId(
    offerId: number,
  ): Promise<Record<string, unknown> | null> {
    if (!Number.isFinite(offerId)) {
      return null;
    }
    try {
      let token = await this.cacheManager.get('access_token_involve');
      if (!token) {
        await this.signIn();
        token = await this.cacheManager.get('access_token_involve');
      }
      const res = await axios.post(
        `${this.endpoint}/offers/all`,
        {
          page: 1,
          limit: 1,
          filter: {
            offer_id: offerId,
            application_status: 'Approved',
            offer_status: 'Active',
            offer_type: 'cps',
          },
        },
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
          timeout: PROVIDER_TIMEOUT_MS,
        },
      );
      const row = res.data?.data?.data?.[0] as
        Record<string, unknown> | undefined;
      // `/offers/all` is a LIST endpoint — Involve has no per-offer route, so
      // identity is NOT structural here the way it is for optimise/accesstrade
      // (GET /campaigns/{id}). If the `offer_id` filter is not honoured, row[0]
      // is simply the first offer of the whole Approved/Active/CPS catalogue —
      // the SAME merchant for every caller. That matters because the admin
      // "Auto applying with N% fee" path PERSISTS what we return onto the brand
      // being edited (commission-management mergePartnerFeed), so a mismatched
      // row silently overwrites one brand's commissions AND tracking_link with
      // another merchant's. Prove identity; never assume it.
      if (!row || Number(row.offer_id) !== offerId) {
        return null;
      }
      return row;
    } catch (error: any) {
      console.error(
        'Error findOfferByOfferId:',
        error.response?.data || error.message,
      );
      if (error.response?.data?.status_code === 401) {
        await this.signIn();
        return this.findOfferByOfferId(offerId);
      }
      return null;
    }
  }

  async getOfferAll(pageFilter?: { page?: number; limit?: number }) {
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
      const filters = {};
      filters['application_status'] = 'Approved'; //Approved|Blocked|Pending|Rejected
      filters['offer_status'] = 'Active'; //Active|Paused
      filters['offer_type'] = 'cps'; //cps|cpa|cpc
      const res = await axios.post(
        `${this.endpoint}/offers/all`,
        { page: filter.page, limit: filter.limit, filter: filters },
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      );

      return res.data;
    } catch (error: any) {
      console.error('Error get offers:', error.response?.data || error.message);
      if (error.response?.data?.status_code === 401) {
        await this.signIn();
        return this.getOfferAll();
      }
      throw new Error(error.message || 'Failed to get offers');
    }
  }
  async findAll() {
    return this.categoryIntegrity.withNormalWrite({
      legacy: () => this.findAllLegacy(),
      enforced: () => this.findAllWithIntegrity(),
    });
  }

  private manualProviderIdentityKey(
    providerOfferId: unknown,
    providerMerchantId: unknown,
  ): string | null {
    const offerId = Number(providerOfferId);
    const merchantId = Number(providerMerchantId);
    if (
      !Number.isSafeInteger(offerId) ||
      offerId <= 0 ||
      !Number.isSafeInteger(merchantId) ||
      merchantId <= 0
    ) {
      return null;
    }
    return `${offerId}:${merchantId}`;
  }

  private async reservedManualProviderIdentities(): Promise<Set<string>> {
    const rows = await this.offerModel.aggregate<{
      provider_offer_id?: number;
      provider_merchant_id?: number;
    }>([
      {
        $match: {
          source: 'manual',
          provider_offer_id: { $type: 'number' },
          provider_merchant_id: { $type: 'number' },
        },
      },
      {
        $project: {
          _id: 0,
          provider_offer_id: 1,
          provider_merchant_id: 1,
        },
      },
    ]);
    return new Set(
      rows.flatMap((row) => {
        const key = this.manualProviderIdentityKey(
          row.provider_offer_id,
          row.provider_merchant_id,
        );
        return key ? [key] : [];
      }),
    );
  }

  private async findAllLegacy() {
    const res = await this.getOfferAll();
    let allOffers = res.data.data;
    let currentPage = 1;
    while (res.data.nextPage) {
      currentPage++;
      const nextOffers = await this.getOfferAll({ page: currentPage });
      allOffers = allOffers.concat(nextOffers.data.data);
      res.data.nextPage = nextOffers.data.nextPage;
    }
    const offers = Array.isArray(allOffers) ? allOffers : [];
    const reservedProviderIdentities =
      await this.reservedManualProviderIdentities();
    const ids = [];
    for (const offer of offers) {
      ids.push(offer.offer_id);
      const providerIdentityKey = this.manualProviderIdentityKey(
        offer.offer_id,
        offer.merchant_id,
      );
      await this.offerModel.updateOne(
        { source: { $in: ['involve', null] }, offer_id: offer.offer_id },
        [
          {
            $set: {
              ...offer,
              source: 'involve',
              type: 'new',
              disabled: {
                $cond: [
                  {
                    $eq: [
                      { $type: '$manual_policy_reserved_by_offer_id' },
                      'number',
                    ],
                  },
                  true,
                  providerIdentityKey !== null &&
                    reservedProviderIdentities.has(providerIdentityKey),
                ],
              },
            },
          },
        ],
        { upsert: true },
      );
    }
    if (ids.length > 0) {
      await this.offerModel.updateMany(
        { source: { $in: ['involve', null] }, offer_id: { $nin: ids } },
        { $set: { type: 'old', disabled: true } },
      );
    }
    const categoriesAll = await this.offerModel
      .find({})
      .select('categories')
      .exec();
    const uniqueCategories = new Set<unknown>();
    for (const offer of categoriesAll) {
      if (offer.categories) uniqueCategories.add(offer.categories);
    }
    for (const category of uniqueCategories) {
      await this.categoryModel.updateOne(
        { name: category },
        { $set: { name: category } },
        { upsert: true },
      );
    }
    return offers;
  }

  private async findAllWithIntegrity() {
    const res = await this.getOfferAll();
    let allOffers = res.data.data;
    let currentPage = 1;

    while (res.data.nextPage) {
      currentPage++;
      const nextOffers = await this.getOfferAll({ page: currentPage });
      allOffers = allOffers.concat(nextOffers.data.data);
      res.data.nextPage = nextOffers.data.nextPage;
    }
    // Save or update many offers in MongoDB
    const offers = Array.isArray(allOffers) ? allOffers : [];
    const reservedProviderIdentities =
      await this.reservedManualProviderIdentities();
    const ids = [];
    for (const offer of offers) {
      ids.push(offer.offer_id);
      const providerIdentityKey = this.manualProviderIdentityKey(
        offer.offer_id,
        offer.merchant_id,
      );
      const cleanupRequestKey = `involve-media-sync:${offer.offer_id}:v1`;
      let shouldProcessCleanup = false;
      // Scope the upsert to the Involve namespace: offer_id is only unique
      // WITHIN a source, so an Optimise/manual doc that happens to share this
      // numeric offer_id must never be clobbered. `$in: ['involve', null]`
      // matches legacy docs that predate the `source` field too. On insert,
      // $set stamps source:'involve' (the $in filter can't seed it).
      await this.categoryIntegrity.withInvolveCategoryAssignment(
        offer.categories,
        async (assignment, session) => {
          if (!session) {
            throw new Error(
              'Involve offer writes require an integrity transaction',
            );
          }
          const filter = {
            source: { $in: ['involve', null] },
            offer_id: offer.offer_id,
          } as never;
          const current = await this.offerModel
            .findOne(filter)
            .session(session)
            .lean();
          shouldProcessCleanup = Boolean(current);
          const {
            logo_asset: _providerLogoAsset,
            banner_asset: _providerBannerAsset,
            ...providerOffer
          } = offer as Record<string, unknown>;
          const unset: Record<string, 1> = {};
          const displaced = new Map<string, CommandOwnedStoredMediaAsset>();
          if (current) {
            const currentRecord = current as unknown as Record<string, unknown>;
            const logoAsset = commandOwnedProviderDisplacement(
              currentRecord.logo_asset,
            );
            const bannerAsset = commandOwnedProviderDisplacement(
              currentRecord.banner_asset,
            );
            for (const [assetField, fields, asset] of [
              ['logo_asset', INVOLVE_LOGO_FIELDS, logoAsset],
              ['banner_asset', INVOLVE_BANNER_FIELDS, bannerAsset],
            ] as const) {
              if (
                !asset ||
                !providerGroupReplacesAsset(providerOffer, fields, asset)
              ) {
                continue;
              }
              displaced.set(asset.object_key, asset);
              unset[assetField] = 1;
              for (const field of fields) {
                const supplied = providerOffer[field];
                if (
                  (typeof supplied !== 'string' || !supplied.trim()) &&
                  currentRecord[field] === asset.url
                ) {
                  unset[field] = 1;
                  delete providerOffer[field];
                }
              }
            }
          }
          if (displaced.size > 0) {
            const assets = [...displaced.values()];
            await this.policyMediaCleanup.journalCommandOwnedAssets(
              {
                owner_type: 'offer',
                owner_id: new Types.ObjectId(String(current!._id)),
                request_key: cleanupRequestKey,
                payload_hash: createHash('sha256')
                  .update(
                    JSON.stringify({
                      operation: 'involve-media-replacement',
                      offer_id: offer.offer_id,
                      assets: assets.map((asset) => ({
                        owner_key: asset.owner_key,
                        owner_attempt_token: asset.owner_attempt_token,
                        object_key: asset.object_key,
                        url: asset.url,
                        sha256: asset.sha256,
                      })),
                    }),
                  )
                  .digest('hex'),
                attempt_token: cleanupRequestKey,
                reason: 'replaced-after-commit',
                assets,
              },
              session,
            );
          }
          for (const url of new Set(
            [
              providerOffer.logo,
              providerOffer.logo_desktop,
              providerOffer.logo_mobile,
              providerOffer.logo_circle,
              providerOffer.banner,
              providerOffer.banner_mobile,
            ].filter(
              (value): value is string =>
                typeof value === 'string' && Boolean(value.trim()),
            ),
          )) {
            await this.policyMediaRegistry.touchAttachInSession(url, session);
          }
          return this.offerModel.updateOne(
            filter,
            {
              $set: {
                ...providerOffer,
                ...assignment,
                source: 'involve',
                type: 'new',
                disabled:
                  typeof (
                    current as unknown as {
                      manual_policy_reserved_by_offer_id?: unknown;
                    } | null
                  )?.manual_policy_reserved_by_offer_id === 'number' ||
                  (providerIdentityKey !== null &&
                    reservedProviderIdentities.has(providerIdentityKey)),
              },
              ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
            },
            { upsert: true, session },
          );
        },
      );
      if (shouldProcessCleanup) {
        try {
          const cleanup =
            await this.policyMediaCleanup.processRequest(cleanupRequestKey);
          if (cleanup.pending > 0) {
            this.logger.warn(
              `Involve media cleanup pending: request_key=${cleanupRequestKey} pending=${cleanup.pending}; raw offer was preserved.`,
            );
          }
        } catch (error) {
          this.logger.error(
            `Involve media cleanup pending: request_key=${cleanupRequestKey}; raw offer was preserved; ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
    // Disable stale Involve offers in ONE pass. The previous loop ran a
    // updateOne({ offer_id: { $ne: id } }) per id, which disabled ONE arbitrary
    // doc whose offer_id differed from the current id on each iteration —
    // including offers that ARE in `ids` and any Optimise/manual docs. That was
    // a pre-existing bug. A single source-scoped updateMany with offer_id $nin
    // ids disables exactly the Involve offers that vanished from this sync.
    //
    // GUARD: only run the disable pass when this sync actually returned offers.
    // `{ $nin: [] }` matches EVERY document, so an empty `ids` (a transient
    // upstream hiccup, a filter momentarily matching nothing, or a changed
    // response shape) would otherwise disable the ENTIRE live catalog in one
    // write — blacking out cashback platform-wide. The old per-id loop was a
    // no-op when ids was empty; this preserves that safety.
    if (ids.length > 0) {
      await this.categoryIntegrity.withIntegrityMutation((session) =>
        this.offerModel.updateMany(
          { source: { $in: ['involve', null] }, offer_id: { $nin: ids } },
          { $set: { type: 'old', disabled: true } },
          { session },
        ),
      );
    }

    await this.getCategoryList();
    return offers;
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
      { $group: { _id: '$offer_id', count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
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
  ) {
    if (!isValidObjectId(id)) {
      throw new Error('User not found');
    }
    const user = await this.userModel.findOne({ _id: new Types.ObjectId(id) });
    if (!user) {
      throw new Error('User not found');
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
      if (error.response?.data?.status_code === 401) {
        await this.signIn();
        return this.getConversion(offer_id, payload, id);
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
      if (upstreamStatus === 401 && allowAuthRetry) {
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
      // if (filter) {
      //   // filters = { ...filters };
      // }
      // console.log('filter', filters);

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
        },
      );
      return res.data;
    } catch (error: any) {
      console.error(
        'Error get conversion:',
        error.response?.data || error.message,
      );
      if (error.response?.data?.status_code === 401) {
        await this.signIn();
        return this.getConversionRange(payload, range, filters);
      }
      throw new Error(error.message || 'Failed to get conversion');
    }
  }

  async getConversionRangeOld(
    payload: RequestGetConversion,
    filter: any = null,
  ) {
    let token = await this.cacheManager.get('access_token_involve_old');
    if (!token) {
      await this.signInOld();
      token = await this.cacheManager.get('access_token_involve_old');
    }
    try {
      let filters = {
        page: payload.page?.toString() || '1',
        limit: payload.limit?.toString() || '100',
      };
      if (filter) {
        filters = { ...filters, ...filter };
      }
      this.logger.debug(`filters: ${JSON.stringify(filters)}`);

      const res = await axios.post(
        `${this.endpoint}/conversions/range`,
        {
          ...filters,
        },
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      );
      return res.data;
    } catch (error: any) {
      console.error(
        'Error get conversion:',
        error.response?.data || error.message,
      );
      if (error.response?.data?.status_code === 401) {
        await this.signInOld();
        return this.getConversionAllOld(payload);
      }
      throw new Error(error.message || 'Failed to get conversion');
    }
  }

  async getConversionAllOld(payload: RequestGetConversion, filter: any = null) {
    let token = await this.cacheManager.get('access_token_involve_old');
    if (!token) {
      await this.signInOld();
      token = await this.cacheManager.get('access_token_involve_old');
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
        },
      );
      return res.data;
    } catch (error: any) {
      console.error(
        'Error get conversion:',
        error.response?.data || error.message,
      );
      if (error.response?.data?.status_code === 401) {
        await this.signInOld();
        return this.getConversionAllOld(payload);
      }
      throw new Error(error.message || 'Failed to get conversion');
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
      throw new Error('User not found');
    }
    const user = await this.userModel.findOne({ _id: new Types.ObjectId(id) });
    if (!user) {
      throw new Error('User not found');
    }
    const fee = await this.feeRateModel.findOne().exec();
    if (!fee) {
      throw new HttpException({ message: 'Fee rate not found' }, 400);
    }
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
        {
          $addFields: {
            max_cap: buildConversionMaxCapExpression(fee.max_cap),
            catalog_policy_resolved: buildConversionPolicyResolvedExpression(),
          },
        },
        {
          $addFields: {
            payoutNew: {
              $cond: [
                { $eq: ['$offer_name', 'reward_conversion_quest'] },
                '$payout',
                {
                  $let: {
                    vars: {
                      payoutAfterFee: {
                        $subtract: [
                          '$payout',
                          {
                            $divide: [
                              { $multiply: ['$payout', fee.system] },
                              100,
                            ],
                          },
                        ],
                      },
                    },
                    in: {
                      $cond: [
                        { $gt: ['$$payoutAfterFee', '$max_cap'] },
                        '$max_cap',
                        '$$payoutAfterFee',
                      ],
                    },
                  },
                },
              ],
            },
          },
        },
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
            base_payout: 1,
            bonus_payout: 1,
            conversion_status: 1,
            currency: 1,
            datetime_conversion: 1,
            merchant_id: 1,
            offer_id: 1,
            offer_name: 1,
            payout: 1,
            sale_amount: 1,
            add_point: 1,
            payoutNew: 1,
            catalog_policy_resolved: 1,
            _id: 1,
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
      data: allConversions,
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
