import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { plainRows } from 'src/offer/offer-plain-rows';

import {
  AdminDeepLinkListPort,
  type DeepLinkListRow,
} from './admin-deep-link-list.port';
import {
  marketScopeFilter,
  type AdminCountrySet,
} from './scope/admin-geo-scope';

/**
 * `AdminDeepLinkListPort` on MongoDB (#6402 Part 31): the one aggregation
 * `AdminService.getDeepLinkList` ran on `deeplinks`, copied as it was (the
 * same stages and keys, in the same order, with their comments), awaited as
 * it is (no `.exec()`), with the member scope built here from the country set by
 * `marketScopeFilter` (head office: no `$match`). The pipeline literal is
 * never cast. The rows leave as plain rows, every ObjectId, nested ones
 * included, as its text (`offer-plain-rows.ts`); the answer's JSON is the
 * same bytes. No call is caught: a store error reaches the service as the
 * model threw it.
 */
@Injectable()
export class MongoAdminDeepLinkListAdapter extends AdminDeepLinkListPort {
  constructor(
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
  ) {
    super();
  }

  async listDeepLinks(countrySet: AdminCountrySet): Promise<DeepLinkListRow[]> {
    const memberScope = marketScopeFilter(countrySet);
    const rows: unknown[] = await this.deeplinkModel.aggregate([
      {
        // offer_id is unique only WITHIN a source; key the join off the
        // deeplink's own source (defaulted to 'involve') so a same-id offer
        // from another network can't be $unwind-joined. For Involve-only data
        // $$src === 'involve': byte-identical to the previous behaviour.
        $lookup: {
          from: 'offers',
          let: {
            oid: '$offer_id',
            src: { $ifNull: ['$source', 'involve'] },
          },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: [{ $ifNull: ['$source', 'involve'] }, '$$src'] },
                    { $eq: ['$offer_id', '$$oid'] },
                  ],
                },
              },
            },
            { $limit: 1 },
          ],
          as: 'offer',
        },
      },
      { $unwind: '$offer' },
      {
        // Same shape as the tracking-links list: in-scope members only, and
        // only their email. The bare join returned the raw users document.
        // The $unwind below drops deeplinks whose member is out of scope.
        $lookup: {
          from: 'users',
          localField: 'user_id',
          foreignField: '_id',
          pipeline: [
            ...(memberScope ? [{ $match: memberScope }] : []),
            { $project: { email: 1 } },
          ],
          as: 'user',
        },
      },
      { $unwind: '$user' },
    ]);
    return plainRows(rows);
  }
}

export const ADMIN_DEEP_LINK_LIST_PORT_PROVIDER: Provider = {
  provide: AdminDeepLinkListPort,
  useClass: MongoAdminDeepLinkListAdapter,
};
