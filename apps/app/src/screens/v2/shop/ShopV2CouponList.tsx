import { StyleSheet, View } from "react-native";

import type { CustomerAccountResourceStatus } from "@mobile/account/customerAccountResource";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { SectionHeaderV2 } from "@mobile/components/v2/SectionHeaderV2";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useCopy } from "@mobile/i18n/useCopy";
import { dealCountLabel } from "@mobile/screens/v2/deals/couponPresentation";
import { useBangkokDayClock } from "@mobile/screens/v2/deals/useBangkokDayClock";
import { Text } from "@mobile/theme/AppText";
import { AlertCircle, Tag } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import { ShopV2CouponTicket } from "./ShopV2CouponTicket";
import { resolveShopV2CouponListState } from "./shopV2CouponModel";

/** Exactly the props ShopDetailV2Body hands the legacy ShopCouponDeals. */
export type ShopV2CouponListProps = {
  readonly brandId: string;
  /** Shown on each ticket unless the coupon names its own brand. */
  readonly brandName: string;
  readonly coupons: readonly ShopCoupon[];
  readonly emptySubtitle: string;
  readonly emptyTitle: string;
  readonly onRetry: () => void;
  /** The screen's handleUseCoupon (login-then-mint / coupon mint unchanged). */
  readonly onUseCoupon: (coupon: ShopCoupon) => void;
  readonly status: CustomerAccountResourceStatus;
  readonly title: string;
};

const SKELETON_TICKETS = [0, 1] as const;
const SKELETON_TICKET_HEIGHT = 156;

/*
 * v2 brand-page coupon section: a SectionHeaderV2 with the page's own title
 * and the real coupon count, then Gojek-style voucher tickets
 * (ShopV2CouponTicket). The state rules are the legacy list's
 * (resolveShopV2CouponListState): a shape-matched skeleton while loading, a
 * retry card on error / offline / disabled, the page's empty copy only once
 * the list has loaded with nothing in it, and coupons already in hand stay on
 * screen through a refresh.
 */
export function ShopV2CouponList({
  brandId,
  brandName,
  coupons,
  emptySubtitle,
  emptyTitle,
  onRetry,
  onUseCoupon,
  status,
  title,
}: ShopV2CouponListProps) {
  const tc = useCopy();
  const now = useBangkokDayClock();
  const state = resolveShopV2CouponListState(status, coupons.length);

  return (
    <View style={styles.section} testID="shop-v2-coupon-list">
      <SectionHeaderV2
        subtitle={state.list ? dealCountLabel(coupons.length, tc) : undefined}
        testID="shop-v2-coupon-list-header"
        title={tc(title)}
      />
      {state.loading ? <CouponsLoading title={title} /> : null}
      {state.error ? <CouponsError onRetry={onRetry} title={title} /> : null}
      {state.empty ? (
        <CouponsEmpty subtitle={emptySubtitle} title={emptyTitle} />
      ) : null}
      {state.list ? (
        <View accessibilityRole="list" style={styles.list}>
          {coupons.map((coupon, index) => (
            // A coupon that knows its own brand wins over the page's brand
            // (the cross-brand browse, #2611); a shop page's coupons carry
            // none and fall back to the brand the page is about.
            <ShopV2CouponTicket
              brandId={coupon.brandId ?? brandId}
              brandName={coupon.brandName ?? brandName}
              coupon={coupon}
              index={index}
              key={coupon.id}
              now={now}
              onUseCoupon={onUseCoupon}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/*
 * One progressbar with one human label (#1868): the shimmer blocks are
 * decorative and hidden, so the announcement lives on the wrapper. The label
 * reuses the section's own title, like the legacy list.
 */
function CouponsLoading({ title }: { readonly title: string }) {
  const tc = useCopy();
  return (
    <View
      accessibilityLabel={`${tc("Loading…")} ${tc(title)}`}
      accessibilityLiveRegion="polite"
      accessibilityRole="progressbar"
      style={styles.list}
      testID="shop-v2-coupon-loading"
    >
      {SKELETON_TICKETS.map((row) => (
        <ShimmerBlock height={SKELETON_TICKET_HEIGHT} key={row} radius={v2Shape.card} />
      ))}
    </View>
  );
}

function CouponsError({
  onRetry,
  title,
}: {
  readonly onRetry: () => void;
  readonly title: string;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  return (
    <SurfaceCard style={styles.errorCard} testID="shop-v2-coupon-error">
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
      >
        <AlertCircle color={colors.muted} size={28} weight="duotone" />
      </View>
      <Text style={[styles.errorText, { color: surfaces.inkStrong }]}>
        {tc("Coupons didn't load. Please try again.")}
      </Text>
      <SpringPressable
        accessibilityLabel={`${tc("Try again")}: ${tc(title)}`}
        accessibilityRole="button"
        contentStyle={[styles.retryButton, { backgroundColor: colors.primarySoft }]}
        onPress={onRetry}
        pressScale={motion.scale.press}
        testID="shop-v2-coupon-retry"
      >
        <Text style={[styles.retryText, { color: colors.accentSoft }]}>
          {tc("Try again")}
        </Text>
      </SpringPressable>
    </SurfaceCard>
  );
}

/* Truthful empty state: the page's own copy, no invented coupons. */
function CouponsEmpty({
  subtitle,
  title,
}: {
  readonly subtitle: string;
  readonly title: string;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tone = getServiceTone(colors, "deals");
  const tc = useCopy();
  return (
    <SurfaceCard style={styles.emptyCard} testID="shop-v2-coupon-empty">
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.emptyArt, { backgroundColor: tone.tint }]}
      >
        <Tag color={tone.fg} size={24} weight="duotone" />
      </View>
      <View style={styles.emptyCopy}>
        <Text style={[styles.emptyTitle, { color: surfaces.inkStrong }]}>
          {tc(title)}
        </Text>
        <Text style={[styles.emptySubtitle, { color: colors.muted }]}>
          {tc(subtitle)}
        </Text>
      </View>
    </SurfaceCard>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: v2Space.md,
  },
  list: {
    gap: v2Space.sm,
  },
  errorCard: {
    alignItems: "center",
    gap: v2Space.sm,
    padding: v2Space.lg,
  },
  errorText: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
    textAlign: "center",
  },
  retryButton: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: v2Space.lg,
    borderRadius: v2Shape.pill,
  },
  retryText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "700",
  },
  emptyCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.sm,
    padding: v2Space.md,
  },
  emptyArt: {
    alignItems: "center",
    justifyContent: "center",
    width: 48,
    height: 48,
    borderRadius: v2Shape.pill,
  },
  emptyCopy: {
    flex: 1,
    gap: 2,
  },
  emptyTitle: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
  },
  emptySubtitle: {
    fontSize: 13,
    lineHeight: 18,
  },
});
