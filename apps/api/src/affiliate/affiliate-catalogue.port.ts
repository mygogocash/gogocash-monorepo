import type { ClientSession, Types } from 'mongoose';

import type { AdminV2MaxCapCurrency } from '@gogocash/contracts';
import type { TransactionToken } from 'src/data-access/transaction.port';
import type { BrandMainLink } from 'src/brand/schemas/brand.schema';
import type { InvolveTrackingHopObservation } from 'src/involve/involve-tracking-hop';
import type {
  Offer,
  PartnerHiddenReason,
} from 'src/offer/schemas/offer.schema';

import type { AutoReturnNetwork } from './catalogue-auto-return.service';
import type { MultiLinkCandidate } from './multi-link-brands';
import type {
  CatalogueActor,
  CatalogueSweepSource,
  FeedVerdict,
} from './catalogue-visibility';

/**
 * A programme the hide sweep matched that was not hidden yet, as stored: the
 * fields the audit trail and the email read from it.
 */
export type CatalogueSweepRow = {
  _id: Types.ObjectId;
  offer_id?: number;
  source?: string | null;
  brand_id?: unknown;
  offer_name?: string;
  offer_name_display?: string;
  status?: string;
  disabled?: boolean;
  cashback_allowed?: boolean | null;
};

/**
 * One catalogue row of a purchase's programme, as the cap-currency hold reads
 * it: `_id` and whichever of the four fields the row stores.
 */
export type CapCurrencyProgramRow = {
  _id?: unknown;
  currency?: unknown;
  cap_currency?: unknown;
  max_cap?: unknown;
  upsize_max_cap?: unknown;
};

/** The two marks a held-currency record carries once claimed. */
export type HeldCurrencyMark = 'entry_at' | 'reported_at';

/**
 * A program's held-currency record, by what it holds: the partner's code
 * (`currency`) and the program's own code it kept (`kept`).
 */
export type HeldCurrencyRecord = {
  programId: unknown;
  currency: string | undefined;
  kept: string | undefined;
};

/**
 * The catalogue row a mint resolves to: the seven fields the mint and the
 * status read select, typed as the read before the move typed them. A
 * legacy Involve row stored without a source comes back without one.
 */
export type MintTargetRow = Pick<
  Offer,
  | 'source'
  | 'offer_id'
  | 'merchant_id'
  | 'preview_url'
  | 'tracking_link'
  | 'merchant_domains'
  | 'shop_now_url'
> & { _id?: unknown };

/** A hidden programme the auto-return may bring back, as stored. */
export type AutoReturnCandidateRow = {
  _id: Types.ObjectId;
  source?: string | null;
  offer_id?: number;
  offer_name?: string;
  offer_name_display?: string;
  tracking_link?: string;
  cashback_allowed?: boolean | null;
  commission_store?: unknown;
  product_type?: unknown;
  partner_hidden_reason?: PartnerHiddenReason | null;
  partner_hidden_was_live?: boolean | null;
  consecutive_mint_failures?: number | null;
  mint_circuit_last_failure_at?: Date | null;
};

/** The three fields that show whether an auto-return write landed. */
export type AutoReturnStampRow = {
  partner_availability?: unknown;
  tracking_liveness_applied_by_id?: unknown;
  tracking_liveness_applied_at?: unknown;
};

/**
 * #6398 Part 7c: a catalogue row as the backup partner reads it, the primary
 * row and each candidate. Each read selects its own fields; a field the row
 * does not store is absent.
 */
export type BackupLinkRow = {
  _id: Types.ObjectId;
  brand_id?: Types.ObjectId | null;
  source?: string | null;
  offer_id?: unknown;
  merchant_id?: unknown;
  offer_name?: unknown;
  countries?: string | null;
  countries_iso?: string[] | null;
  is_global?: boolean;
  tracking_link?: unknown;
  provider_offer_id?: unknown;
};

