import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { AnyBulkWriteOperation, Model } from 'mongoose';
import type { Pool } from 'pg';

import { escapeRegexLiteral } from 'src/common/escape-regex';
import {
  assertSafeMongoRecord,
  requirePlainString,
} from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  INVOLVE_SHOP_MARKETPLACE,
  INVOLVE_SHOP_SOURCE,
  InvolveShop,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { countryExactMatchRegex } from 'src/utils/country';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { ShopLink } from './schemas/shop-link.schema';
import { shopLinkUniqueIndexesReady } from './shop-link-index.migration';
import { shopOrderCountsPipeline } from './shop-link-order-counts';
import {
  ShopLinksPort,
  type NewShopLink,
  type ShopLinkChanges,
  type ShopLinkCreated,
  type ShopLinkCriteria,
  type ShopLinkProgrammeRow,
  type ShopLinkRow,
  type ShopLinkScope,
  type ShopLinkUpdated,
  type ShopOrderCountRow,
  type XtraExistingShopLinkRow,
  type XtraFeedShopRow,
  type XtraImportWrite,
  type XtraImportWritten,
} from './shop-links.port';
import { PostgresShopLinksAdapter } from './shop-links.postgres.adapter';

/** The Shops page's order count read gives up after this; the page then shows no counts. */
const ORDER_COUNTS_MAX_TIME_MS = 3_000;

/** The programme fields the shop rules read: one projection for every programme read. */
const PROGRAMME_FIELDS =
  'offer_name offer_name_display source countries countries_iso is_global merchant_domains disabled status partner_availability cashback_allowed';

/** The stored link fields the Xtra import compares with the feed. */
const EXISTING_FIELDS =
  'source involve_shop_id shop_key shop_name shop_url offer_id cashback_rate logo_url xtra_valid_from xtra_valid_until admin_edited_at';

/** The feed fields the Xtra import reads. */
const SOURCE_FIELDS =
  'shopId shopName shopLink shopImage cashbackRate periodStart periodEnd offerId';

/** The market and marketplace of `scope`, in the order the service built them. */
function scopeFilter(scope: ShopLinkScope): Record<string, unknown> {
  const filter: Record<string, unknown> = {};
  if (scope.marketplace) filter.marketplace = scope.marketplace;
  if (scope.country !== undefined) {
    filter.country = scope.country;
  } else if (scope.countries !== undefined) {
    filter.country = { $in: [...scope.countries] };
  }
  return filter;
}

/** The filter of the page and its count, in the order the service built it. */
function criteriaFilter(criteria: ShopLinkCriteria): Record<string, unknown> {
  const filter = scopeFilter(criteria);
  if (criteria.enabled !== undefined) filter.enabled = criteria.enabled;
  if (criteria.nameContains) {
    filter.shop_name = {
      $regex: escapeRegexLiteral(criteria.nameContains),
      $options: 'i',
    };
  }
  return filter;
}

/**
 * `ShopLinksPort` on MongoDB (#6402 Part 30): the only file that holds the
 * ShopLink, Offer, Conversion and InvolveShop models. Every query is the one
 * `ShopLinksService` or `ShopLinksXtraImportService` sent before the move,
 * with the same filter in the same key order, projection, sort, options and
 * lean read. A duplicate key outside a transaction is a named result; inside
 * one it ends the run (`duplicateIn`). Any other store error is rethrown as
 * it is.
 */
@Injectable()
export class MongoShopLinksAdapter extends ShopLinksPort {
  constructor(
    @InjectModel(ShopLink.name)
    private readonly shopLinkModel: Model<ShopLink>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    // #2835: read only, for the Shops list's 30-day order counts.
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(InvolveShop.name)
    private readonly involveShopModel: Model<InvolveShop>,
  ) {
    super();
  }

  async uniqueIndexesReady(): Promise<boolean> {
    return shopLinkUniqueIndexesReady(this.shopLinkModel.collection);
  }

  async listShopLinks(
    criteria: ShopLinkCriteria,
    page: Readonly<{ skip: number; limit: number }>,
  ): Promise<ShopLinkRow[]> {
    return this.shopLinkModel
      .find(criteriaFilter(criteria))
      .sort({ enabled: -1, shop_name: 1, _id: 1 })
      .skip(page.skip)
      .limit(page.limit)
      .lean() as unknown as Promise<ShopLinkRow[]>;
  }

  async countShopLinks(criteria: ShopLinkCriteria): Promise<number> {
    return this.shopLinkModel.countDocuments(criteriaFilter(criteria));
  }

  async countEnabledShopLinks(scope: ShopLinkScope): Promise<number> {
    return this.shopLinkModel.countDocuments({
      ...scopeFilter(scope),
      enabled: true,
    });
  }

  async findShopLink(id: string): Promise<ShopLinkRow | null> {
    return this.shopLinkModel
      .findById(id)
      .lean() as unknown as Promise<ShopLinkRow | null>;
  }

  async createShopLink(link: NewShopLink): Promise<ShopLinkCreated> {
    try {
      const doc = await this.shopLinkModel.create(link as unknown as ShopLink);
      return {
        outcome: 'created',
        row: doc.toObject() as unknown as ShopLinkRow,
      };
    } catch (error) {
      if (isMongoDuplicateKey(error)) return { outcome: 'duplicate' };
      throw error;
    }
  }

