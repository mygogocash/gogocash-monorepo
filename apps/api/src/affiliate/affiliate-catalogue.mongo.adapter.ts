import { Injectable, Optional, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Model, QueryFilter, Types } from 'mongoose';
import type { Pool } from 'pg';

import type { AdminV2MaxCapCurrency } from '@gogocash/contracts';
import { Brand, type BrandMainLink } from 'src/brand/schemas/brand.schema';
import {
  requirePlainString,
  requireStrictFiniteNumber,
} from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  POSTGRES_POOL_MISSING_MESSAGE,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  BRAND_MINT_CIRCUIT_COOLDOWN_MS,
  BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
} from 'src/involve/brand-mint-circuit';
import {
  trackingHopPersistFields,
  type InvolveTrackingHopObservation,
} from 'src/involve/involve-tracking-hop';
import { appliedByFields } from 'src/involve/involve-tracking-liveness-persist';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { CASHBACK_ALLOWED_CLAUSE } from 'src/offer/cashback-allowed';
import {
  manualFeeFlagBefore,
  manualFeeFlagPercent,
} from 'src/offer/program-fee-mode';
import {
  Offer,
  type PartnerHiddenReason,
} from 'src/offer/schemas/offer.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  AffiliateCataloguePort,
  type AutoLiveCandidateRow,
  type AutoReturnCandidateRow,
  type AutoReturnStampRow,
  type BackupLinkRow,
  type BrandLogoRow,
  type CapCurrencyProgramRow,
  type CatalogueSweepRow,
  type HeldCurrencyMark,
  type HeldCurrencyRecord,
  type MintTargetRow,
} from './affiliate-catalogue.port';
import { PARTNER_CURRENCY_HELD_FIELD } from './cap-currency-guard';
import type { AutoReturnNetwork } from './catalogue-auto-return.service';
import {
  isFeedRefused,
  PARTNER_HIDDEN_CLEARED,
  partnerHiddenFields,
  type CatalogueActor,
  type CatalogueSweepSource,
  type FeedVerdict,
} from './catalogue-visibility';
import type { MultiLinkCandidate } from './multi-link-brands';
import { PartnerFeedBaseline } from './schemas/partner-feed-baseline.schema';

function isTransactionToken(value: unknown): value is TransactionToken {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === 'transaction-token'
  );
}

function resolveSession(
  session?: ClientSession | TransactionToken,
): ClientSession | undefined {
  if (!session) return undefined;
  return isTransactionToken(session) ? mongoSessionOf(session) : session;
}

/** The hide sweep hands a session as a trailing argument, or none at all. */
function sessionExtra(
  session?: ClientSession | TransactionToken,
): [] | [{ session: ClientSession }] {
  const resolved = resolveSession(session);
  return resolved ? [{ session: resolved }] : [];
}

/** The guard's writes take `{ session }`, or `{}` without one. */
function sessionOptions(
  session?: ClientSession | TransactionToken,
): { session: ClientSession } | Record<string, never> {
  const resolved = resolveSession(session);
  return resolved ? { session: resolved } : {};
}

/** The compare-and-set's filter: neither cap is a number above 0. */
const PROGRAM_HAS_NO_CAP_FILTER = {
  max_cap: { $not: { $gt: 0 } },
  upsize_max_cap: { $not: { $gt: 0 } },
} as const;

/** #5438 slice 2: the program field that records the caps' currency. */
const CAP_CURRENCY_FIELD = 'cap_currency';

/** The fields the hide sweep reads from each programme it may hide. */
const SWEEP_PROJECTION =
  '_id offer_id source brand_id offer_name offer_name_display status disabled cashback_allowed';

/** The fields the cap-currency hold reads from each catalogue row. */
const CAP_PROGRAM_PROJECTION = {
  currency: 1,
  cap_currency: 1,
  max_cap: 1,
  upsize_max_cap: 1,
} as const;

/** #6398 Part 7b: the fields the mint and the status read select. */
const MINT_TARGET_PROJECTION =
  'source offer_id merchant_id preview_url tracking_link merchant_domains shop_now_url';

/** The fields the auto-return reads from each candidate. */
const AUTO_RETURN_CANDIDATE_PROJECTION =
  '_id source offer_id offer_name offer_name_display tracking_link cashback_allowed commission_store product_type partner_hidden_reason partner_hidden_was_live consecutive_mint_failures mint_circuit_last_failure_at';