/** A waiting Involve programme the auto-live may take live, as stored. */
export type AutoLiveCandidateRow = {
  _id: Types.ObjectId;
  source?: unknown;
  offer_id?: unknown;
  brand_id?: Types.ObjectId | null;
  cashback_allowed?: unknown;
  partner_availability?: unknown;
  tracking_link?: unknown;
  commission_store?: unknown;
  product_type?: unknown;
};

/** A brand's on switch and its logo and banner fields, as stored. */
export type BrandLogoRow = { _id: Types.ObjectId; disabled?: boolean } & Record<
  string,
  unknown
>;

/**
 * The store behind catalogue visibility and the cap-currency guard (#6398
 * Part 7a), and, since Part 7b, the mint target read of
 * `affiliate-tracking.service.ts` and the catalogue auto-return, and, since
 * Part 7c, the backup partner and the programme auto-live, and, since Part
 * 8, the multi-link rate refresh. The helpers
 * `catalogue-visibility.ts` and `cap-currency-guard.ts` make every store call
 * through this port; InvolveModule, OptimiseModule, AccesstradeModule and
 * AffiliateModule provide it, and InvolveService, the Optimise and
 * AccessTrade adapters, FlaggedProgrammeHoldService, AffiliateTrackingService
 * CatalogueAutoReturnService, BackupPartnerResolver,
 * ProgrammeAutoLiveService and MultiLinkRateRefreshService take it by
 * injection.
 *
 * Every method rethrows a store error as the store raised it, except the two
 * Manual fee flag reads of Part 8, which log and answer nothing, as the
 * shared helpers in `offer/program-fee-mode.ts` always have. The helpers
 * decide what a failure means: the baseline read fails closed, the baseline
 * write and the held marks log and carry on, and every other call rethrows.
 */
export abstract class AffiliateCataloguePort {
  /**
   * The last good list size stored for `source`, exactly as stored, or
   * undefined when there is no row for it or the row has no count.
   */
  abstract readFeedBaseline(source: CatalogueSweepSource): Promise<unknown>;

  /**
   * Saves a finished run's verdict for `source`, creating its row if needed.
   * A good run stores `last_good_count` and `last_good_at`; a refused run
   * stores `last_refused_count`, `last_refused_at` and `last_refused_why`
   * beside them and leaves the good run in place. A `baseline_unavailable`
   * refusal stores nothing.
   */
  abstract recordFeedVerdict(
    source: CatalogueSweepSource,
    verdict: FeedVerdict,
    now: Date,
  ): Promise<void>;

  /**
   * The hide sweep, in three writes on `session` when given:
   *  1. the rows `filter` matches that are not hidden yet and are live
   *     (`ACTIVE_OFFER_FILTER`) get `patch` and the saved reason, marked
   *     `partner_hidden_was_live: true`;
   *  2. the other rows `filter` matches that are not hidden yet get the same,
   *     marked `partner_hidden_was_live: false`;
   *  3. every row `filter` matches gets `patch` alone.
   *
   * Answers the rows that were not hidden yet when the sweep read them.
   */
  abstract hideProgrammesMissingFromFeed(input: {
    filter: Record<string, unknown>;
    patch: Record<string, unknown>;
    actor: CatalogueActor;
    now: Date;
    session?: ClientSession | TransactionToken;
  }): Promise<CatalogueSweepRow[]>;

  /** Removes the program's held-currency record, if it has one. */
  abstract clearPartnerCurrencyHeld(
    programId: unknown,
    session?: ClientSession | TransactionToken,
  ): Promise<void>;

  /**
   * Writes the partner's currency only while the program, as stored now, has
   * no cap (neither `max_cap` nor `upsize_max_cap` above 0), and then drops
   * its recorded cap currency and its held-currency record. Answers whether
   * the program matched.
   */
  abstract writeGuardedCurrency(
    programId: unknown,
    partnerCurrency: unknown,
    session?: ClientSession | TransactionToken,
  ): Promise<boolean>;

  /**
   * Records the currency the program's caps were typed in, only while none
   * is recorded (missing or null). Answers whether it was written.
   */
  abstract recordCapCurrency(
    programId: unknown,
    capCurrency: AdminV2MaxCapCurrency,
    session?: ClientSession | TransactionToken,
  ): Promise<boolean>;

