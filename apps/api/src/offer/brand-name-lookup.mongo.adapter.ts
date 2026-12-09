import { Inject, Injectable, type Provider } from '@nestjs/common';
import type { Pool } from 'pg';

import { BrandReadPort } from 'src/brand/brand-read.port';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import {
  BrandNameLookupPort,
  type BrandNameRow,
} from './brand-name-lookup.port';
import { PostgresBrandNameLookupAdapter } from './brand-name-lookup.postgres.adapter';

/** Offers resolve linked Brand names through the Brand module's read port. */
@Injectable()
export class MongoBrandNameLookupAdapter extends BrandNameLookupPort {
  constructor(
    @Inject(BrandReadPort)
    private readonly brandRead: Pick<BrandReadPort, 'findEnabledBrandNames'>,
  ) {
    super();
  }

  async findEnabledBrandNames(
    ids: readonly string[],
  ): Promise<readonly BrandNameRow[]> {
    return this.brandRead.findEnabledBrandNames(ids);
  }
}

/** The brand-name port for OfferModule's providers. */
export const BRAND_NAME_LOOKUP_PORT_PROVIDER: Provider = {
  provide: BrandNameLookupPort,
  useFactory: (
    pool: Pool | null | undefined,
    brandRead?: Pick<BrandReadPort, 'findEnabledBrandNames'>,
  ): BrandNameLookupPort => {
    if (resolveDataStoreConfig(process.env).store !== 'postgres') {
      if (!brandRead) {
        throw new Error('BrandReadPort is required when DATA_STORE is mongo.');
      }
      return new MongoBrandNameLookupAdapter(brandRead);
    }
    if (!pool) {
      throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
    }
    return new PostgresBrandNameLookupAdapter(pool);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: BrandReadPort, optional: true },
  ],
};
