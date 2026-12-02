import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { Brand } from 'src/brand/schemas/brand.schema';

import {
  BrandNameLookupPort,
  type BrandNameRow,
} from './brand-name-lookup.port';

/**
 * `BrandNameLookupPort` on MongoDB (#6463 Part 5). The query is the
 * `find().select('brand_name').lean()` the customer offer-name helper sent
 * before the move, with no `.exec()`. Brand stays owned by #6464. The offer
 * module lists this adapter as its own (#6402 question 2, option A), so the
 * Brand read takes no named exception. A store error is rethrown.
 *
 * The id is a string here, so an ObjectId does not cross the port.
 * `String(objectId)` is the hex the helper already used as the map key.
 * Callers outside this module keep passing a brand model until their own
 * part. `new MongoBrandNameLookupAdapter(model)` is that shim.
 */
@Injectable()
export class MongoBrandNameLookupAdapter extends BrandNameLookupPort {
  constructor(
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
  ) {
    super();
  }

  async findEnabledBrandNames(
    ids: readonly string[],
  ): Promise<readonly BrandNameRow[]> {
    const rows: unknown = await this.brandModel
      .find({ _id: { $in: [...ids] }, disabled: { $ne: true } })
      .select('brand_name')
      .lean();
    const list = Array.isArray(rows) ? rows : [];
    const names: BrandNameRow[] = [];
    for (const row of list) {
      const record = row as { _id?: unknown; brand_name?: unknown };
      // The helper skipped a row with no truthy `_id` before the move.
      if (!record._id) continue;
      names.push({ id: String(record._id), brand_name: record.brand_name });
    }
    return names;
  }
}

/** The brand-name port, on MongoDB, for OfferModule's providers. */
export const BRAND_NAME_LOOKUP_PORT_PROVIDER: Provider = {
  provide: BrandNameLookupPort,
  useClass: MongoBrandNameLookupAdapter,
};
