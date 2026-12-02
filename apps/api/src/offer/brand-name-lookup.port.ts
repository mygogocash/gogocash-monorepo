/**
 * The Brand name read the customer offer-name helper uses (#6463 Part 5).
 * Brand stays owned by #6464. The offer module lists this port's adapter as
 * its own (#6402 question 2, option A): reading Brand here is not a named
 * exception. `MongoBrandNameLookupAdapter` is the MongoDB side. A store
 * failure throws.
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
