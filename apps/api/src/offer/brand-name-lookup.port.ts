import type { EnabledBrandNameRow } from 'src/brand/brand-read.port';

/** The Brand name read the customer offer-name helper uses. Store failures throw. */
export type BrandNameRow = EnabledBrandNameRow;

export abstract class BrandNameLookupPort {
  /**
   * Enabled brands for these ids, with `brand_name` only. A disabled brand
   * is absent. An empty name is still returned; the helper drops it.
   */
  abstract findEnabledBrandNames(
    ids: readonly string[],
  ): Promise<readonly BrandNameRow[]>;
}
