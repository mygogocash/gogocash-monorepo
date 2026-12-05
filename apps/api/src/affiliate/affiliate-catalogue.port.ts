import type { ClientSession, Types } from 'mongoose';

import type { AdminV2MaxCapCurrency } from '@gogocash/contracts';
import type { InvolveTrackingHopObservation } from 'src/involve/involve-tracking-hop';
import type {
  Offer,
  PartnerHiddenReason,
} from 'src/offer/schemas/offer.schema';

import type { AutoReturnNetwork } from './catalogue-auto-return.service';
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
 * The store behind catalogue visibility and the cap-currency guard (#6398
 * Part 7a), and, since Part 7b, the mint target read of
 * `affiliate-tracking.service.ts` and the catalogue auto-return. The helpers
 * `catalogue-visibility.ts` and `cap-currency-guard.ts` make every store call
 * through this port; InvolveModule, OptimiseModule, AccesstradeModule and
 * AffiliateModule provide it, and InvolveService, the Optimise and
 * AccessTrade adapters, FlaggedProgrammeHoldService, AffiliateTrackingService
 * and CatalogueAutoReturnService take it by injection.
 *
 * Every method rethrows a store error as the store raised it. The helpers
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
    session?: ClientSession;
  }): Promise<CatalogueSweepRow[]>;

  /** Removes the program's held-currency record, if it has one. */
  abstract clearPartnerCurrencyHeld(
    programId: unknown,
    session?: ClientSession,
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
    session?: ClientSession,
  ): Promise<boolean>;

  /**
   * Records the currency the program's caps were typed in, only while none
   * is recorded (missing or null). Answers whether it was written.
   */
  abstract recordCapCurrency(
    programId: unknown,
    capCurrency: AdminV2MaxCapCurrency,
    session?: ClientSession,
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
    session?: ClientSession,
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
}