/** #6398 Part 7c: the fields the backup partner reads from the primary row. */
const BACKUP_PRIMARY_PROJECTION =
  '_id brand_id source countries countries_iso is_global tracking_link provider_offer_id';

/** The fields the backup partner reads from each candidate. */
const BACKUP_CANDIDATE_PROJECTION =
  '_id source offer_id merchant_id offer_name countries countries_iso is_global';

/**
 * A waiting Involve programme, as the sync made it and never reviewed by a
 * person. `null` matches a missing `reviewed_at`.
 */
const WAITING_ROW = {
  source: 'involve',
  sync_mode: 'managed',
  status: 'pending_review',
  disabled: true,
  reviewed_at: null,
} as const;

/** The fields the auto-live reads from each waiting programme. */
const AUTO_LIVE_CANDIDATE_PROJECTION =
  '_id source offer_id brand_id cashback_allowed partner_availability tracking_link commission_store product_type';

/** The brand fields the auto-live reads: the on switch, the logos, the banner. */
const BRAND_LOGO_PROJECTION =
  '_id disabled logo logo_asset logo_circle logo_circle_asset banner banner_asset';

/** The rows of `network` that are on, approved and allow cashback. */
function liveRowFilter(network: AutoReturnNetwork) {
  return {
    source: network === 'involve' ? { $in: ['involve', null] } : 'optimise',
    disabled: { $ne: true },
    status: { $nin: ['pending_review', 'rejected'] },
    ...CASHBACK_ALLOWED_CLAUSE,
  };
}

/**
 * The mint circuit's hide may be undone only while the circuit is not open:
 * fewer failures than the threshold (a missing count is none), or half-open,
 * with the cooldown passed since the last failure. The Mongo twin of
 * `brandMintCircuitState`; keep the two in step.
 */
function mintCircuitNotOpen(now: Date) {
  return {
    $or: [
      {
        consecutive_mint_failures: {
          $lt: BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
        },
      },
      { consecutive_mint_failures: null },
      {
        mint_circuit_last_failure_at: {
          $lte: new Date(now.getTime() - BRAND_MINT_CIRCUIT_COOLDOWN_MS),
        },
      },
    ],
  };
}

function heldRecordFilter(record: HeldCurrencyRecord): Record<string, unknown> {
  return {
    _id: record.programId,
    [`${PARTNER_CURRENCY_HELD_FIELD}.currency`]: record.currency,
    [`${PARTNER_CURRENCY_HELD_FIELD}.kept`]: record.kept,
  };
}

function matched(
  written: { matchedCount?: number } | null | undefined,
): boolean {
  return (written?.matchedCount ?? 0) > 0;
}

/**
 * `AffiliateCataloguePort` on MongoDB (#6398 Part 7a). The 13 calls are the
 * ones `catalogue-visibility.ts` and `cap-currency-guard.ts` sent before the
 * move: the same filters, projections, updates, options and order. Part 7b
 * adds the six of `affiliate-tracking.service.ts` (the mint target) and
 * `catalogue-auto-return.service.ts`, sent as before, `.exec()` included, and
 * Part 7c the four of `backup-partner.ts` (their `maxTimeMS` as the caller
 * gives it) and the three of `programme-auto-live.service.ts`, and Part 8
 * the two of `multi-link-rate-refresh.service.ts` with the two Manual fee
 * flag reads it made through `offer/program-fee-mode.ts`. Each is made on
 * the injected model itself, looked up when it runs, so a spec's spy on the
 * model sees it and the call-sites scan counts it. A store error is
 * rethrown as the driver raised it, except in the two fee flag reads, whose
 * shared helpers log it and answer nothing.
 */
@Injectable()
export class MongoAffiliateCatalogueAdapter extends AffiliateCataloguePort {
  /**
   * #6398 Part 7c: the Brand model, for the backup partner's main-link read
   * and the auto-live's logo read. Property-injected rather than added to
   * the constructor because the constructor's two tokens are load-bearing:
   * about seventy specs build the adapter positionally, and the DI specs of
   * the four modules that list it (one founder-locked) pin Offer at index 0
   * and PartnerFeedBaseline at index 1. Not @Optional(): every module that
   * lists AFFILIATE_CATALOGUE_PORT_PROVIDER registers Brand, so a missing
   * registration fails boot. A spec that builds the adapter itself and
   * reads a brand sets it.
   */
  @InjectModel(Brand.name)
  private readonly brands!: Model<Brand>;