  /**
   * Records the partner currency the guard keeps out (`currency`, `kept`, and
   * `since`, the time of the call), only while the program still has the
   * currency the sync read (`storedCurrency`; undefined or null matches a
   * program stored without one) and does not already hold this same change.
   * Answers whether it was written.
   */
  abstract recordPartnerCurrencyHeld(
    input: {
      programId: unknown;
      storedCurrency: unknown;
      currency: string;
      kept: string;
    },
    session?: ClientSession | TransactionToken,
  ): Promise<boolean>;

  /**
   * The catalogue rows with `offerId` whose source is one of `sources` (a
   * `null` entry also takes a row stored without a source).
   */
  abstract findCapPrograms(input: {
    offerId: number;
    sources: readonly (string | null)[];
  }): Promise<CapCurrencyProgramRow[]>;

  /**
   * Sets `mark` to `at` on the record, only while the record still holds this
   * change and the mark is not set (missing or null). Answers whether this
   * call set it.
   */
  abstract claimHeldMark(
    record: HeldCurrencyRecord,
    mark: HeldCurrencyMark,
    at: Date,
  ): Promise<boolean>;

  /**
   * Removes `mark` from the record, only while it is still the one set at
   * `at`, so a later claim by another run is kept.
   */
  abstract releaseHeldMark(
    record: HeldCurrencyRecord,
    mark: HeldCurrencyMark,
    at: Date,
  ): Promise<void>;

  /**
   * The live row a mint for `source` would use: `offerId` and `merchantId`,
   * past `ACTIVE_OFFER_FILTER`, and for `involve` also a row stored without a
   * source. Null when there is none.
   */
  abstract findLiveMintTarget(input: {
    source: string;
    offerId: number;
    merchantId: number;
  }): Promise<MintTargetRow | null>;

  /**
   * Any row with `offerId` and `merchantId`, whatever its source or state,
   * with only its `source`. The mint reads it after a miss, to say why it
   * refuses. Null when there is none.
   */
  abstract findMintTargetSource(input: {
    offerId: number;
    merchantId: number;
  }): Promise<{ _id?: unknown; source?: string | null } | null>;

  /**
   * The hidden programmes of `network` the auto-return may bring back, at
   * most `limit`: live (on, approved, cashback allowed),
   * hidden as `partner_availability: 'unavailable'` for one of `reasons`,
   * with a string tracking link, listed again under `offerIds` (as the
   * catalogue id or the relinked `provider_offer_id`) and, for Involve,
   * whose mint circuit is not open at `now`. Oldest link check first, a row
   * never checked first of all, then by `_id`.
   */
  abstract findAutoReturnCandidates(input: {
    network: AutoReturnNetwork;
    offerIds: readonly number[];
    reasons: readonly PartnerHiddenReason[];
    now: Date;
    limit: number;
  }): Promise<AutoReturnCandidateRow[]>;

  /**
   * Brings the programme back (`available`, the saved reason cleared, the
   * link check and the actor's stamp at `now`), only while it is still live,
   * hidden for `reason` and, for Involve, its mint circuit is not open at
   * `now`. Answers whether the row matched.
   */
  abstract returnHiddenProgramme(input: {
    network: AutoReturnNetwork;
    id: Types.ObjectId;
    reason: PartnerHiddenReason;
    observation: InvolveTrackingHopObservation;
    actor: CatalogueActor;
    now: Date;
  }): Promise<boolean>;

  /** Saves the link check of a programme that stays hidden. */
  abstract saveTrackingHopCheck(
    id: Types.ObjectId,
    observation: InvolveTrackingHopObservation,
    now: Date,
  ): Promise<void>;

  /** The row's availability and its last applied stamp, or null. */
  abstract readAutoReturnStamp(
    id: Types.ObjectId,
  ): Promise<AutoReturnStampRow | null>;

