import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import {
  CountriesPort,
  type CountryRow,
  type StoredCountryRow,
} from './countries.port';
import { AdminRegion } from '../admin/scope/admin-region.schema';
import { CountryEntry, type CountryDocument } from './schemas/country.schema';

/** MongoDB's duplicate key error: the unique iso2 index refused the row. */
const DUPLICATE_KEY = 11000;

/**
 * `CountriesPort` on MongoDB, the `countries` collection (#6395 Part 3). The
 * queries are the ones `CountriesService` ran itself before the move.
 */
@Injectable()
export class MongoCountriesAdapter extends CountriesPort {
  constructor(
    @InjectModel(CountryEntry.name)
    private readonly entryModel: Model<CountryDocument>,
    // The admin scope module owns AdminRegion. A module ports the records it
    // reads in its own adapter (#6402 question 2, option A).
    @InjectModel(AdminRegion.name)
    private readonly regionModel: Model<AdminRegion>,
  ) {
    super();
  }

  async listByIso2(): Promise<StoredCountryRow[]> {
    return (await this.entryModel
      .find()
      .sort({ iso2: 1 })
      .lean()
      .exec()) as StoredCountryRow[];
  }

  async findByIso2(iso2: string): Promise<StoredCountryRow | null> {
    return (await this.entryModel
      .findOne({ iso2 })
      .lean()
      .exec()) as StoredCountryRow | null;
  }

  async insert(row: CountryRow): Promise<'inserted' | 'duplicate'> {
    try {
      await this.entryModel.create(row);
      return 'inserted';
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === DUPLICATE_KEY
      ) {
        return 'duplicate';
      }
      throw error;
    }
  }

  /**
   * One `bulkWrite` of `$setOnInsert` upserts, unordered: boot is a single
   * round trip, and a stored row (an operator's rename) is never rewritten.
   */
  async insertMissing(rows: readonly CountryRow[]): Promise<void> {
    await this.entryModel.bulkWrite(
      rows.map((row) => ({
        updateOne: {
          filter: { iso2: row.iso2 },
          update: { $setOnInsert: row },
          upsert: true,
        },
      })),
      { ordered: false },
    );
  }

  async addCountryToRegion(slug: string, iso2: string): Promise<void> {
    await this.regionModel
      .updateOne({ slug }, { $addToSet: { countryCodes: iso2 } })
      .exec();
  }
}

/** The registry's port, on MongoDB, for a module's providers. */
export const COUNTRIES_PORT_PROVIDER: Provider = {
  provide: CountriesPort,
  useClass: MongoCountriesAdapter,
};