  /**
   * #6398 Part 8: Fee Structure, for the multi-link rate refresh's Manual fee
   * flag (#4969). A property for the reason above. Optional, as it was on
   * `MultiLinkRateRefreshService`: without it the fee read logs
   * `no_fee_structure_model` and the flag is skipped, as before. Every
   * module that lists AFFILIATE_CATALOGUE_PORT_PROVIDER registers FeeRate,
   * and their DI specs pin it.
   */
  @Optional()
  @InjectModel(FeeRate.name)
  private readonly feeRates?: Model<FeeRate>;

  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(PartnerFeedBaseline.name)
    private readonly feedBaselines: Model<PartnerFeedBaseline>,
  ) {
    super();
  }

  async readFeedBaseline(source: CatalogueSweepSource): Promise<unknown> {
    const doc = await this.feedBaselines
      .findOne({ _id: source })
      .lean<{ last_good_count?: unknown } | null>()
      .exec();
    return doc?.last_good_count;
  }

  async recordFeedVerdict(
    source: CatalogueSweepSource,
    verdict: FeedVerdict,
    now: Date,
  ): Promise<void> {
    if (isFeedRefused(verdict) && verdict.why === 'baseline_unavailable') {
      return;
    }
    const $set = isFeedRefused(verdict)
      ? {
          last_refused_count: verdict.feedCount,
          last_refused_at: now,
          last_refused_why: verdict.why,
        }
      : { last_good_count: verdict.feedCount, last_good_at: now };
    await this.feedBaselines
      .updateOne({ _id: source }, { $set }, { upsert: true })
      .exec();
  }

  async hideProgrammesMissingFromFeed(input: {
    filter: Record<string, unknown>;
    patch: Record<string, unknown>;
    actor: CatalogueActor;
    now: Date;
    session?: ClientSession | TransactionToken;
  }): Promise<CatalogueSweepRow[]> {
    const extra = sessionExtra(input.session);
    const newlyHidden = (await this.offerModel
      .find(
        { ...input.filter, partner_availability: { $ne: 'unavailable' } },
        SWEEP_PROJECTION,
        ...extra,
      )
      .lean()) as CatalogueSweepRow[] | undefined;
    const rows = Array.isArray(newlyHidden) ? newlyHidden : [];
    if (rows.length > 0) {
      const ids = rows.map((row) => row._id);
      await this.offerModel.updateMany(
        { _id: { $in: ids }, ...ACTIVE_OFFER_FILTER },
        {
          $set: {
            ...input.patch,
            ...partnerHiddenFields(
              'partner_dropped',
              input.actor,
              input.now,
              true,
            ),
          },
        },
        ...extra,
      );
      await this.offerModel.updateMany(
        { _id: { $in: ids }, partner_availability: { $ne: 'unavailable' } },
        {
          $set: {
            ...input.patch,
            ...partnerHiddenFields(
              'partner_dropped',
              input.actor,
              input.now,
              false,
            ),
          },
        },
        ...extra,
      );
    }
    await this.offerModel.updateMany(
      input.filter,
      { $set: input.patch },
      ...extra,
    );
    return rows;
  }

  async clearPartnerCurrencyHeld(
    programId: unknown,
    session?: ClientSession | TransactionToken,
  ): Promise<void> {
    await this.offerModel.updateOne(
      { _id: programId },
      { $unset: { [PARTNER_CURRENCY_HELD_FIELD]: 1 } },
      sessionOptions(session),
    );
  }

  async writeGuardedCurrency(
    programId: unknown,
    partnerCurrency: unknown,
    session?: ClientSession | TransactionToken,
  ): Promise<boolean> {
    return matched(
      await this.offerModel.updateOne(
        { _id: programId, ...PROGRAM_HAS_NO_CAP_FILTER },
        {
          $set: { currency: partnerCurrency },
          // No cap is left to describe, and nothing is held.
          $unset: {
            [CAP_CURRENCY_FIELD]: 1,
            [PARTNER_CURRENCY_HELD_FIELD]: 1,
          },
        },
        sessionOptions(session),
      ),
    );
  }

  async recordCapCurrency(
    programId: unknown,
    capCurrency: AdminV2MaxCapCurrency,
    session?: ClientSession | TransactionToken,
  ): Promise<boolean> {
    return matched(
      await this.offerModel.updateOne(
        { _id: programId, [CAP_CURRENCY_FIELD]: { $in: [null] } },
        { $set: { [CAP_CURRENCY_FIELD]: capCurrency } },
        sessionOptions(session),
      ),
    );
  }

  async recordPartnerCurrencyHeld(
    input: {
      programId: unknown;
      storedCurrency: unknown;
      currency: string;
      kept: string;
    },
    session?: ClientSession | TransactionToken,
  ): Promise<boolean> {
    return matched(
      await this.offerModel.updateOne(
        {
          _id: input.programId,
          // A program stored without a currency is matched by null.
          currency:
            input.storedCurrency === undefined ? null : input.storedCurrency,
          $nor: [
            {
              [`${PARTNER_CURRENCY_HELD_FIELD}.currency`]: input.currency,
              [`${PARTNER_CURRENCY_HELD_FIELD}.kept`]: input.kept,
            },
          ],
        },
        {
          $set: {
            [PARTNER_CURRENCY_HELD_FIELD]: {
              currency: input.currency,
              kept: input.kept,
              since: new Date(),
            },
          },
        },
        sessionOptions(session),
      ),
    );
  }

  async findCapPrograms(input: {
    offerId: number;
    sources: readonly (string | null)[];
  }): Promise<CapCurrencyProgramRow[]> {
    return (await this.offerModel
      .find(
        {
          offer_id: input.offerId,
          source: { $in: [...input.sources] },
        } as QueryFilter<Offer>,
        { ...CAP_PROGRAM_PROJECTION },
      )
      .lean()) as CapCurrencyProgramRow[];
  }

  async claimHeldMark(
    record: HeldCurrencyRecord,
    mark: HeldCurrencyMark,
    at: Date,
  ): Promise<boolean> {
    const field = `${PARTNER_CURRENCY_HELD_FIELD}.${mark}`;
    return matched(
      await this.offerModel.updateOne(
        { ...heldRecordFilter(record), [field]: { $in: [null] } },
        { $set: { [field]: at } },
      ),
    );
  }

  async releaseHeldMark(
    record: HeldCurrencyRecord,
    mark: HeldCurrencyMark,
    at: Date,
  ): Promise<void> {
    const field = `${PARTNER_CURRENCY_HELD_FIELD}.${mark}`;
    await this.offerModel.updateOne(
      { ...heldRecordFilter(record), [field]: at },
      { $unset: { [field]: 1 } },
    );
  }

  async findLiveMintTarget(input: {
    source: string;
    offerId: number;
    merchantId: number;
  }): Promise<MintTargetRow | null> {
    const sourceFilter: Record<string, unknown> =
      input.source === 'involve'
        ? {
            $or: [{ source: 'involve' }, { source: { $exists: false } }],
          }
        : { source: input.source };
    return (await this.offerModel
      .findOne({
        ...sourceFilter,
        offer_id: input.offerId,
        merchant_id: input.merchantId,
        ...ACTIVE_OFFER_FILTER,
      })
      .select(MINT_TARGET_PROJECTION)
      .lean()) as MintTargetRow | null;
  }

  async findMintTargetSource(input: {
    offerId: number;
    merchantId: number;
  }): Promise<{ _id?: unknown; source?: string | null } | null> {
    return (await this.offerModel
      .findOne({
        offer_id: input.offerId,
        merchant_id: input.merchantId,
      })
      .select('source')
      .lean()) as { _id?: unknown; source?: string | null } | null;
  }

  async findAutoReturnCandidates(input: {
    network: AutoReturnNetwork;
    offerIds: readonly number[];
    reasons: readonly PartnerHiddenReason[];
    now: Date;
    limit: number;
  }): Promise<AutoReturnCandidateRow[]> {
    const ids = [...input.offerIds];
    const andClauses: Record<string, unknown>[] = [
      {
        $or: [{ offer_id: { $in: ids } }, { provider_offer_id: { $in: ids } }],
      },
      { partner_hidden_reason: { $in: [...input.reasons] } },
    ];
    // Involve only: a mint-circuit hide waits for the circuit to close.
    if (input.network === 'involve') {
      andClauses.push(mintCircuitNotOpen(input.now));
    }
    const filter = {
      ...liveRowFilter(input.network),
      partner_availability: 'unavailable',
      tracking_link: { $type: 'string' },
      $and: andClauses,
    };
    return (
      (await this.offerModel
        .find(filter as never)
        .select(AUTO_RETURN_CANDIDATE_PROJECTION)
        // Oldest hop probe first, missing first, before the limit: a row kept
        // every run cannot starve the rest of the list.
        .sort({ tracking_hop_probed_at: 1, _id: 1 })
        .limit(input.limit)
        .lean()
        .exec()) as unknown as AutoReturnCandidateRow[]
    );
  }

  async returnHiddenProgramme(input: {
    network: AutoReturnNetwork;
    id: Types.ObjectId;
    reason: PartnerHiddenReason;
    observation: InvolveTrackingHopObservation;
    actor: CatalogueActor;
    now: Date;
  }): Promise<boolean> {
    const unchanged: Record<string, unknown> = {
      _id: input.id,
      ...liveRowFilter(input.network),
      partner_availability: 'unavailable',
      partner_hidden_reason: input.reason,
    };
    // Involve only: a failure during the probe may have re-opened the circuit.
    if (input.network === 'involve') {
      unchanged.$and = [mintCircuitNotOpen(input.now)];
    }
    return matched(
      await this.offerModel.updateOne(unchanged as never, {
        $set: {
          partner_availability: 'available',
          ...PARTNER_HIDDEN_CLEARED,
          ...trackingHopPersistFields(input.observation, input.now),
          ...appliedByFields(input.actor, input.now),
        },
      }),
    );
  }

  async saveTrackingHopCheck(
    id: Types.ObjectId,
    observation: InvolveTrackingHopObservation,
    now: Date,
  ): Promise<void> {
    await this.offerModel.updateOne(
      { _id: id },
      { $set: trackingHopPersistFields(observation, now) },
    );
  }

  async readAutoReturnStamp(
    id: Types.ObjectId,
  ): Promise<AutoReturnStampRow | null> {
    return (await this.offerModel
      .findOne({ _id: id })
      .select(
        'partner_availability tracking_liveness_applied_by_id tracking_liveness_applied_at',
      )
      .lean()
      .exec()) as unknown as AutoReturnStampRow | null;
  }

  async findBackupPrimary(input: {
    source: string;
    offerId: number;
    merchantId: number;
    maxTimeMs: number;
  }): Promise<BackupLinkRow | null> {
    const safeSource = requirePlainString(input.source, 'source');
    const safeOfferId = requireStrictFiniteNumber(input.offerId, 'offer id');
    const safeMerchantId = requireStrictFiniteNumber(
      input.merchantId,
      'merchant id',
    );
    const sourceFilter: Record<string, unknown> =
      safeSource === 'involve'
        ? { $or: [{ source: 'involve' }, { source: { $exists: false } }] }
        : { source: safeSource };
    return (await this.offerModel
      .findOne({
        ...sourceFilter,
        offer_id: safeOfferId,
        merchant_id: safeMerchantId,
      })
      .select(BACKUP_PRIMARY_PROJECTION)
      .maxTimeMS(input.maxTimeMs)
      .lean()) as BackupLinkRow | null;
  }

  async anyRowRefusesCashback(input: {
    source: string;
    programmeIds: readonly number[];
    maxTimeMs: number;
  }): Promise<boolean> {
    const safeSource = requirePlainString(input.source, 'source');
    const safeProgrammeIds = input.programmeIds.map((id) =>
      requireStrictFiniteNumber(id, 'programme id'),
    );
    const flagged = await this.offerModel
      .exists({
        source: {
          $in: safeSource === 'involve' ? ['involve', null] : [safeSource],
        },
        cashback_allowed: false,
        $or: safeProgrammeIds.flatMap((id) => [
          { offer_id: id },
          { provider_offer_id: id },
        ]),
      } as QueryFilter<Offer>)
      .maxTimeMS(input.maxTimeMs);
    return flagged !== null;
  }

  async findBackupCandidates(input: {
    brandId: Types.ObjectId;
    excludeId: Types.ObjectId;
    sources: readonly string[];
    limit: number;
    maxTimeMs: number;
  }): Promise<BackupLinkRow[]> {
    const sources = [...input.sources];
    // A row stored without a source is Involve's: it is a candidate only
    // when Involve is one of the sources asked for.
    const candidateSource: Record<string, unknown> = sources.includes('involve')
      ? {
          $or: [{ source: { $in: sources } }, { source: { $exists: false } }],
        }
      : { source: { $in: sources } };
    return (await this.offerModel
      .find({
        brand_id: input.brandId,
        _id: { $ne: input.excludeId },
        ...candidateSource,
        ...ACTIVE_OFFER_FILTER,
      })
      .select(BACKUP_CANDIDATE_PROJECTION)
      .limit(input.limit)
      .maxTimeMS(input.maxTimeMs)
      .lean()) as BackupLinkRow[];
  }

  async findBrandMainLinks(
    brandId: Types.ObjectId,
    maxTimeMs: number,
  ): Promise<{ _id?: unknown; main_links?: BrandMainLink[] } | null> {
    return (await this.brands
      .findById(brandId)
      .select('main_links')
      .maxTimeMS(maxTimeMs)
      .lean()) as { _id?: unknown; main_links?: BrandMainLink[] } | null;
  }

  async findWaitingInvolveProgrammes(
    offerIds: readonly number[],
  ): Promise<AutoLiveCandidateRow[]> {
    return (await this.offerModel
      .find({ ...WAITING_ROW, offer_id: { $in: [...offerIds] } } as never)
      .select(AUTO_LIVE_CANDIDATE_PROJECTION)
      .sort({ _id: 1 })
      .lean()
      .exec()) as unknown as AutoLiveCandidateRow[];
  }

  async takeWaitingProgrammeLive(id: Types.ObjectId): Promise<boolean> {
    return matched(
      await this.offerModel.updateOne({ _id: id, ...WAITING_ROW } as never, {
        $set: { status: 'approved', disabled: false },
      }),
    );
  }

  async findBrandLogos(ids: readonly string[]): Promise<BrandLogoRow[]> {
    return (await this.brands
      .find({ _id: { $in: [...ids] } } as never)
      .select(BRAND_LOGO_PROJECTION)
      .lean()
      .exec()) as unknown as BrandLogoRow[];
  }

  async findRateRefreshCandidates(
    sources: readonly string[],
  ): Promise<MultiLinkCandidate[]> {
    return (await this.offerModel
      .find({
        ...ACTIVE_OFFER_FILTER,
        source: { $in: [...sources] },
        brand_id: { $ne: null },
      } as QueryFilter<Offer>)
      .lean()
      .exec()) as unknown as MultiLinkCandidate[];
  }

  async saveRateRefresh(
    id: unknown,
    patch: Record<string, unknown>,
  ): Promise<void> {
    await this.offerModel.updateOne({ _id: id }, { $set: patch }).exec();
  }

  rateRefreshFeePercent(): Promise<number | undefined> {
    return manualFeeFlagPercent(this.feeRates);
  }

  readRateRefreshFeeBefore(
    id: unknown,
    feePercent: number | undefined,
  ): Promise<Record<string, unknown> | null> {
    return manualFeeFlagBefore(this.offerModel, { _id: id }, feePercent);
  }
}

