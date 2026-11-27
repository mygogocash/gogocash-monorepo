import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Model } from 'mongoose';

import type { AdminV2MaxCapCurrency } from '@gogocash/contracts';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { Offer } from 'src/offer/schemas/offer.schema';

import {
  AffiliateCataloguePort,
  type CapCurrencyProgramRow,
  type CatalogueSweepRow,
  type HeldCurrencyMark,
  type HeldCurrencyRecord,
} from './affiliate-catalogue.port';
import { PARTNER_CURRENCY_HELD_FIELD } from './cap-currency-guard';
import {
  isFeedRefused,
  partnerHiddenFields,
  type CatalogueActor,
  type CatalogueSweepSource,
  type FeedVerdict,
} from './catalogue-visibility';
import { PartnerFeedBaseline } from './schemas/partner-feed-baseline.schema';

/**
 * The Offer model calls this adapter makes, read loosely: the filters and
 * updates are built here, call for call as `catalogue-visibility.ts` and
 * `cap-currency-guard.ts` sent them before #6398 Part 7a. Each call looks the
 * method up on the model when it runs, so a spec's spy on the model sees it.
 */
type OfferCalls = {
  find(
    filter: Record<string, unknown>,
    projection: unknown,
    ...sessionExtra: { session?: ClientSession }[]
  ): { lean(): PromiseLike<unknown[]> };
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): PromiseLike<{ matchedCount?: number } | null | undefined>;
  updateMany(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    ...sessionExtra: { session?: ClientSession }[]
  ): PromiseLike<unknown>;
};

/** The hide sweep hands a session as a trailing argument, or none at all. */
function sessionExtra(session?: ClientSession): { session?: ClientSession }[] {
  return session ? [{ session }] : [];
}

/** The guard's writes take `{ session }`, or `{}` without one. */
function sessionOptions(session?: ClientSession): Record<string, unknown> {
  return session ? { session } : {};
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
 * move: the same filters, projections, updates, options and order. A store
 * error is rethrown as the driver raised it.
 */
@Injectable()
export class MongoAffiliateCatalogueAdapter extends AffiliateCataloguePort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(PartnerFeedBaseline.name)
    private readonly feedBaselines: Model<PartnerFeedBaseline>,
  ) {
    super();
  }

  private offers(): OfferCalls {
    return this.offerModel as unknown as OfferCalls;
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
    session?: ClientSession;
  }): Promise<CatalogueSweepRow[]> {
    const extra = sessionExtra(input.session);
    const newlyHidden = (await this.offers()
      .find(
        { ...input.filter, partner_availability: { $ne: 'unavailable' } },
        SWEEP_PROJECTION,
        ...extra,
      )
      .lean()) as CatalogueSweepRow[] | undefined;
    const rows = Array.isArray(newlyHidden) ? newlyHidden : [];
    if (rows.length > 0) {
      const ids = rows.map((row) => row._id);
      await this.offers().updateMany(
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
      await this.offers().updateMany(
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
    await this.offers().updateMany(
      input.filter,
      { $set: input.patch },
      ...extra,
    );
    return rows;
  }

  async clearPartnerCurrencyHeld(
    programId: unknown,
    session?: ClientSession,
  ): Promise<void> {
    await this.offers().updateOne(
      { _id: programId },
      { $unset: { [PARTNER_CURRENCY_HELD_FIELD]: 1 } },
      sessionOptions(session),
    );
  }

  async writeGuardedCurrency(
    programId: unknown,
    partnerCurrency: unknown,
    session?: ClientSession,
  ): Promise<boolean> {
    return matched(
      await this.offers().updateOne(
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
    session?: ClientSession,
  ): Promise<boolean> {
    return matched(
      await this.offers().updateOne(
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
    session?: ClientSession,
  ): Promise<boolean> {
    return matched(
      await this.offers().updateOne(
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
    return (await this.offers()
      .find(
        { offer_id: input.offerId, source: { $in: [...input.sources] } },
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
      await this.offers().updateOne(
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
    await this.offers().updateOne(
      { ...heldRecordFilter(record), [field]: at },
      { $unset: { [field]: 1 } },
    );
  }
}

/**
 * The catalogue port on MongoDB. InvolveModule, OptimiseModule and
 * AccesstradeModule each list it; each registers the Offer and
 * PartnerFeedBaseline models it injects.
 */
export const AFFILIATE_CATALOGUE_PORT_PROVIDER: Provider = {
  provide: AffiliateCataloguePort,
  useClass: MongoAffiliateCatalogueAdapter,
};
