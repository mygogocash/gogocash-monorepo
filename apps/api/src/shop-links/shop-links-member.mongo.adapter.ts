import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { ShopLink } from 'src/admin/shop-links/schemas/shop-link.schema';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { Offer } from 'src/offer/schemas/offer.schema';

import {
  ShopLinksMemberPort,
  type ShopLinksProgrammeRow,
  type ShopLinksShopRow,
} from './shop-links-member.port';
import { PostgresShopLinksMemberAdapter } from './shop-links-member.postgres.adapter';

const MEMBER_SHOP_LINKS_LIMIT = 50;

/** The programme fields the member list already selected, plus the mint identity. */
const PROGRAMME_FIELDS =
  'source offer_id merchant_id offer_name offer_name_display countries countries_iso is_global merchant_domains disabled status partner_availability cashback_allowed';

const SHOP_FIELDS = 'shop_name marketplace country shop_url logo_url';

function sourceFilter(source: string): Record<string, unknown> {
  return source === 'involve'
    ? { $or: [{ source: 'involve' }, { source: { $exists: false } }] }
    : { source };
}

/**
 * `ShopLinksMemberPort` on MongoDB (#6397 Part 1). The programme filter and
 * the shop find are the ones the member service sent before the move. The
 * programme `_id` is passed to the shop filter as given. A store error is
 * rethrown.
 */
@Injectable()
export class MongoShopLinksMemberAdapter extends ShopLinksMemberPort {
  constructor(
    @InjectModel(ShopLink.name)
    private readonly shopLinkModel: Model<ShopLink>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  async findLiveProgramme(query: {
    source: string;
    offer_id: number;
    merchant_id: number;
  }): Promise<ShopLinksProgrammeRow | null> {
    const row = await this.offerModel
      .findOne({
        ...sourceFilter(query.source),
        offer_id: query.offer_id,
        merchant_id: query.merchant_id,
        ...ACTIVE_OFFER_FILTER,
      })
      .select(PROGRAMME_FIELDS)
      .lean();
    return (row as ShopLinksProgrammeRow | null) ?? null;
  }

  async findEnabledShops(offerId: unknown): Promise<ShopLinksShopRow[]> {
    const rows = await this.shopLinkModel
      .find({ offer_id: offerId, enabled: true })
      .select(SHOP_FIELDS)
      .sort({ shop_name: 1, _id: 1 })
      .limit(MEMBER_SHOP_LINKS_LIMIT)
      .lean();
    return rows as unknown as ShopLinksShopRow[];
  }
}

/**
 * The member shop-links port, switching on `DATA_STORE` (`mongo` default,
 * `postgres` fail-closed when `POSTGRES_POOL` is missing).
 */
export const SHOP_LINKS_MEMBER_PORT_PROVIDER: Provider = {
  provide: ShopLinksMemberPort,
  useFactory: (
    pool?: Pool | null,
    shopLinkModel?: Model<ShopLink>,
    offerModel?: Model<Offer>,
  ): ShopLinksMemberPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresShopLinksMemberAdapter(pool);
    }
    if (!shopLinkModel || !offerModel) {
      throw new Error(
        'ShopLinksMemberPort requires ShopLink and Offer models on MongoDB.',
      );
    }
    return new MongoShopLinksMemberAdapter(shopLinkModel, offerModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(ShopLink.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
  ],
};
