import { Types, type ClientSession } from 'mongoose';

import type { AdminV2MaxCapCurrency } from '@gogocash/contracts';
import type { BrandMainLink } from 'src/brand/schemas/brand.schema';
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
import type { PartnerHiddenReason } from 'src/offer/schemas/offer.schema';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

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
import {
  describeAffiliateCataloguePortContract,
  type AffiliateCatalogueContractHarness,
} from './affiliate-catalogue.port.contract';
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

type Doc = Record<string, unknown>;

const HELD = 'partner_currency_held';

/** A deep copy that keeps Dates and ObjectIds as they are. */
function copy<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Types.ObjectId) {
    return new Types.ObjectId(value.toHexString()) as T;
  }
  if (Array.isArray(value)) return value.map((each) => copy(each)) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Doc).map(([key, each]) => [key, copy(each)]),
    ) as T;
  }
  return value;
}

function setPath(doc: Doc, path: string, value: unknown): void {
  const keys = path.split('.');
  let node = doc;
  for (const key of keys.slice(0, -1)) {
    const next = node[key];
    if (next === null || typeof next !== 'object') node[key] = {};
    node = node[key] as Doc;
  }
  node[keys[keys.length - 1]] = copy(value);
}

function unsetPath(doc: Doc, path: string): void {
  const keys = path.split('.');
  let node: unknown = doc;
  for (const key of keys.slice(0, -1)) {
    if (node === null || typeof node !== 'object') return;
    node = (node as Doc)[key];
  }
  if (node !== null && typeof node === 'object') {
    delete (node as Doc)[keys[keys.length - 1]];
  }
}

/** `$set` and `$unset`, dotted paths included, as MongoDB applies them. */
function applyUpdate(doc: Doc, update: Doc): void {
  for (const [path, value] of Object.entries((update.$set ?? {}) as Doc)) {
    setPath(doc, path, value);
  }
  for (const path of Object.keys((update.$unset ?? {}) as Doc)) {
    unsetPath(doc, path);
  }
}

/** An inclusion projection: `_id` and the listed fields the row stores. */
function project(doc: Doc, fields: readonly string[]): Doc {
  const keep = new Set(['_id', ...fields]);
  return Object.fromEntries(
    Object.entries(doc)
      .filter(([key]) => keep.has(key))
      .map(([key, value]) => [key, copy(value)]),
  );
}

type StoredKind = 'offers' | 'baselines' | 'brands' | 'fees';

/**
 * Four collections in memory, and the transactions open on them. A write
 * made with a session lands in that session's copy and is dropped with it
 * on abort; a write made without one lands in the stored rows at once, as a
 * MongoDB write outside the transaction would.
 */
class StandInStore {
  offers: Doc[] = [];
  baselines: Doc[] = [];
  brands: Doc[] = [];
  fees: Doc[] = [];
  private readonly open = new Map<
    unknown,
    { offers: Doc[]; baselines: Doc[]; brands: Doc[]; fees: Doc[] }
  >();

  reset(): void {
    this.offers = [];
    this.baselines = [];
    this.brands = [];
    this.fees = [];
    this.open.clear();
  }

  begin(session: unknown): void {
    this.open.set(session, {
      offers: this.offers.map((row) => copy(row)),
      baselines: this.baselines.map((row) => copy(row)),
      brands: this.brands.map((row) => copy(row)),
      fees: this.fees.map((row) => copy(row)),
    });
  }

  abort(session: unknown): void {
    this.open.delete(session);
  }

  rows(kind: StoredKind, session?: unknown): Doc[] {
    if (session === undefined) return this[kind];
    const key =
      typeof session === 'object' &&
      session !== null &&
      (session as { kind?: unknown }).kind === 'transaction-token'
        ? mongoSessionOf(session as TransactionToken)
        : session;
    const txn = this.open.get(key);
    if (!txn) throw new Error('stand-in: no transaction open on this session');
    return txn[kind];
  }
}

function updateOne(
  rows: Doc[],
  filter: Doc,
  update: Doc,
  upsert = false,
): { matched: boolean } {
  const row = rows.find((each) => mongoFilterMatches(each, filter));
  if (row) {
    applyUpdate(row, update);
    return { matched: true };
  }
  if (upsert) {
    const inserted: Doc = {};
    for (const [key, value] of Object.entries(filter)) {
      if (!key.startsWith('$')) setPath(inserted, key, value);
    }
    applyUpdate(inserted, update);
    rows.push(inserted);
  }
  return { matched: false };
}

function updateMany(rows: Doc[], filter: Doc, update: Doc): void {
  for (const row of rows.filter((each) => mongoFilterMatches(each, filter))) {
    applyUpdate(row, update);
  }
}

