import { Redirect } from "expo-router";

import { isFlashSaleEnabled } from "@mobile/config/featureFlags";
import { FlashSaleScreenV2 } from "@mobile/screens/v2/flashSale/FlashSaleScreenV2";

/*
 * `/flash-sale` (plan D10). Public: no sign-in. With the build flag off the
 * route redirects to Promos, so a stale deep link never lands on an empty
 * surface. Legacy and desktop open the same page (it caps its own width);
 * members only reach it from the v2 Home bar or a shared link.
 */
export default function FlashSaleRoute() {
  if (!isFlashSaleEnabled()) {
    return <Redirect href={"/coupons" as never} />;
  }
  return <FlashSaleScreenV2 />;
}
