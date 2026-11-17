/**
 * The Brand name read the customer offer-name helper uses (#6463 Part 5).
 * Brand stays owned by #6464. This port is the named exception the offer
 * module will declare when Part 18 lists it. `MongoBrandNameLookupAdapter`
 * is the MongoDB side. A store failure throws.
 */
export type BrandNameRow = {
  id: string;
  brand_name: unknown;
};

export abstract class BrandNameLookupPort {
  /**
   * Enabled brands for these ids, with `brand_name` only. A disabled brand
   * is absent. An empty name is still returned; the helper drops it.
   */
  abstract findEnabledBrandNames(
    ids: readonly string[],
  ): Promise<readonly BrandNameRow[]>;
}