const SWEEP_FIELDS = [
  'offer_id',
  'source',
  'brand_id',
  'offer_name',
  'offer_name_display',
  'status',
  'disabled',
  'cashback_allowed',
];

const CAP_PROGRAM_FIELDS = [
  'currency',
  'cap_currency',
  'max_cap',
  'upsize_max_cap',
];

const PROGRAM_HAS_NO_CAP_FILTER = {
  max_cap: { $not: { $gt: 0 } },
  upsize_max_cap: { $not: { $gt: 0 } },
};

function heldRecordFilter(record: HeldCurrencyRecord): Doc {
  return {
    _id: record.programId,
    [`${HELD}.currency`]: record.currency,
    [`${HELD}.kept`]: record.kept,
  };
}

const MINT_TARGET_FIELDS = [
  'source',
  'offer_id',
  'merchant_id',
  'preview_url',
  'tracking_link',
  'merchant_domains',
  'shop_now_url',
];

const CANDIDATE_FIELDS = [
  'source',
  'offer_id',
  'offer_name',
  'offer_name_display',
  'tracking_link',
  'cashback_allowed',
  'commission_store',
  'product_type',
  'partner_hidden_reason',
  'partner_hidden_was_live',
  'consecutive_mint_failures',
  'mint_circuit_last_failure_at',
];

const STAMP_FIELDS = [
  'partner_availability',
  'tracking_liveness_applied_by_id',
  'tracking_liveness_applied_at',
];

const BACKUP_PRIMARY_FIELDS = [
  'brand_id',
  'source',
  'countries',
  'countries_iso',
  'is_global',
  'tracking_link',
  'provider_offer_id',
];

const BACKUP_CANDIDATE_FIELDS = [
  'source',
  'offer_id',
  'merchant_id',
  'offer_name',
  'countries',
  'countries_iso',
  'is_global',
];

const WAITING_ROW = {
  source: 'involve',
  sync_mode: 'managed',
  status: 'pending_review',
  disabled: true,
  reviewed_at: null,
};

const AUTO_LIVE_FIELDS = [
  'source',
  'offer_id',
  'brand_id',
  'cashback_allowed',
  'partner_availability',
  'tracking_link',
  'commission_store',
  'product_type',
];

const BRAND_LOGO_FIELDS = [
  'disabled',
  'logo',
  'logo_asset',
  'logo_circle',
  'logo_circle_asset',
  'banner',
  'banner_asset',
];

function liveRowFilter(network: AutoReturnNetwork): Doc {
  return {
    source: network === 'involve' ? { $in: ['involve', null] } : 'optimise',
    disabled: { $ne: true },
    status: { $nin: ['pending_review', 'rejected'] },
    ...CASHBACK_ALLOWED_CLAUSE,
  };
}