/**
 * The catalogue port, switching between MongoDB and Postgres on `DATA_STORE`.
 * InvolveModule, OptimiseModule, AccesstradeModule and AffiliateModule list it.
 */
export const AFFILIATE_CATALOGUE_PORT_PROVIDER: Provider = {
  provide: AffiliateCataloguePort,
  useFactory: (
    pool: Pool | null | undefined,
    offerModel: Model<Offer> | undefined,
    feedBaselines: Model<PartnerFeedBaseline> | undefined,
    brands: Model<Brand> | undefined,
    feeRates: Model<FeeRate> | undefined,
  ): AffiliateCataloguePort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      const { PostgresAffiliateCatalogueAdapter } =
        require('./affiliate-catalogue.postgres.adapter') as typeof import('./affiliate-catalogue.postgres.adapter');
      return new PostgresAffiliateCatalogueAdapter(pool);
    }
    if (!offerModel || !feedBaselines || !brands) {
      throw new Error(
        'Offer, PartnerFeedBaseline, and Brand models are required when DATA_STORE is mongo',
      );
    }
    const adapter = new MongoAffiliateCatalogueAdapter(
      offerModel,
      feedBaselines,
    );
    const mutable = adapter as unknown as {
      brands: Model<Brand>;
      feeRates?: Model<FeeRate>;
    };
    mutable.brands = brands;
    mutable.feeRates = feeRates;
    return adapter;
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(PartnerFeedBaseline.name), optional: true },
    { token: getModelToken(Brand.name), optional: true },
    { token: getModelToken(FeeRate.name), optional: true },
  ],
};