  /**
   * #6398 Part 7c. The primary row of a backup lookup: `offerId` and
   * `merchantId` of `source`, whatever its state, and for `involve` also a
   * row stored without a source. The read stops at `maxTimeMs`. Null when
   * there is none.
   */
  abstract findBackupPrimary(input: {
    source: string;
    offerId: number;
    merchantId: number;
    maxTimeMs: number;
  }): Promise<BackupLinkRow | null>;

  /**
   * Whether any row of `source` (for `involve` also a row stored without a
   * source) records "Partner allows cashback: No" (`cashback_allowed: false`)
   * under one of `programmeIds`, as its offer id or as the programme it
   * wraps (`provider_offer_id`). The read stops at `maxTimeMs`.
   */
  abstract anyRowRefusesCashback(input: {
    source: string;
    programmeIds: readonly number[];
    maxTimeMs: number;
  }): Promise<boolean>;

  /**
   * At most `limit` live rows (`ACTIVE_OFFER_FILTER`) of `brandId` other than
   * `excludeId`, whose source is one of `sources`; when `sources` holds
   * `involve`, a row stored without a source counts as one. The read stops at
   * `maxTimeMs`. In the store's natural order: the caller ranks them.
   */
  abstract findBackupCandidates(input: {
    brandId: Types.ObjectId;
    excludeId: Types.ObjectId;
    sources: readonly string[];
    limit: number;
    maxTimeMs: number;
  }): Promise<BackupLinkRow[]>;

  /**
   * The brand's picked main links, whatever the brand's state. The read stops
   * at `maxTimeMs`. Null when there is no such brand.
   */
  abstract findBrandMainLinks(
    brandId: Types.ObjectId,
    maxTimeMs: number,
  ): Promise<{ _id?: unknown; main_links?: BrandMainLink[] } | null>;

  /**
   * The waiting Involve programmes listed under `offerIds`: managed by the
   * sync, `pending_review`, off and never reviewed by a person (a missing
   * `reviewed_at` counts as never), by `_id`. No time limit.
   */
  abstract findWaitingInvolveProgrammes(
    offerIds: readonly number[],
  ): Promise<AutoLiveCandidateRow[]>;

  /**
   * Takes the programme live (`approved` and on), only while it is still
   * waiting as `findWaitingInvolveProgrammes` reads it. Answers whether the
   * row matched.
   */
  abstract takeWaitingProgrammeLive(id: Types.ObjectId): Promise<boolean>;

  /**
   * The brands with these ids, whatever their state, with the on switch and
   * the logo and banner fields. No time limit.
   */
  abstract findBrandLogos(ids: readonly string[]): Promise<BrandLogoRow[]>;

  /**
   * #6398 Part 8. Every live row (`ACTIVE_OFFER_FILTER`) whose source is one
   * of `sources` and that has a brand (`brand_id` neither missing nor null),
   * whole, as stored. No sort, projection, limit or time limit.
   */
  abstract findRateRefreshCandidates(
    sources: readonly string[],
  ): Promise<MultiLinkCandidate[]>;

  /**
   * Sets each field of `patch` on the row with `id`, and nothing else. No
   * upsert: an unknown id writes nothing and is not reported.
   */
  abstract saveRateRefresh(
    id: unknown,
    patch: Record<string, unknown>,
  ): Promise<void>;

  /**
   * Fee Structure's `system` percent for the Manual fee flag (#4969), with
   * the member-rate rule's fallback when no fee row is usable. Undefined
   * while PROGRAM_MANUAL_FEE_ENABLED is not `1` (nothing is read), and,
   * logged, when the store has no fee structure or its read fails.
   */
  abstract rateRefreshFeePercent(): Promise<number | undefined>;

  /**
   * The row with `id` as the flag's before: its id, brand, source, offer id
   * and the fields the flag reads. Null when `feePercent` is undefined
   * (nothing is read), for an unknown id, and, logged, when the read fails.
   */
  abstract readRateRefreshFeeBefore(
    id: unknown,
    feePercent: number | undefined,
  ): Promise<Record<string, unknown> | null>;
}
