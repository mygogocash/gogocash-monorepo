import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { FeaturedSearchTerm } from './schemas/featured-term.schema';
import { SearchBlacklist } from './schemas/blacklist.schema';
import {
  SearchTermsPort,
  type BlacklistEntryFields,
  type BlacklistImportResult,
  type BlacklistRow,
  type FeaturedTermFields,
  type FeaturedTermRow,
} from './search-terms.port';

type StoredRow = Record<string, unknown>;

/** A lean row as the port answers it: every field as stored, the id as text in its place. */
function withTextId<T>(row: { _id: unknown }): T {
  return { ...row, _id: String(row._id) } as T;
}

/**
 * A written document as the port answers it: what `toObject()` gives, which
 * is what the route used to send (the schemas have no nested path, getter,
 * transform or Map), with the document's id as text in its place.
 */
function documentRow<T>(document: { _id: unknown; toObject(): StoredRow }): T {
  return { ...document.toObject(), _id: String(document._id) } as T;
}

/**
 * `SearchTermsPort` on MongoDB (#6402 Part 25a). Each method sends the call
 * `SearchService` sent before the move, call for call: the same model
 * method, filter, update, options and sort, the same lean or hydrated read,
 * and the same `.exec()`. The ids it takes are the text of the ObjectIds the
 * service used to build with `requireObjectId`, turned back into the same
 * ObjectIds here. The two `findByIdAndUpdate`-style writes keep their answer
 * hydrated, so the schema's casts apply as before, and answer `toObject()`.
 * Nothing here catches: a store error, a refused write included, reaches the
 * service as the model threw it.
 */
@Injectable()
export class MongoSearchTermsAdapter extends SearchTermsPort {
  constructor(
    @InjectModel(FeaturedSearchTerm.name)
    private readonly featuredModel: Model<FeaturedSearchTerm>,
    @InjectModel(SearchBlacklist.name)
    private readonly blacklistModel: Model<SearchBlacklist>,
  ) {
    super();
  }

  async listFeaturedTerms(): Promise<FeaturedTermRow[]> {
    const rows = await this.featuredModel.find().sort({ sort_order: 1 }).lean();
    return rows.map((row) => withTextId<FeaturedTermRow>(row));
  }

  async addFeaturedTerm(fields: FeaturedTermFields): Promise<FeaturedTermRow> {
    const created = await this.featuredModel.create(fields);
    return documentRow<FeaturedTermRow>(created);
  }

  async featuredTerm(id: string): Promise<FeaturedTermRow | null> {
    const row = await this.featuredModel
      .findById(new Types.ObjectId(id))
      .lean()
      .exec();
    return row ? withTextId<FeaturedTermRow>(row) : null;
  }

  async updateFeaturedTerm(
    id: string,
    fields: FeaturedTermFields,
  ): Promise<FeaturedTermRow | null> {
    // `fields` goes out as the caller's own object, as the service's patch did.
    const updated = await this.featuredModel.findByIdAndUpdate(
      new Types.ObjectId(id),
      { $set: fields },
      { returnDocument: 'after' },
    );
    return updated ? documentRow<FeaturedTermRow>(updated) : null;
  }

  async deleteFeaturedTerm(id: string): Promise<void> {
    await this.featuredModel.findByIdAndDelete(new Types.ObjectId(id));
  }

  async reorderFeaturedTerms(ids: readonly string[]): Promise<void> {
    const ops = ids.map((id, i) => ({
      updateOne: {
        filter: { _id: new Types.ObjectId(id) },
        update: { $set: { sort_order: i } },
      },
    }));
    await this.featuredModel.bulkWrite(ops);
  }

  async listBlacklist(): Promise<BlacklistRow[]> {
    const rows = await this.blacklistModel
      .find()
      .sort({ createdAt: -1 })
      .lean();
    return rows.map((row) => withTextId<BlacklistRow>(row));
  }

  async addBlacklistEntry(fields: BlacklistEntryFields): Promise<BlacklistRow> {
    const created = await this.blacklistModel.create(fields);
    return documentRow<BlacklistRow>(created);
  }

  async blacklistEntry(id: string): Promise<BlacklistRow | null> {
    const row = await this.blacklistModel
      .findById(new Types.ObjectId(id))
      .lean()
      .exec();
    return row ? withTextId<BlacklistRow>(row) : null;
  }

  async deleteBlacklistEntry(id: string): Promise<void> {
    await this.blacklistModel.findByIdAndDelete(new Types.ObjectId(id));
  }

  async importBlacklist(
    terms: readonly string[],
    reason: string,
  ): Promise<BlacklistImportResult> {
    const ops = terms.map((term) => ({
      updateOne: {
        filter: { term },
        update: { $setOnInsert: { term, reason } },
        upsert: true,
      },
    }));
    const result = await this.blacklistModel.bulkWrite(ops);
    return { inserted: result.upsertedCount, touched: result.modifiedCount };
  }
}

export const SEARCH_TERMS_PORT_PROVIDER: Provider = {
  provide: SearchTermsPort,
  useClass: MongoSearchTermsAdapter,
};
