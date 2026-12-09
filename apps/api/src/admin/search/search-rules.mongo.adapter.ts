import { Injectable, type FactoryProvider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  assertSafeMongoRecord,
  requirePlainString,
} from 'src/common/mongo-query';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';

import { SearchBoostRule } from './schemas/boost-rule.schema';
import {
  SearchRulesPort,
  type OfferMarketsRow,
  type OfferNamesAndMarketsRow,
  type OfferNamesRow,
  type RuleOfferIdRow,
  type SearchRuleFields,
  type SearchRuleRow,
} from './search-rules.port';
import { PostgresSearchRulesAdapter } from './search-rules.postgres.adapter';

type StoredRow = Record<string, unknown>;

/** A lean row as the port answers it: every field as stored, the id as text in its place. */
function withTextId<T>(row: { _id: unknown }): T {
  return { ...row, _id: String(row._id) } as T;
}

/**
 * A written document as the port answers it: what `toObject()` gives, which
 * is what the routes used to send (the schema has no nested path, getter,
 * transform or Map, and hydration adds the defaults of the paths a stored
 * rule lacks, as before), with the document's id as text in its place.
 */
function documentRow<T>(document: { _id: unknown; toObject(): StoredRow }): T {
  return { ...document.toObject(), _id: String(document._id) } as T;
}

/**
 * `SearchRulesPort` on MongoDB (#6402 Part 25b). Each method sends the call
 * `SearchService` sent before the move, call for call: the same model
 * method, filter, projection, update, options and sort, the same lean or
 * hydrated read, and the same `.exec()`. The rule ids it takes are the text
 * of the ObjectIds the service used to build with `requireObjectId`, turned
 * back into the same ObjectIds here; the shop ids go to the model as the
 * service sent them, text that Mongoose casts. The update keeps its answer
 * hydrated, so the schema's casts and defaults apply as before, and answers
 * `toObject()`. Nothing here catches: a store error, a refused write
 * included, reaches the service as the model threw it.
 *
 * The shops belong to the offer module; this adapter reads them as the
 * service did (#6402 question 2, option A).
 */
@Injectable()
export class MongoSearchRulesAdapter extends SearchRulesPort {
  constructor(
    @InjectModel(SearchBoostRule.name)
    private readonly ruleModel: Model<SearchBoostRule>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  async listRules(): Promise<SearchRuleRow[]> {
    const rows = await this.ruleModel
      .find()
      .sort({ updatedAt: -1, createdAt: -1 })
      .lean();
    return rows.map((row) => withTextId<SearchRuleRow>(row));
  }

  async activeRules(): Promise<SearchRuleRow[]> {
    const rows = await this.ruleModel
      .find({ is_active: { $ne: false } })
      .lean();
    return rows.map((row) => withTextId<SearchRuleRow>(row));
  }

  async listBoostRules(): Promise<SearchRuleRow[]> {
    const rows = await this.ruleModel
      .find({
        $or: [{ treatment: 'boost' }, { treatment: { $exists: false } }],
      })
      .sort({ boost_weight: -1 })
      .lean();
    return rows.map((row) => withTextId<SearchRuleRow>(row));
  }

  async rule(id: string): Promise<SearchRuleRow | null> {
    const row = await this.ruleModel
      .findById(new Types.ObjectId(id))
      .lean()
      .exec();
    return row ? withTextId<SearchRuleRow>(row) : null;
  }

  async ruleOfferId(id: string): Promise<RuleOfferIdRow | null> {
    const row = await this.ruleModel
      .findById(new Types.ObjectId(id))
      .select('offer_id')
      .lean();
    return row ? withTextId<RuleOfferIdRow>(row) : null;
  }

  async addRule(fields: SearchRuleFields): Promise<SearchRuleRow> {
    // `fields` goes out as the caller's own object. The answer is built as
    // the service built it before the move: `toObject()`, or a copy of what
    // `create` answered when that has no `toObject`.
    const created = await this.ruleModel.create(fields);
    const plain =
      typeof (created as { toObject?: () => StoredRow }).toObject === 'function'
        ? created.toObject()
        : { ...(created as object) };
    return { ...plain, _id: String(created._id) } as SearchRuleRow;
  }

  async updateRule(
    id: string,
    fields: SearchRuleFields,
  ): Promise<SearchRuleRow | null> {
    const safeId = requirePlainString(id, 'rule id');
    const safeFields = assertSafeMongoRecord(
      fields as unknown as Record<string, unknown>,
      'search rule fields',
    ) as unknown as SearchRuleFields;
    // `fields` goes out as the caller's own object, as the service's patch did.
    const updated = await this.ruleModel.findByIdAndUpdate(
      new Types.ObjectId(safeId),
      { $set: safeFields },
      { returnDocument: 'after' },
    );
    return updated ? documentRow<SearchRuleRow>(updated) : null;
  }

  async deleteRule(id: string): Promise<void> {
    const safeId = requirePlainString(id, 'rule id');
    await this.ruleModel.findByIdAndDelete(new Types.ObjectId(safeId));
  }

  async offerMarkets(id: string): Promise<OfferMarketsRow | null> {
    const safeId = requirePlainString(id, 'offer id');
    const row = await this.offerModel
      .findById(safeId)
      .select('countries_iso countries')
      .lean();
    return row ? withTextId<OfferMarketsRow>(row) : null;
  }

  async offersWithNamesAndMarkets(
    ids: readonly string[],
  ): Promise<OfferNamesAndMarketsRow[]> {
    for (const id of ids) requirePlainString(id, 'offer id');
    const rows = await this.offerModel
      .find({ _id: { $in: ids as string[] } })
      .select('offer_name offer_name_display countries_iso countries')
      .lean();
    return rows.map((row) => withTextId<OfferNamesAndMarketsRow>(row));
  }

  async offerNames(ids: readonly string[]): Promise<OfferNamesRow[]> {
    for (const id of ids) requirePlainString(id, 'offer id');
    const rows = await this.offerModel
      .find({ _id: { $in: ids as string[] } })
      .select('offer_name offer_name_display')
      .lean();
    return rows.map((row) => withTextId<OfferNamesRow>(row));
  }

  async offerMarketsOf(ids: readonly string[]): Promise<OfferMarketsRow[]> {
    const rows = await this.offerModel
      .find({ _id: { $in: ids as string[] } })
      .select('countries_iso countries')
      .lean();
    return rows.map((row) => withTextId<OfferMarketsRow>(row));
  }
}

export const SEARCH_RULES_PORT_PROVIDER: FactoryProvider<SearchRulesPort> = {
  provide: SearchRulesPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(SearchBoostRule.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
  ],
  useFactory: (
    pool: Pool | null | undefined,
    ruleModel: Model<SearchBoostRule> | undefined,
    offerModel: Model<Offer> | undefined,
  ): SearchRulesPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresSearchRulesAdapter(pool);
    }
    if (!ruleModel || !offerModel) {
      throw new Error(
        'SearchBoostRule or Offer model is missing for MongoDB search-rules port.',
      );
    }
    return new MongoSearchRulesAdapter(ruleModel, offerModel);
  },
};