  async updateShopLink(
    id: unknown,
    changes: ShopLinkChanges,
  ): Promise<ShopLinkUpdated> {
    const safeId =
      typeof id === 'string' && /^[0-9a-fA-F]{24}$/.test(id)
        ? id
        : typeof id === 'object' && id !== null && '_bsontype' in id
          ? id
          : requirePlainString(id, 'shop link id');
    assertSafeMongoRecord(
      changes as unknown as Record<string, unknown>,
      'shop link changes',
    );
    let row: ShopLinkRow | null;
    try {
      row = (await this.shopLinkModel
        .findOneAndUpdate(
          { _id: safeId },
          { $set: changes },
          { returnDocument: 'after' },
        )
        .lean()) as unknown as ShopLinkRow | null;
    } catch (error) {
      if (isMongoDuplicateKey(error)) return { outcome: 'duplicate' };
      throw error;
    }
    return row ? { outcome: 'updated', row } : { outcome: 'missing' };
  }

  async listProgrammesWithMerchantDomains(): Promise<ShopLinkProgrammeRow[]> {
    return this.offerModel
      .find({ merchant_domains: { $exists: true, $ne: [] } }, PROGRAMME_FIELDS)
      .lean() as unknown as Promise<ShopLinkProgrammeRow[]>;
  }

  async findProgramme(id: string): Promise<ShopLinkProgrammeRow | null> {
    const safeId = requirePlainString(id, 'programme id');
    return this.offerModel
      .findById(safeId)
      .select(PROGRAMME_FIELDS)
      .lean() as unknown as Promise<ShopLinkProgrammeRow | null>;
  }

  async findProgrammes(
    ids: readonly string[],
  ): Promise<ShopLinkProgrammeRow[]> {
    const safeIds = ids.map((id) => requirePlainString(id, 'programme id'));
    return this.offerModel
      .find({ _id: { $in: safeIds } }, PROGRAMME_FIELDS)
      .lean() as unknown as Promise<ShopLinkProgrammeRow[]>;
  }

  async countShopOrders(
    shopIds: readonly string[],
    since: Date,
  ): Promise<ShopOrderCountRow[]> {
    return this.conversionModel.aggregate(
      shopOrderCountsPipeline(shopIds, since),
      { maxTimeMS: ORDER_COUNTS_MAX_TIME_MS },
    ) as unknown as Promise<ShopOrderCountRow[]>;
  }

  async listActiveXtraShops(country: string): Promise<XtraFeedShopRow[]> {
    const countryRegex = countryExactMatchRegex(country);
    // No stored market can be one no country table knows.
    if (!countryRegex) return [];
    return this.involveShopModel
      .find(
        {
          source: INVOLVE_SHOP_SOURCE,
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          active: true,
          country: new RegExp(countryRegex, 'i'),
        },
        SOURCE_FIELDS,
      )
      .lean() as unknown as Promise<XtraFeedShopRow[]>;
  }

  async listShopeeShopLinks(
    country: string,
  ): Promise<XtraExistingShopLinkRow[]> {
    return this.shopLinkModel
      .find({ marketplace: 'shopee', country }, EXISTING_FIELDS)
      .lean() as unknown as Promise<XtraExistingShopLinkRow[]>;
  }

  async importXtraShops(
    write: XtraImportWrite,
    tx: TransactionToken,
  ): Promise<XtraImportWritten> {
    const ops: AnyBulkWriteOperation<ShopLink>[] = [
      ...write.create.map((row): AnyBulkWriteOperation<ShopLink> => ({
        insertOne: {
          document: {
            ...row,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            country: write.country,
            source: 'involve_xtra',
            enabled: false,
            admin_edited_at: null,
            imported_at: write.importedAt,
            created_by: write.by,
            updated_by: write.by,
          } as unknown as ShopLink,
        },
      })),
      ...write.update.map((row): AnyBulkWriteOperation<ShopLink> => ({
        updateOne: {
          // Re-checked at write time: still imported, still not edited by
          // an admin, whatever happened since the plan was read.
          filter: {
            _id: row.id,
            source: 'involve_xtra',
            admin_edited_at: null,
          },
          update: {
            $set: {
              ...row.set,
              imported_at: write.importedAt,
              updated_by: write.by,
            },
          },
        },
      })),
    ];
    if (!ops.length) return { inserted: 0, matched: 0 };

    const session = mongoSessionOf(tx);
    let written: { insertedCount?: number; matchedCount?: number };
    try {
      written = (await this.shopLinkModel.bulkWrite(ops, {
        ordered: true,
        session,
      })) as unknown as { insertedCount?: number; matchedCount?: number };
    } catch (error) {
      if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
      throw error;
    }
    return {
      inserted: Number(written.insertedCount ?? 0),
      matched: Number(written.matchedCount ?? 0),
    };
  }
}

export const SHOP_LINKS_PORT_PROVIDER: Provider = {
  provide: ShopLinksPort,
  useFactory: (
    pool: Pool | null | undefined,
    shopLinkModel: Model<ShopLink> | undefined,
    offerModel: Model<Offer> | undefined,
    conversionModel: Model<Conversion> | undefined,
    involveShopModel: Model<InvolveShop> | undefined,
  ): ShopLinksPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresShopLinksAdapter(pool);
    }
    if (
      !shopLinkModel ||
      !offerModel ||
      !conversionModel ||
      !involveShopModel
    ) {
      throw new Error(
        'ShopLink, Offer, Conversion, and InvolveShop Mongoose models are required when DATA_STORE is mongo',
      );
    }
    return new MongoShopLinksAdapter(
      shopLinkModel,
      offerModel,
      conversionModel,
      involveShopModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(ShopLink.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(InvolveShop.name), optional: true },
  ],
};
