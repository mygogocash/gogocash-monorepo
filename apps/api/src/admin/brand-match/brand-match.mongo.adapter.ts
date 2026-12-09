import { BadRequestException, Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { Brand } from 'src/brand/schemas/brand.schema';
import {
  mongoFilter,
  requireFiniteNumber,
  requireTrimmedString,
} from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { plainRows } from 'src/offer/offer-plain-rows';
import { Offer } from 'src/offer/schemas/offer.schema';

import { PostgresBrandMatchAdapter } from './brand-match.postgres.adapter';
import {
  BRAND_MATCH_CLOSE_NAME_READ_LIMIT,
  BRAND_MATCH_SAME_NAME_READ_LIMIT,
  BrandMatchPort,
  type BrandMatchBrandRow,
  type BrandMatchCampaignRow,
  type BrandMatchProgrammeRow,
} from './brand-match.port';
import { brandNameReadPatterns } from './brand-match.rule';

/** A live brand or a switched-off one; a deleted brand is left out (#3981). */
const LIVE_OR_SWITCHED_OFF = [
  { disabled: false },
  { disabled: true, switched_off: { $type: 'object' } },
];

export type BrandMatchRead = {
  filter: Record<string, unknown>;
  sort: Record<string, 1>;
  limit: number;
};

/**
 * The brand reads for a name key, same name first (exported so the
 * real-Mongo spec explains these exact queries). Each is an anchored,
 * case-insensitive pattern on `brand_name` over the `{ disabled,
 * brand_name }` index (the Brands list search reads the same index): it
 * scans index keys and fetches only matching brands. Sorted by name then
 * `_id`, so a cap always keeps the same brands.
 */
export function brandMatchReads(key: string): BrandMatchRead[] {
  const patterns = brandNameReadPatterns(key);
  if (!patterns) return [];
  const read = (pattern: string, limit: number): BrandMatchRead => ({
    filter: {
      brand_name: { $regex: pattern, $options: 'i' },
      $or: LIVE_OR_SWITCHED_OFF,
    },
    sort: { brand_name: 1, _id: 1 },
    limit,
  });
  return [
    read(patterns.same, BRAND_MATCH_SAME_NAME_READ_LIMIT),
    read(patterns.close, BRAND_MATCH_CLOSE_NAME_READ_LIMIT),
  ];
}

/** The campaign row: identity, brand, the partner's name, countries, website. */
const CAMPAIGN_FIELDS =
  'source offer_id brand_id offer_name partner_display_name countries countries_iso is_global merchant_domains preview_url';
const BRAND_FIELDS =
  'brand_name logo is_global default_country disabled switched_off';
const PROGRAM_FIELDS =
  'brand_id source countries countries_iso is_global merchant_domains preview_url';

/**
 * #6402 Part 41: the MongoDB side of `BrandMatchPort`, and the only file of
 * `admin/brand-match` that injects a model. Each read is the one
 * `BrandMatchService` sent before the move: the same filter, projection,
 * sort and limit, a lean read with `.exec()`, and no `maxTimeMS`, as before.
 * The two brand reads are started together inside `Promise.all`, each in its
 * own `async` function, so a read that cannot even be built rejects its own
 * promise and the other read is still sent, as before. Rows leave through
 * `plainRows`: every ObjectId as its hex text.
 */
@Injectable()
export class MongoBrandMatchAdapter extends BrandMatchPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
  ) {
    super();
  }

  async findCampaignRows(
    partner: string,
    campaignId: number,
  ): Promise<BrandMatchCampaignRow[]> {
    const safePartner = requireTrimmedString(partner, 100, 'partner');
    const safeCampaignId = requireFiniteNumber(campaignId, 'campaign id');
    if (typeof safePartner !== 'string' || !Number.isFinite(safeCampaignId)) {
      throw new BadRequestException(
        'The campaign match query you provided is not valid.',
      );
    }
    const source =
      safePartner === 'involve' ? { $in: ['involve', null] } : safePartner;
    const rows = await this.offerModel
      .find(
        mongoFilter({
          source,
          offer_id: safeCampaignId,
        }) as Record<string, unknown>,
      )
      .select(CAMPAIGN_FIELDS)
      .limit(2)
      .lean()
      .exec();
    return plainRows(rows);
  }

  async findBrandsByName(key: string): Promise<BrandMatchBrandRow[][]> {
    if (typeof key !== 'string') {
      throw new BadRequestException(
        'The brand name key you provided is not valid.',
      );
    }
    const results = await Promise.all(
      brandMatchReads(key).map(
        async (read) =>
          await this.brandModel
            .find(mongoFilter(read.filter))
            .select(BRAND_FIELDS)
            .sort(read.sort)
            .limit(read.limit)
            .lean()
            .exec(),
      ),
    );
    return results.map((rows) => plainRows(rows) as BrandMatchBrandRow[]);
  }

  async findProgrammesOfBrands(
    brandIds: readonly unknown[],
  ): Promise<BrandMatchProgrammeRow[]> {
    if (!Array.isArray(brandIds)) {
      throw new BadRequestException(
        'The brand ids you provided are not valid.',
      );
    }
    const safeBrandIds = brandIds.map((id) => {
      if (id instanceof Types.ObjectId) return id;
      if (typeof id === 'string') return id;
      throw new BadRequestException('The brand id you provided is not valid.');
    });
    const programs = await this.offerModel
      .find(
        mongoFilter({
          brand_id: { $in: safeBrandIds },
        }) as Record<string, unknown>,
      )
      .select(PROGRAM_FIELDS)
      .lean()
      .exec();
    return plainRows(programs);
  }
}

export const BRAND_MATCH_PORT_PROVIDER: Provider = {
  provide: BrandMatchPort,
  useFactory: (
    pool?: Pool | null,
    offerModel?: Model<Offer>,
    brandModel?: Model<Brand>,
  ): BrandMatchPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresBrandMatchAdapter(pool);
    }
    if (!offerModel || !brandModel) {
      throw new Error('Offer or Brand model is missing for BrandMatchPort');
    }
    return new MongoBrandMatchAdapter(offerModel, brandModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(Brand.name), optional: true },
  ],
};
