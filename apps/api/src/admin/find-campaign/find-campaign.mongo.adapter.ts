import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { Brand } from 'src/brand/schemas/brand.schema';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { plainRows } from 'src/offer/offer-plain-rows';
import { Offer } from 'src/offer/schemas/offer.schema';

import {
  FindCampaignPort,
  type FindCampaignBrandRow,
  type FindCampaignRow,
} from './find-campaign.port';
import { PostgresFindCampaignAdapter } from './find-campaign.postgres.adapter';
import { trackingLinkHostPattern } from './tracking-link-match';

/** What a holder needs: its brand, name and countries (#5486). */
const OWNER_FIELDS =
  'brand_id offer_name offer_name_display countries countries_iso is_global';

const FIND_PROJECTION = [
  'offer_id offer_name partner_display_name commissions countries tracking_days confirm_days validation_terms payment_terms partner_description description source tracking_link',
  // #5486: the partner's tracking model, max cap, currency and category.
  'commission_tracking max_cap currency categories',
  OWNER_FIELDS,
].join(' ');

const MANUAL_OWNER_PROJECTION = `${OWNER_FIELDS} tracking_link`;

/**
 * #6402 Part 41: the MongoDB side of `FindCampaignPort`, and the only file of
 * `admin/find-campaign` that injects a model. Each read is the one
 * `FindCampaignService` sent before the move: the same filter, projection and
 * lean read with `.exec()`, no sort and no `maxTimeMS`, as before. The
 * manual holders keep their anchored host pre-filter
 * (`trackingLinkHostPattern`), and send no read when the paste has no host.
 * Rows leave through `plainRows`: every ObjectId as its hex text.
 */
@Injectable()
export class MongoFindCampaignAdapter extends FindCampaignPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
  ) {
    super();
  }

  async findPartnerRows(partner: string): Promise<FindCampaignRow[]> {
    const sourceFilter =
      partner === 'involve'
        ? { source: { $in: ['involve', null] } }
        : { source: partner };

    const rows = await this.offerModel
      .find({
        ...sourceFilter,
        tracking_link: { $type: 'string', $ne: '' },
      } as Record<string, unknown>)
      .select(FIND_PROJECTION)
      .lean()
      .exec();
    return plainRows(rows);
  }

  async findManualHolders(pasted: string): Promise<FindCampaignRow[]> {
    const onHost = trackingLinkHostPattern(pasted);
    if (!onHost) return [];
    const manual = await this.offerModel
      .find({
        source: 'manual',
        brand_id: { $ne: null },
        tracking_link: { $type: 'string', $regex: onHost },
      } as Record<string, unknown>)
      .select(MANUAL_OWNER_PROJECTION)
      .lean()
      .exec();
    return plainRows(manual);
  }

  async findBrand(brandId: unknown): Promise<FindCampaignBrandRow | null> {
    const brand = await this.brandModel
      .findOne({ _id: brandId })
      .select('brand_name disabled switched_off')
      .lean()
      .exec();
    return brand ? (plainRows([brand])[0] as FindCampaignBrandRow) : null;
  }
}

export const FIND_CAMPAIGN_PORT_PROVIDER: Provider = {
  provide: FindCampaignPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(Brand.name), optional: true },
  ],
  useFactory: (
    pgPool?: PgPoolConnection,
    offerModel?: Model<Offer>,
    brandModel?: Model<Brand>,
  ): FindCampaignPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pgPool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresFindCampaignAdapter(pgPool);
    }
    return new MongoFindCampaignAdapter(
      offerModel as Model<Offer>,
      brandModel as Model<Brand>,
    );
  },
};
