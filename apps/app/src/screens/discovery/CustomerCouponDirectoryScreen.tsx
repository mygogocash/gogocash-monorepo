import { ScrollView, StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { mapPublicShopCoupons } from "@mobile/api/shopCouponMapper";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { ShopCouponDeals } from "@mobile/components/shop/ShopCouponDeals";
import { useCopy } from "@mobile/i18n/useCopy";
import { spacing } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/**
 * Every live coupon, across every brand (#2611).
 *
 * Brand coupons reached members in exactly one place before this — a shop's own
 * detail page — so anyone who did not already have a brand in mind could not
 * find a single one. This is the customer half of a catalogue admin has been
 * able to fill since the coupon form shipped.
 *
 * Deliberately flat and untaxonomised. A coupon carries no category of its own,
 * only its brand's, which cannot express a free-delivery code or a student
 * discount — so grouping by that would sort the list by the wrong thing. The
 * server returns soonest-to-expire first, which is the ordering that matters
 * when the thing being listed expires.
 */
export function CustomerCouponDirectoryScreen() {
  const router = useRouter();
  const styles = useThemedStyles(createStyles);
  const tc = useCopy();

  const couponResource = useCustomerAccountResource<never[], unknown>({
    fixtureData: [],
    resourceId: "publicCoupons",
  });
  const coupons = mapPublicShopCoupons(couponResource.data);

  /**
   * Browse is discovery, not redemption. Sending the member to the brand page
   * keeps one place responsible for a coupon's terms, remaining quantity and
   * per-member usage — none of which this unauthenticated list can know.
   */
  const openCouponBrand = (coupon: ShopCoupon) => {
    if (!coupon.brandId) return;
    router.push(`/shop/${encodeURIComponent(coupon.brandId)}`);
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <View style={styles.section}>
        <ShopCouponDeals
          // Fallbacks for a row whose brand did not populate. Every row in this
          // list should carry its own brand; an empty string is preferable to
          // printing another brand's name over someone else's coupon.
          brandId=""
          brandName=""
          coupons={coupons}
          emptySubtitle={tc(
            "Check back soon for new deals from your favourite brands.",
          )}
          emptyTitle={tc("No coupons right now")}
          onRetry={couponResource.retry}
          onUseCoupon={openCouponBrand}
          status={couponResource.status}
          title={tc("Coupons")}
        />
      </View>
    </ScrollView>
  );
}

const createStyles = () =>
  StyleSheet.create({
    content: {
      paddingBottom: spacing.xl,
    },
    section: {
      paddingHorizontal: spacing.md,
      paddingTop: spacing.md,
    },
  });
