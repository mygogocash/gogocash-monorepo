import { ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { RefreshControl } from "@mobile/components/RefreshControl";
import { useRouter } from "expo-router";

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { mapPublicShopCoupons } from "@mobile/api/shopCouponMapper";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { ProfileSubPageTopBar } from "@mobile/components/ProfileSubPageFrame";
import { ShopCouponDeals } from "@mobile/components/shop/ShopCouponDeals";
import { mobileShellLayout } from "@mobile/design/webDesignParity";
import { usePullToRefresh } from "@mobile/hooks/usePullToRefresh";
import { useCopy } from "@mobile/i18n/useCopy";
import { useTheme } from "@mobile/theme/ThemeProvider";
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
  const { width } = useWindowDimensions();
  // A stack page with no tab bar of its own: on a phone the back row is the
  // only way out (desktop navigates from its header, as the sub-pages do).
  const phoneBackRow = width < mobileShellLayout.desktopBreakpoint;
  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.navigate("/");
  };

  const couponResource = useCustomerAccountResource<never[], unknown>({
    fixtureData: [],
    resourceId: "publicCoupons",
  });
  const coupons = mapPublicShopCoupons(couponResource.data);
  // Pull to refresh on a phone (desktop has no pull): the coupon list, read again.
  const { colors } = useTheme();
  const pull = usePullToRefresh(() => couponResource.retry());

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
    <ScrollView
      contentContainerStyle={styles.content}
      refreshControl={
        phoneBackRow ? (
          <RefreshControl onRefresh={pull.onRefresh} refreshing={pull.refreshing} tintColor={colors.primaryDark} />
        ) : undefined
      }
      testID="coupon-directory-scroll"
    >
      {phoneBackRow ? <ProfileSubPageTopBar onBackPress={goBack} title={tc("Coupons")} /> : null}
      <View style={[styles.section, phoneBackRow ? styles.sectionUnderBackRow : null]}>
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
          // The back row already names the page.
          showTitle={!phoneBackRow}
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
    // The back row carries its own bottom gap.
    sectionUnderBackRow: {
      paddingTop: 0,
    },
  });
