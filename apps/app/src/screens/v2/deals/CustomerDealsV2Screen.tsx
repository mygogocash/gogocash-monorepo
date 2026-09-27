import {
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Platform,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { mapPublicShopCoupons } from "@mobile/api/shopCouponMapper";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { SectionHeaderV2 } from "@mobile/components/v2/SectionHeaderV2";
import { mobileShellLayout } from "@mobile/design/webDesignParity";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { useOpenCustomerV2Link } from "@mobile/navigation/useOpenCustomerV2Link";
import { Text } from "@mobile/theme/AppText";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import {
  availableDealFilters,
  dealCountLabel,
  featuredDeals,
  matchesDealFilter,
  type DealFilterId,
} from "@mobile/screens/v2/deals/couponPresentation";
import { DealsFilterChips } from "@mobile/screens/v2/deals/DealsFilterChips";
import {
  DealsEmptyState,
  DealsErrorState,
  DealsLoadingState,
} from "@mobile/screens/v2/deals/DealsStates";
import {
  DealTicketCard,
  FeaturedDealTicket,
} from "@mobile/screens/v2/deals/DealTicketCard";
import { useBangkokDayClock } from "@mobile/screens/v2/deals/useBangkokDayClock";
import { useCouponEngagement } from "@mobile/screens/v2/deals/useCouponEngagement";

/** Cards painted in the first frame; the rest follow once it has landed. */
const FIRST_PAINT_CARDS = 6;
const FEATURED_GAP = 12;

/**
 * v2 Deals (/coupons), Gojek pattern: large title, attribute filter chips, an
 * optional "Ending soon" rail, and ticket-shaped coupon cards.
 *
 * Same data and rules as the legacy directory (CustomerCouponDirectoryScreen):
 * the public coupon feed through `mapPublicShopCoupons`, in the server's
 * soonest-to-expire order, and browsing leads to the brand page rather than
 * redeeming here — the brand page owns terms, remaining quantity and
 * activation. Only real coupons, real expiry dates and real codes render.
 */
export function CustomerDealsV2Screen() {
  const router = useRouter();
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  const engagement = useCouponEngagement();

  const couponResource = useCustomerAccountResource<never[], unknown>({
    fixtureData: [],
    resourceId: "publicCoupons",
  });
  const coupons = useMemo(
    () => mapPublicShopCoupons(couponResource.data),
    [couponResource.data],
  );
  // One clock for the screen, so every card agrees on what "today" is — and
  // it advances at Bangkok midnight, on focus and on return to the foreground.
  const now = useBangkokDayClock();
  const filters = useMemo(() => availableDealFilters(coupons, now), [coupons, now]);
  const [filter, setFilter] = useState<DealFilterId>("all");
  // A refresh can remove the last coupon a chip matched; fall back to All.
  const activeFilter = filters.some((option) => option.id === filter)
    ? filter
    : "all";
  const visible = useMemo(
    () => coupons.filter((coupon) => matchesDealFilter(coupon, activeFilter, now)),
    [activeFilter, coupons, now],
  );
  const featured = useMemo(() => featuredDeals(coupons, now), [coupons, now]);

  const [paintLimit, setPaintLimit] = useState(FIRST_PAINT_CARDS);
  useEffect(() => {
    if (visible.length <= paintLimit) return;
    const frame = requestAnimationFrame(() =>
      startTransition(() => setPaintLimit(Number.MAX_SAFE_INTEGER)),
    );
    return () => cancelAnimationFrame(frame);
  }, [paintLimit, visible.length]);

  // The list settles in when the filter changes (never on first paint).
  const listIn = useSharedValue(1);
  const lastFilter = useRef(activeFilter);
  useEffect(() => {
    if (lastFilter.current === activeFilter) return;
    lastFilter.current = activeFilter;
    if (reducedMotion) {
      listIn.value = 1;
      return;
    }
    listIn.value = 0;
    listIn.value = withTiming(1, timingConfig(motion.duration.base, "out"));
  }, [activeFilter, listIn, reducedMotion]);
  const listStyle = useAnimatedStyle(
    () => ({
      opacity: listIn.value,
      transform: [{ translateY: (1 - listIn.value) * motion.distance.enterY }],
    }),
    Platform.OS === "web" ? [] : undefined,
  );

  const openShop = useCallback(
    (coupon: ShopCoupon) => {
      if (!coupon.brandId) return;
      router.push(`/shop/${encodeURIComponent(coupon.brandId)}`);
    },
    [router],
  );

  const featuredWidth = Math.min(width - 80, 340);
  const status = couponResource.status;

  let body;
  if (coupons.length > 0) {
    body = (
      <>
        {featured.length > 0 ? (
          <View style={styles.section}>
            <View style={styles.gutter}>
              <SectionHeaderV2 title={tc("Ending soon")} />
            </View>
            <ScrollView
              contentContainerStyle={styles.featuredRail}
              decelerationRate="fast"
              horizontal
              showsHorizontalScrollIndicator={false}
              snapToInterval={featuredWidth + FEATURED_GAP}
              testID="deals-v2-featured"
            >
              {featured.map((coupon) => (
                <FeaturedDealTicket
                  coupon={coupon}
                  engagement={engagement}
                  key={coupon.id}
                  now={now}
                  onOpenShop={openShop}
                  width={featuredWidth}
                />
              ))}
            </ScrollView>
          </View>
        ) : null}
        <View style={styles.section}>
          {filters.length > 1 ? (
            <DealsFilterChips
              onChange={setFilter}
              options={filters}
              value={activeFilter}
            />
          ) : null}
          <Text
            accessibilityLiveRegion="polite"
            style={[styles.count, { color: colors.muted }]}
            testID="deals-v2-count"
          >
            {dealCountLabel(visible.length, tc)}
          </Text>
          <Animated.View
            accessibilityRole="list"
            style={[styles.list, listStyle]}
          >
            {visible.slice(0, paintLimit).map((coupon, index) => (
              <DealTicketCard
                coupon={coupon}
                engagement={engagement}
                index={index}
                key={coupon.id}
                now={now}
                onOpenShop={openShop}
              />
            ))}
          </Animated.View>
        </View>
      </>
    );
  } else if (status === "loading") {
    body = <DealsLoadingState />;
  } else if (status === "error" || status === "offline" || status === "disabled") {
    body = <DealsErrorState onRetry={couponResource.retry} />;
  } else {
    body = <DealsBrowseShopsEmptyState />;
  }

  return (
    <AccountPageShell
      activeRouteId="coupons"
      contentEdgeToEdge
      onRefresh={couponResource.retry}
      title={tc("Promos")}
    >
      <View
        style={[
          styles.page,
          {
            backgroundColor: surfaces.page,
            paddingTop: insets.top + v2Space.md,
          },
        ]}
        testID="deals-v2-screen"
      >
        <View style={styles.header}>
          <Text
            accessibilityRole="header"
            style={[styles.title, { color: surfaces.inkStrong }]}
          >
            {tc("Promos")}
          </Text>
          <Text style={[styles.subtitle, { color: colors.muted }]}>
            {tc("Coupons and codes from partner brands")}
          </Text>
        </View>
        {body}
      </View>
    </AccountPageShell>
  );
}

/**
 * "Browse shops" returns to the existing (tabs) navigator rather than pushing
 * a second one over Deals. Its own component so only the empty state follows
 * the pathname, never the ticket list.
 */
function DealsBrowseShopsEmptyState() {
  const openLink = useOpenCustomerV2Link();
  return <DealsEmptyState onBrowseShops={() => openLink("/shops")} />;
}

const styles = StyleSheet.create({
  page: {
    flexGrow: 1,
    gap: v2Space.module,
    paddingBottom: mobileShellLayout.bottomNavClearance + 18,
  },
  header: {
    gap: 4,
    paddingHorizontal: v2Space.gutter,
  },
  title: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: "800",
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
  },
  section: {
    gap: v2Space.sm,
  },
  gutter: {
    paddingHorizontal: v2Space.gutter,
  },
  featuredRail: {
    flexDirection: "row",
    gap: FEATURED_GAP,
    paddingHorizontal: v2Space.gutter,
    paddingBottom: 4,
  },
  count: {
    fontSize: 13,
    lineHeight: 18,
    paddingHorizontal: v2Space.gutter,
  },
  list: {
    gap: v2Space.md,
    paddingHorizontal: v2Space.gutter,
  },
});
