import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import {
  type ClientSession,
  type Model,
  type QueryOptions,
  Types,
} from 'mongoose';

import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { Offer } from 'src/offer/schemas/offer.schema';

import type { CapCurrencySwitch } from './cap-currency-guard';
import type {
  CatalogueActor,
  CatalogueSweepSource,
  FeedVerdict,
} from './catalogue-visibility';
import {
  isFeedRefused,
  partnerHiddenFields,
} from './catalogue-visibility';
import {
  PartnerFeedBaseline,
} from './schemas/partner-feed-baseline.schema';
import { AffiliateCataloguePort } from './affiliate-catalogue.port';

/** Cap-currency and catalogue sync pass a model that can run compare-and-sets. */
export type CapCurrencyWriter = {
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): PromiseLike<{ matchedCount?: number } | null | undefined>;
};

/** The mismatch read shape a loose Offer model still satisfies. */
export type CapCurrencyProgramReader = {
  find(
    filter: Record<string, unknown>,
    projection: Record<string, 1>,
  ): { lean(): PromiseLike<unknown[]> };
};

export type OfferSweepModel = {
  find(
    filter: Record<string, unknown>,
    projection?: string,
    ...sessionExtra: { session?: ClientSession }[]
  ): { lean(): PromiseLike<unknown[]> };
  updateMany(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    ...sessionExtra: { session?: ClientSession }[]
  ): PromiseLike<unknown>;
};

