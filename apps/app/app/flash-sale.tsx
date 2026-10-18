import { Redirect } from "expo-router";

import { isFlashSaleEnabled } from "@mobile/config/featureFlags";
import { isDesignMixOn } from "@mobile/design/designMix";
import { FlashSaleScreenV2 } from "@mobile/screens/v2/flashSale/FlashSaleScreenV2";

/*
 * `/flash-sale`, the page the design mix's Home Flash Sale bar opens. Public:
 * no sign-in. Only the local design mix has it: with the `homeFlashSale` piece
 * off, or the build flag off, the route redirects to Promos, so a stale deep
 * link never lands on an empty surface.
 */
export default function FlashSaleRoute() {
  if (!isDesignMixOn("homeFlashSale") || !isFlashSaleEnabled()) {
    return <Redirect href={"/coupons" as never} />;
  }
  return <FlashSaleScreenV2 />;
}
