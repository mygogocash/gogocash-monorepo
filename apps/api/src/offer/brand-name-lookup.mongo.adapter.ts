import { Inject, Injectable, type Provider } from '@nestjs/common';

import { BrandReadPort } from 'src/brand/brand-read.port';

import {
  BrandNameLookupPort,
  type BrandNameRow,
} from './brand-name-lookup.port';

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
  useClass: MongoBrandNameLookupAdapter,
};
