import { useMemo } from "react";

import {
  useCustomerAccountResource,
  type CustomerAccountResourceStatus,
} from "@mobile/account/customerAccountResource";
import { mapPublicShopCoupons } from "@mobile/api/shopCouponMapper";

import { countCouponsByBrand } from "./shopListV2Model";

export type PublicCouponCounts = {
  /** brandId (= store.id) → number of live public coupons. */
  readonly counts: ReadonlyMap<string, number>;
  readonly status: CustomerAccountResourceStatus;
  readonly retry: () => Promise<void> | void;
};

const NO_COUPONS: never[] = [];

/**
 * Per-brand coupon counts for the v2 shop lists (Decision D6), from the SAME
 * `publicCoupons` resource the Promos screen reads (GET /offer/public-coupons,
 * warmed by prefetchPublicHomeResources on v2). Same query key, so it shares
 * that cache — no new endpoint and no second request when Promos loaded first.
 * Screens add `retry` to their pull-to-refresh.
 */
export function usePublicCouponCounts({
  enabled = true,
}: { readonly enabled?: boolean } = {}): PublicCouponCounts {
  const resource = useCustomerAccountResource<never[], unknown>({
    enabled,
    fixtureData: NO_COUPONS,
    resourceId: "publicCoupons",
  });
  const counts = useMemo(
    () => countCouponsByBrand(mapPublicShopCoupons(resource.data)),
    [resource.data],
  );
  return { counts, status: resource.status, retry: resource.retry };
}