function mintCircuitNotOpen(now: Date): Doc {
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

/** MongoDB's ascending sort: a missing or null check sorts first. */
function probedAt(row: Doc): number {
  const at = row.tracking_hop_probed_at;
  return at instanceof Date ? at.getTime() : Number.NEGATIVE_INFINITY;
}

/**
 * The stand-in for `AffiliateCataloguePort`: the MongoDB adapter's filters and
 * updates, call for call, read over the rows by `mongoFilterMatches`, which
 * follows MongoDB's semantics (a missing field matches `null` and `$ne`). It
 * hides, records refused verdicts, keeps the cap fields and the held marks,
 * and keeps sessions apart, as MongoDB does.
 */
class StandInAffiliateCataloguePort extends AffiliateCataloguePort {
  constructor(
    private readonly store: StandInStore,
    private readonly failing = false,
    /** #6398 Part 8: false for a store wired without the Fee Structure. */
    private readonly hasFeeStructure = true,
  ) {
    super();
  }

  private rows(
    kind: StoredKind,
    session?: ClientSession | TransactionToken,
  ): Doc[] {
    if (this.failing) throw new Error('stand-in store down');
    return this.store.rows(kind, session);
  }

  async readFeedBaseline(source: CatalogueSweepSource): Promise<unknown> {
    const row = this.rows('baselines').find((each) =>
      mongoFilterMatches(each, { _id: source }),
    );
    return row ? copy(row.last_good_count) : undefined;
  }

  async recordFeedVerdict(
    source: CatalogueSweepSource,
    verdict: FeedVerdict,
    now: Date,
  ): Promise<void> {
    const rows = this.rows('baselines');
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
    updateOne(rows, { _id: source }, { $set }, true);
  }

  async hideProgrammesMissingFromFeed(input: {
    filter: Record<string, unknown>;
    patch: Record<string, unknown>;
    actor: CatalogueActor;
    now: Date;
    session?: ClientSession | TransactionToken;
  }): Promise<CatalogueSweepRow[]> {
    const rows = this.rows('offers', input.session);
    const candidates = rows
      .filter((each) =>
        mongoFilterMatches(each, {
          ...input.filter,
          partner_availability: { $ne: 'unavailable' },
        }),
      )
      .map((each) => project(each, SWEEP_FIELDS)) as CatalogueSweepRow[];
    if (candidates.length > 0) {
      const ids = candidates.map((row) => row._id);
      updateMany(
        rows,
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
      );
      updateMany(
        rows,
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
      );
    }
    updateMany(rows, input.filter, { $set: input.patch });
    return candidates;
  }

  async clearPartnerCurrencyHeld(
    programId: unknown,
    session?: ClientSession | TransactionToken,
  ): Promise<void> {
    updateOne(
      this.rows('offers', session),
      { _id: programId },
      { $unset: { [HELD]: 1 } },
    );
  }

  async writeGuardedCurrency(
    programId: unknown,
    partnerCurrency: unknown,
    session?: ClientSession | TransactionToken,
  ): Promise<boolean> {
    return updateOne(
      this.rows('offers', session),
      { _id: programId, ...PROGRAM_HAS_NO_CAP_FILTER },
      {
        $set: { currency: partnerCurrency },
        $unset: { cap_currency: 1, [HELD]: 1 },
      },
    ).matched;
  }

  async recordCapCurrency(
    programId: unknown,
    capCurrency: AdminV2MaxCapCurrency,
    session?: ClientSession | TransactionToken,
  ): Promise<boolean> {
    return updateOne(
      this.rows('offers', session),
      { _id: programId, cap_currency: { $in: [null] } },
      { $set: { cap_currency: capCurrency } },
    ).matched;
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
    return updateOne(
      this.rows('offers', session),
      {
        _id: input.programId,
        currency:
          input.storedCurrency === undefined ? null : input.storedCurrency,
        $nor: [
          {
            [`${HELD}.currency`]: input.currency,
            [`${HELD}.kept`]: input.kept,
          },
        ],
      },
      {
        $set: {
          [HELD]: {
            currency: input.currency,
            kept: input.kept,
            since: new Date(),
          },
        },
      },
    ).matched;
  }

  async findCapPrograms(input: {
    offerId: number;
    sources: readonly (string | null)[];
  }): Promise<CapCurrencyProgramRow[]> {
    return this.rows('offers')
      .filter((each) =>
        mongoFilterMatches(each, {
          offer_id: input.offerId,
          source: { $in: [...input.sources] },
        }),
      )
      .map((each) => project(each, CAP_PROGRAM_FIELDS));
  }

  async claimHeldMark(
    record: HeldCurrencyRecord,
    mark: HeldCurrencyMark,
    at: Date,
  ): Promise<boolean> {
    const field = `${HELD}.${mark}`;
    return updateOne(
      this.rows('offers'),
      { ...heldRecordFilter(record), [field]: { $in: [null] } },
      { $set: { [field]: at } },
    ).matched;
  }

  async releaseHeldMark(
    record: HeldCurrencyRecord,
    mark: HeldCurrencyMark,
    at: Date,
  ): Promise<void> {
    const field = `${HELD}.${mark}`;
    updateOne(
      this.rows('offers'),
      { ...heldRecordFilter(record), [field]: at },
      { $unset: { [field]: 1 } },
    );
  }

  async findLiveMintTarget(input: {
    source: string;
    offerId: number;
    merchantId: number;
  }): Promise<MintTargetRow | null> {
    const sourceFilter: Doc =
      input.source === 'involve'
        ? { $or: [{ source: 'involve' }, { source: { $exists: false } }] }
        : { source: input.source };
    const row = this.rows('offers').find((each) =>
      mongoFilterMatches(each, {
        ...sourceFilter,
        offer_id: input.offerId,
        merchant_id: input.merchantId,
        ...ACTIVE_OFFER_FILTER,
      }),
    );
    return row ? (project(row, MINT_TARGET_FIELDS) as MintTargetRow) : null;
  }

  async findMintTargetSource(input: {
    offerId: number;
    merchantId: number;
  }): Promise<{ _id?: unknown; source?: string | null } | null> {
    const row = this.rows('offers').find((each) =>
      mongoFilterMatches(each, {
        offer_id: input.offerId,
        merchant_id: input.merchantId,
      }),
    );
    return row ? project(row, ['source']) : null;
  }

  async findAutoReturnCandidates(input: {
    network: AutoReturnNetwork;
    offerIds: readonly number[];
    reasons: readonly PartnerHiddenReason[];
    now: Date;
    limit: number;
  }): Promise<AutoReturnCandidateRow[]> {
    const ids = [...input.offerIds];
    const andClauses: Doc[] = [
      {
        $or: [{ offer_id: { $in: ids } }, { provider_offer_id: { $in: ids } }],
      },
      { partner_hidden_reason: { $in: [...input.reasons] } },
    ];
    if (input.network === 'involve') {
      andClauses.push(mintCircuitNotOpen(input.now));
    }
    const filter = {
      ...liveRowFilter(input.network),
      partner_availability: 'unavailable',
      tracking_link: { $type: 'string' },
      $and: andClauses,
    };
    return this.rows('offers')
      .filter((each) => mongoFilterMatches(each, filter))
      .sort(
        (a, b) =>
          probedAt(a) - probedAt(b) ||
          String(a._id).localeCompare(String(b._id)),
      )
      .slice(0, input.limit)
      .map((each) => project(each, CANDIDATE_FIELDS) as AutoReturnCandidateRow);
  }

  async returnHiddenProgramme(input: {
    network: AutoReturnNetwork;
    id: Types.ObjectId;
    reason: PartnerHiddenReason;
    observation: InvolveTrackingHopObservation;
    actor: CatalogueActor;
    now: Date;
  }): Promise<boolean> {
    const unchanged: Doc = {
      _id: input.id,
      ...liveRowFilter(input.network),
      partner_availability: 'unavailable',
      partner_hidden_reason: input.reason,
    };
    if (input.network === 'involve') {
      unchanged.$and = [mintCircuitNotOpen(input.now)];
    }
    return updateOne(this.rows('offers'), unchanged, {
      $set: {
        partner_availability: 'available',
        ...PARTNER_HIDDEN_CLEARED,
        ...trackingHopPersistFields(input.observation, input.now),
        ...appliedByFields(input.actor, input.now),
      },
    }).matched;
  }

  async saveTrackingHopCheck(
    id: Types.ObjectId,
    observation: InvolveTrackingHopObservation,
    now: Date,
  ): Promise<void> {
    updateOne(
      this.rows('offers'),
      { _id: id },
      { $set: trackingHopPersistFields(observation, now) },
    );
  }

  async readAutoReturnStamp(
    id: Types.ObjectId,
  ): Promise<AutoReturnStampRow | null> {
    const row = this.rows('offers').find((each) =>
      mongoFilterMatches(each, { _id: id }),
    );
    return row ? project(row, STAMP_FIELDS) : null;
  }

  async findBackupPrimary(input: {
    source: string;
    offerId: number;
    merchantId: number;
    maxTimeMs: number;
  }): Promise<BackupLinkRow | null> {
    const sourceFilter: Doc =
      input.source === 'involve'
        ? { $or: [{ source: 'involve' }, { source: { $exists: false } }] }
        : { source: input.source };
    const row = this.rows('offers').find((each) =>
      mongoFilterMatches(each, {
        ...sourceFilter,
        offer_id: input.offerId,
        merchant_id: input.merchantId,
      }),
    );
    return row ? (project(row, BACKUP_PRIMARY_FIELDS) as BackupLinkRow) : null;
  }

  async anyRowRefusesCashback(input: {
    source: string;
    programmeIds: readonly number[];
    maxTimeMs: number;
  }): Promise<boolean> {
    return this.rows('offers').some((each) =>
      mongoFilterMatches(each, {
        source: {
          $in: input.source === 'involve' ? ['involve', null] : [input.source],
        },
        cashback_allowed: false,
        $or: input.programmeIds.flatMap((id) => [
          { offer_id: id },
          { provider_offer_id: id },
        ]),
      }),
    );
  }

  async findBackupCandidates(input: {
    brandId: Types.ObjectId;
    excludeId: Types.ObjectId;
    sources: readonly string[];
    limit: number;
    maxTimeMs: number;
  }): Promise<BackupLinkRow[]> {
    const sources = [...input.sources];
    const candidateSource: Doc = sources.includes('involve')
      ? {
          $or: [{ source: { $in: sources } }, { source: { $exists: false } }],
        }
      : { source: { $in: sources } };
    return this.rows('offers')
      .filter((each) =>
        mongoFilterMatches(each, {
          brand_id: input.brandId,
          _id: { $ne: input.excludeId },
          ...candidateSource,
          ...ACTIVE_OFFER_FILTER,
        }),
      )
      .slice(0, input.limit)
      .map((each) => project(each, BACKUP_CANDIDATE_FIELDS) as BackupLinkRow);
  }

  async findBrandMainLinks(
    brandId: Types.ObjectId,
    _maxTimeMs: number,
  ): Promise<{ _id?: unknown; main_links?: BrandMainLink[] } | null> {
    const row = this.rows('brands').find((each) =>
      mongoFilterMatches(each, { _id: brandId }),
    );
    return row ? project(row, ['main_links']) : null;
  }

  async findWaitingInvolveProgrammes(
    offerIds: readonly number[],
  ): Promise<AutoLiveCandidateRow[]> {
    return this.rows('offers')
      .filter((each) =>
        mongoFilterMatches(each, {
          ...WAITING_ROW,
          offer_id: { $in: [...offerIds] },
        }),
      )
      .sort((a, b) => String(a._id).localeCompare(String(b._id)))
      .map((each) => project(each, AUTO_LIVE_FIELDS) as AutoLiveCandidateRow);
  }

  async takeWaitingProgrammeLive(id: Types.ObjectId): Promise<boolean> {
    return updateOne(
      this.rows('offers'),
      { _id: id, ...WAITING_ROW },
      { $set: { status: 'approved', disabled: false } },
    ).matched;
  }

  async findBrandLogos(ids: readonly string[]): Promise<BrandLogoRow[]> {
    // Mongoose casts each string id to an ObjectId before the query.
    const wanted = ids.map((id) => new Types.ObjectId(id));
    return this.rows('brands')
      .filter((each) => mongoFilterMatches(each, { _id: { $in: wanted } }))
      .map((each) => project(each, BRAND_LOGO_FIELDS) as BrandLogoRow);
  }

  async findRateRefreshCandidates(
    sources: readonly string[],
  ): Promise<MultiLinkCandidate[]> {
    return this.rows('offers')
      .filter((each) =>
        mongoFilterMatches(each, {
          ...ACTIVE_OFFER_FILTER,
          source: { $in: [...sources] },
          brand_id: { $ne: null },
        }),
      )
      .map((each) => copy(each) as unknown as MultiLinkCandidate);
  }

  async saveRateRefresh(
    id: unknown,
    patch: Record<string, unknown>,
  ): Promise<void> {
    updateOne(this.rows('offers'), { _id: id }, { $set: patch });
  }

  /**
   * The adapter hands its FeeRate model to the shared helper; the stand-in
   * hands it the same `findOne().lean()` over its fee rows, so the switch,
   * the fallback and the logged failures are the helper's on both legs.
   */
  rateRefreshFeePercent(): Promise<number | undefined> {
    const fees = this.hasFeeStructure
      ? {
          findOne: () => ({
            lean: async () => copy(this.rows('fees')[0] ?? null),
          }),
        }
      : undefined;
    return manualFeeFlagPercent(fees);
  }

  readRateRefreshFeeBefore(
    id: unknown,
    feePercent: number | undefined,
  ): Promise<Record<string, unknown> | null> {
    const offers = {
      findOne: (filter: Record<string, unknown>) => ({
        select: (fields: string) => ({
          lean: async () => {
            const row = this.rows('offers').find((each) =>
              mongoFilterMatches(each, filter),
            );
            return row ? project(row, fields.split(' ')) : null;
          },
        }),
      }),
    };
    return manualFeeFlagBefore(offers, { _id: id }, feePercent);
  }
}

describeAffiliateCataloguePortContract(
  'in-memory stand-in',
  (): AffiliateCatalogueContractHarness => {
    const store = new StandInStore();
    return {
      port: () => new StandInAffiliateCataloguePort(store),
      broken: () => new StandInAffiliateCataloguePort(store, true),
      noFeeStructure: () =>
        new StandInAffiliateCataloguePort(store, false, false),
      reset: async () => store.reset(),
      seedOffer: async (doc) => {
        store.offers.push(copy(doc));
      },
      seedBaseline: async (doc) => {
        store.baselines.push(copy(doc));
      },
      seedBrand: async (doc) => {
        store.brands.push(copy(doc));
      },
      seedFee: async (doc) => {
        store.fees.push(copy(doc));
      },
      patchOffer: async (_id, patch, session) => {
        updateOne(store.rows('offers', session), { _id }, { $set: patch });
      },
      offers: async (session) =>
        store.rows('offers', session).map((row) => copy(row)),
      baselines: async () => store.baselines.map((row) => copy(row)),
      transactions: () => true,
      abortedTransaction: async (work) => {
        const session = {
          id: Symbol('stand-in session'),
        } as unknown as ClientSession;
        store.begin(session);
        try {
          await work(session);
        } finally {
          store.abort(session);
        }
      },
    };
  },
);