type HideSweepCandidate = {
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

function sessionExtra(session?: ClientSession): { session?: ClientSession }[] {
  return session ? [{ session }] : [];
}

/** Baseline read: one document or null. Errors propagate to the helper's try/catch. */
export async function mongoReadFeedBaselineDoc(
  model: Model<PartnerFeedBaseline>,
  source: CatalogueSweepSource,
): Promise<{ last_good_count?: unknown } | null> {
  return model
    .findOne({ _id: source })
    .lean<{ last_good_count?: unknown } | null>()
    .exec();
}

/** Baseline verdict upsert. Errors propagate to the helper's try/catch. */
export async function mongoRecordFeedVerdict(
  model: Model<PartnerFeedBaseline>,
  source: CatalogueSweepSource,
  verdict: FeedVerdict,
  now: Date,
  $set: Record<string, unknown>,
): Promise<void> {
  await model.updateOne({ _id: source }, { $set }, { upsert: true }).exec();
}

/** Candidate rows and three sweep writes; returns the newly-hidden candidates. */
export async function mongoHideProgrammesMissingFromFeed(input: {
  offerModel: OfferSweepModel;
  filter: Record<string, unknown>;
  patch: Record<string, unknown>;
  actor: CatalogueActor;
  now: Date;
  session?: ClientSession;
}): Promise<HideSweepCandidate[]> {
  const extra = sessionExtra(input.session);
  const newlyHidden = (await input.offerModel
    .find(
      { ...input.filter, partner_availability: { $ne: 'unavailable' } },
      '_id offer_id source brand_id offer_name offer_name_display status disabled cashback_allowed',
      ...extra,
    )
    .lean()) as HideSweepCandidate[] | undefined;
  const rows = Array.isArray(newlyHidden) ? newlyHidden : [];
  if (rows.length > 0) {
    const ids = rows.map((row) => row._id);
    await input.offerModel.updateMany(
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
    await input.offerModel.updateMany(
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
  await input.offerModel.updateMany(
    input.filter,
    { $set: input.patch },
    ...extra,
  );
  return rows;
}

export const PROGRAM_HAS_NO_CAP_FILTER = {
  max_cap: { $not: { $gt: 0 } },
  upsize_max_cap: { $not: { $gt: 0 } },
} as const;

export const PARTNER_CURRENCY_HELD_FIELD = 'partner_currency_held';
const CAP_CURRENCY_FIELD = 'cap_currency';

function storedCurrencyFilter(value: unknown): unknown {
  return value === undefined ? null : value;
}

export async function mongoCapUnsetHeld(
  offers: CapCurrencyWriter,
  beforeId: unknown,
  options: Record<string, unknown>,
): Promise<void> {
  await offers.updateOne(
    { _id: beforeId },
    { $unset: { [PARTNER_CURRENCY_HELD_FIELD]: 1 } },
    options,
  );
}

export async function mongoCapGuardedCurrencyWrite(
  offers: CapCurrencyWriter,
  beforeId: unknown,
  partnerCurrency: unknown,
  options: Record<string, unknown>,
): Promise<{ matchedCount?: number } | null | undefined> {
  return offers.updateOne(
    { _id: beforeId, ...PROGRAM_HAS_NO_CAP_FILTER },
    {
      $set: { currency: partnerCurrency },
      $unset: {
        [CAP_CURRENCY_FIELD]: 1,
        [PARTNER_CURRENCY_HELD_FIELD]: 1,
      },
    },
    options,
  );
}

export async function mongoCapRecordCapCurrency(
  offers: CapCurrencyWriter,
  beforeId: unknown,
  capCurrency: string,
  options: Record<string, unknown>,
): Promise<boolean> {
  const written = await offers.updateOne(
    { _id: beforeId, [CAP_CURRENCY_FIELD]: { $in: [null] } },
    { $set: { [CAP_CURRENCY_FIELD]: capCurrency } },
    options,
  );
  return (written?.matchedCount ?? 0) > 0;
}

export async function mongoCapRecordPartnerHeld(
  offers: CapCurrencyWriter,
  before: Record<string, unknown>,
  change: CapCurrencySwitch,
  options: Record<string, unknown>,
): Promise<{ matchedCount?: number } | null | undefined> {
  const { from, to } = change;
  return offers.updateOne(
    {
      _id: before._id,
      currency: storedCurrencyFilter(before.currency),
      $nor: [
        {
          [`${PARTNER_CURRENCY_HELD_FIELD}.currency`]: to,
          [`${PARTNER_CURRENCY_HELD_FIELD}.kept`]: from,
        },
      ],
    },
    {
      $set: {
        [PARTNER_CURRENCY_HELD_FIELD]: {
          currency: to,
          kept: from,
          since: new Date(),
        },
      },
    },
    options,
  );
}

export async function mongoCapFindPrograms(
  offers: CapCurrencyProgramReader,
  filter: Record<string, unknown>,
): Promise<Record<string, unknown>[]> {
  return (await offers
    .find(filter, {
      currency: 1,
      cap_currency: 1,
      max_cap: 1,
      upsize_max_cap: 1,
    })
    .lean()) as Record<string, unknown>[];
}

export async function mongoCapHeldMarkWrite(
  offers: CapCurrencyWriter,
  filter: Record<string, unknown>,
  update: Record<string, unknown>,
): Promise<{ matchedCount?: number } | null | undefined> {
  return offers.updateOne(filter, update);
}

export async function mongoCapHeldMarkUnset(
  offers: CapCurrencyWriter,
  filter: Record<string, unknown>,
  field: string,
): Promise<void> {
  await offers.updateOne(filter, { $unset: { [field]: 1 } });
}

@Injectable()
export class MongoAffiliateCatalogueAdapter extends AffiliateCataloguePort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(PartnerFeedBaseline.name)
    private readonly feedBaselines: Model<PartnerFeedBaseline>,
  ) {
    super();
  }

  readFeedBaseline(
    source: CatalogueSweepSource,
  ): ReturnType<AffiliateCataloguePort['readFeedBaseline']> {
    return mongoReadFeedBaselineDoc(this.feedBaselines, source).then((doc) =>
      doc?.last_good_count,
    );
  }

  recordFeedVerdict(
    source: CatalogueSweepSource,
    verdict: FeedVerdict,
    now: Date,
  ): Promise<void> {
    if (isFeedRefused(verdict) && verdict.why === 'baseline_unavailable') {
      return Promise.resolve();
    }
    const $set = isFeedRefused(verdict)
      ? {
          last_refused_count: verdict.feedCount,
          last_refused_at: now,
          last_refused_why: verdict.why,
        }
      : { last_good_count: verdict.feedCount, last_good_at: now };
    return mongoRecordFeedVerdict(
      this.feedBaselines,
      source,
      verdict,
      now,
      $set,
    );
  }

  hideProgrammesMissingFromFeed(
    input: Omit<
      Parameters<typeof mongoHideProgrammesMissingFromFeed>[0],
      'offerModel'
    >,
  ): Promise<HideSweepCandidate[]> {
    return mongoHideProgrammesMissingFromFeed({
      ...input,
      offerModel: this.offerModel as OfferSweepModel,
    });
  }
}

export const AFFILIATE_CATALOGUE_PORT_PROVIDER: Provider = {
  provide: AffiliateCataloguePort,
  useClass: MongoAffiliateCatalogueAdapter,
};