import type { ClientSession, Types } from 'mongoose';

import type { AdminV2MaxCapCurrency } from '@gogocash/contracts';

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
 * The store behind catalogue visibility and the cap-currency guard (#6398
 * Part 7a). `catalogue-visibility.ts` and `cap-currency-guard.ts` make every
 * store call through this port; InvolveModule, OptimiseModule and
 * AccesstradeModule provide it, and InvolveService, the Optimise and
 * AccessTrade adapters and FlaggedProgrammeHoldService take it by injection.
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
}
