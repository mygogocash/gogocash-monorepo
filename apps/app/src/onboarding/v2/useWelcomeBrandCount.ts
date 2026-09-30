import type { OfferListResponse } from "@mobile/api/catalogTypes";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";

const NO_CATALOG: OfferListResponse = {
  data: [],
  limit: 20,
  page: 1,
  total: 0,
  totalPages: 0,
};

/**
 * Shoppable brands for the welcome's brands slide: the `total` of the public
 * brand catalogue (`GET /offer?country=`), which the app already prefetches
 * for guests at launch, so this adds no request.
 *
 * Null (claim no number) while it loads, in fixture mode, and when there is no
 * market: without a country the catalogue counts every market's brands.
 */
export function useWelcomeBrandCount(
  market: string | null | undefined,
): number | null {
  const resource = useCustomerAccountResource<
    OfferListResponse,
    OfferListResponse
  >({ fixtureData: NO_CATALOG, resourceId: "brandCatalog" });
  if (!market) return null;
  const total = resource.data?.total;
  return typeof total === "number" && total > 0 ? total : null;
}
