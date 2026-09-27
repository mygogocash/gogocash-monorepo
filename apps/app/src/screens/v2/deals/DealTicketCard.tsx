import { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import Svg, { Line } from "react-native-svg";

import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { BrandLogoTile } from "@mobile/components/BrandLogoTile";
import { LinearGradientFill } from "@mobile/components/GradientFill";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { StatusChip } from "@mobile/components/v2/StatusChip";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useToast } from "@mobile/hooks/useToast";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { toastErrorMessages } from "@mobile/i18n/toastMessages";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { Text } from "@mobile/theme/AppText";
import {
  Check,
  ChevronRight,
  Clock3,
  Copy,
  Tag,
} from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import {
  minimumTapTargetStyle,
  TAP_TARGET_HIT_SLOP,
} from "@mobile/theme/tapTarget";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import {
  conditionParts,
  dealExpiry,
  discountHeadline,
  hasVisibleCode,
} from "@mobile/screens/v2/deals/couponPresentation";
import type { CouponEngagement } from "@mobile/screens/v2/deals/useCouponEngagement";

const STUB_WIDTH = 76;
const FEATURED_STUB_WIDTH = 64;
const NOTCH = 18;
/*
 * Merchant logos are drawn for a white ground; a dark-on-transparent mark
 * vanishes on the dark card, so the plate stays white in both themes.
 */
const LOGO_PLATE = "#FFFFFF";
const LOGO_PLATE_INK = "#1F2421";

type DealCardProps = {
  readonly coupon: ShopCoupon;
  readonly engagement: CouponEngagement;
  readonly now: number;
  readonly onOpenShop: (coupon: ShopCoupon) => void;
};

/*
 * Gojek-pattern voucher ticket for the v2 Deals list: a coloured stub in the
 * Deals hue carrying the brand's logo plate, a perforated tear (notches plus
 * a dashed edge), then the coupon's own facts — the saving as stated, the
 * conditions, the real expiry, the code with a copy button, and the way to
 * the brand page (which stays responsible for terms, remaining quantity and
 * activation). No invented countdowns, badges or rankings.
 */
export function DealTicketCard({
  coupon,
  engagement,
  index,
  now,
  onOpenShop,
}: DealCardProps & { readonly index: number }) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const locale = useActiveLocale();
  const [termsOpen, setTermsOpen] = useState(false);
  const { style: entrance } = useSessionEntrance(
    `deals-v2:${coupon.id}`,
    index,
    "rise",
  );

  useEffect(() => {
    engagement.viewed(coupon);
  }, [coupon, engagement]);

  const headline = discountHeadline(coupon, tc);
  const conditions = conditionParts(coupon, tc).join(" · ");
  const expiry = dealExpiry(coupon, now, locale, tc);
  const brandName = coupon.brandName ?? "";
  const code = hasVisibleCode(coupon) ? coupon.code : null;
  // Admin types this in a textarea; flow it as one paragraph, with the terms.
  const adminNote = coupon.description?.replace(/\s+/g, " ").trim() || null;
  const hasTerms = Boolean(coupon.termsAndConditions || adminNote);

  return (
    <Animated.View
      style={index < motion.staggerMaxItems ? entrance : undefined}
      testID={`deals-v2-card-${coupon.id}`}
    >
      <SurfaceCard style={styles.ticket}>
        <TicketStub coupon={coupon} width={STUB_WIDTH} />
        <View style={styles.body}>
          <View style={styles.brandRow}>
            <Text numberOfLines={1} style={[styles.brand, { color: colors.muted }]}>
              {brandName}
            </Text>
            {expiry?.urgent ? (
              <StatusChip label={expiry.label} tone="danger" />
            ) : null}
          </View>
          <Text
            numberOfLines={2}
            style={[styles.headline, { color: surfaces.inkStrong }]}
          >
            {headline ?? coupon.name}
          </Text>
          {headline ? (
            <Text numberOfLines={2} style={[styles.name, { color: colors.ink }]}>
              {coupon.name}
            </Text>
          ) : null}
          {conditions ? (
            <Text
              numberOfLines={2}
              style={[styles.conditions, { color: colors.muted }]}
            >
              {conditions}
            </Text>
          ) : null}
          {code ? (
            <CouponCodeButton code={code} coupon={coupon} engagement={engagement} />
          ) : coupon.codeEnabled ? (
            <Text style={[styles.notice, { color: colors.muted }]}>
              {tc("Coupon code unavailable")}
            </Text>
          ) : !coupon.destinationUrl ? (
            <Text style={[styles.notice, { color: colors.muted }]}>
              {tc("Coupon link unavailable")}
            </Text>
          ) : null}
          <View style={styles.footer}>
            {expiry && !expiry.urgent ? (
              <View style={styles.expiry}>
                <Clock3 color={colors.muted} size={14} />
                <Text style={[styles.expiryText, { color: colors.muted }]}>
                  {expiry.label}
                </Text>
              </View>
            ) : (
              <View style={styles.footerSpacer} />
            )}
            {coupon.brandId ? (
              <SpringPressable
                accessibilityLabel={`${tc("Go to shop")} ${brandName}`.trim()}
                accessibilityRole="button"
                contentStyle={[
                  styles.shopPill,
                  {
                    backgroundColor: code ? colors.primarySoft : colors.primary,
                  },
                ]}
                onPress={() => {
                  // Legacy parity: using a link-only coupon is its "use" signal.
                  if (!code) engagement.used(coupon);
                  onOpenShop(coupon);
                }}
                testID={`deals-v2-shop-${coupon.id}`}
              >
                <Text
                  style={[
                    styles.shopPillText,
                    { color: code ? colors.accentSoft : colors.onPrimary },
                  ]}
                >
                  {tc("Go to shop")}
                </Text>
                <ChevronRight
                  color={code ? colors.accentSoft : colors.onPrimary}
                  size={16}
                />
              </SpringPressable>
            ) : null}
          </View>
          {hasTerms ? (
            <View style={styles.terms}>
              <SpringPressable
                accessibilityLabel={`${tc(
                  termsOpen ? "Hide terms & conditions" : "Read terms & conditions for",
                )} ${termsOpen ? "" : coupon.name}`.trim()}
                accessibilityRole="button"
                accessibilityState={{ expanded: termsOpen }}
                contentStyle={minimumTapTargetStyle}
                hitSlop={TAP_TARGET_HIT_SLOP}
                onPress={() => setTermsOpen((open) => !open)}
                pressScale={motion.scale.subtlePress}
                style={styles.termsToggle}
              >
                <Text style={[styles.termsToggleText, { color: colors.accent }]}>
                  {tc(
                    termsOpen
                      ? "Hide terms & conditions"
                      : "Read terms & conditions",
                  )}
                </Text>
              </SpringPressable>
              {termsOpen ? (
                <>
                  {adminNote ? (
                    <Text style={[styles.termsText, { color: colors.muted }]}>
                      {adminNote}
                    </Text>
                  ) : null}
                  {coupon.termsAndConditions ? (
                    <Text style={[styles.termsText, { color: colors.muted }]}>
                      {coupon.termsAndConditions}
                    </Text>
                  ) : null}
                </>
              ) : null}
            </View>
          ) : null}
        </View>
        <TicketTear stubWidth={STUB_WIDTH} />
      </SurfaceCard>
    </Animated.View>
  );
}

/*
 * Featured "Ending soon" rail card: the same ticket language, compact, and
 * one target — the brand page. The code and terms live on the list card, so
 * the rail never nests a second button inside the card.
 */
export function FeaturedDealTicket({
  coupon,
  engagement,
  now,
  onOpenShop,
  width,
}: DealCardProps & { readonly width: number }) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const locale = useActiveLocale();

  useEffect(() => {
    engagement.viewed(coupon);
  }, [coupon, engagement]);

  const headline = discountHeadline(coupon, tc);
  const expiry = dealExpiry(coupon, now, locale, tc);
  const brandName = coupon.brandName ?? "";
  const title = headline ?? coupon.name;

  return (
    <SpringPressable
      accessibilityLabel={[title, brandName, expiry?.label, tc("Go to shop")]
        .filter(Boolean)
        .join(", ")}
      accessibilityRole="button"
      disabled={!coupon.brandId}
      onPress={() => onOpenShop(coupon)}
      pressScale={motion.scale.subtlePress}
      style={{ width }}
      testID={`deals-v2-featured-${coupon.id}`}
    >
      <View
        style={[
          styles.ticket,
          styles.featuredTicket,
          {
            backgroundColor: colors.card,
            borderColor: surfaces.borderSubtle,
          },
        ]}
      >
        <TicketStub coupon={coupon} width={FEATURED_STUB_WIDTH} />
        <View style={[styles.body, styles.featuredBody]}>
          <Text numberOfLines={1} style={[styles.brand, { color: colors.muted }]}>
            {brandName}
          </Text>
          <Text
            numberOfLines={2}
            style={[styles.headline, { color: surfaces.inkStrong }]}
          >
            {title}
          </Text>
          {expiry ? (
            expiry.urgent ? (
              <StatusChip label={expiry.label} tone="danger" />
            ) : (
              <Text style={[styles.expiryText, { color: colors.muted }]}>
                {expiry.label}
              </Text>
            )
          ) : null}
        </View>
        <TicketTear stubWidth={FEATURED_STUB_WIDTH} />
      </View>
    </SpringPressable>
  );
}

function TicketStub({
  coupon,
  width,
}: {
  readonly coupon: ShopCoupon;
  readonly width: number;
}) {
  const { colors } = useTheme();
  const tone = getServiceTone(colors, "deals");
  const uri = coupon.brandLogoUri;
  const plate = width - 24;
  const inner = plate - 6;
  return (
    <View
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.stub, { width }]}
    >
      <LinearGradientFill
        direction="diagonal135"
        stops={[
          ["0", tone.gradient[0]],
          ["1", tone.gradient[1]],
        ]}
      />
      <View
        style={[
          styles.logoPlate,
          {
            width: plate,
            height: plate,
            borderRadius: plate / 2,
            backgroundColor: uri ? LOGO_PLATE : tone.tint,
          },
        ]}
      >
        {uri || coupon.brandName ? (
          <BrandLogoTile
            brand={coupon.brandName ?? ""}
            containerStyle={{
              width: inner,
              height: inner,
              borderRadius: inner / 2,
              backgroundColor: uri ? LOGO_PLATE : tone.tint,
            }}
            fallbackTextStyle={[
              styles.logoFallback,
              { color: uri ? LOGO_PLATE_INK : tone.fg },
            ]}
            source={uri ? { uri } : null}
            sourceKey={uri ?? coupon.id}
            tint={tone.tint}
          />
        ) : (
          <Tag color={tone.fg} size={22} weight="duotone" />
        )}
      </View>
    </View>
  );
}

/** The perforation: a dashed tear on the stub's edge and two notches. */
function TicketTear({ stubWidth }: { readonly stubWidth: number }) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const notch = {
    left: stubWidth - NOTCH / 2,
    backgroundColor: surfaces.page,
    borderColor: surfaces.borderSubtle,
  };
  return (
    <>
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.perforation, { left: stubWidth - 1 }]}
      >
        <Svg height="100%" width={2}>
          <Line
            stroke={colors.card}
            strokeDasharray="4 4"
            strokeWidth={2}
            x1={1}
            x2={1}
            y1={0}
            y2="100%"
          />
        </Svg>
      </View>
      <View style={[styles.notch, styles.notchTop, notch]} />
      <View style={[styles.notch, styles.notchBottom, notch]} />
    </>
  );
}

/*
 * The code, tappable as one control. Copy commits the `valueCopied` haptic and
 * the app's toast; the trailing label swaps to a check + "Copied" with a quick
 * fade, then returns after the toast's dwell. A failed copy says so.
 */
function CouponCodeButton({
  code,
  coupon,
  engagement,
}: {
  readonly code: string;
  readonly coupon: ShopCoupon;
  readonly engagement: CouponEngagement;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tone = getServiceTone(colors, "deals");
  const tc = useCopy();
  const toast = useToast();
  const reducedMotion = useReducedMotion();
  const [copied, setCopied] = useState(false);
  const reveal = useSharedValue(1);
  const alive = useRef(true);
  // Fade only when the label actually changes — never on mount.
  const previous = useRef(copied);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), motion.duration.toast);
    return () => clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    const changed = previous.current !== copied;
    previous.current = copied;
    if (!changed || reducedMotion) {
      reveal.value = 1;
      return;
    }
    reveal.value = 0;
    reveal.value = withTiming(1, timingConfig(motion.duration.fast, "out"));
  }, [copied, reducedMotion, reveal]);

  const revealStyle = useAnimatedStyle(
    () => ({
      opacity: reveal.value,
      transform: [{ scale: 0.92 + 0.08 * reveal.value }],
    }),
    Platform.OS === "web" ? [] : undefined,
  );

  const handleCopy = () => {
    void copyToClipboard(code).then((ok) => {
      if (!alive.current) return;
      if (!ok) {
        toast.show(tc(toastErrorMessages.copyFailed), { variant: "error" });
        return;
      }
      playHaptic("valueCopied");
      toast.show(tc("Copied to clipboard"));
      setCopied(true);
      engagement.copied(coupon);
    });
  };

  const ActionIcon = copied ? Check : Copy;
  return (
    <SpringPressable
      accessibilityLabel={copied ? tc("Copied") : `${tc("Copy code")} ${code}`}
      accessibilityRole="button"
      contentStyle={[
        styles.codeBox,
        { backgroundColor: tone.tint, borderColor: tone.fg },
      ]}
      onPress={handleCopy}
      pressScale={motion.scale.subtlePress}
      testID={`deals-v2-code-${coupon.id}`}
    >
      <Tag color={tone.fg} size={16} weight="duotone" />
      <Text
        numberOfLines={1}
        style={[styles.codeText, { color: surfaces.inkStrong }]}
      >
        {code}
      </Text>
      <Animated.View style={[styles.codeAction, revealStyle]}>
        <ActionIcon color={tone.fg} size={16} weight="bold" />
        <Text style={[styles.codeActionText, { color: surfaces.inkStrong }]}>
          {copied ? tc("Copied") : tc("Copy")}
        </Text>
      </Animated.View>
    </SpringPressable>
  );
}

const styles = StyleSheet.create({
  ticket: {
    flexDirection: "row",
    borderWidth: 1,
    borderRadius: v2Shape.card,
    overflow: "hidden",
  },
  featuredTicket: {
    minHeight: 112,
  },
  stub: {
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  logoPlate: {
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: "rgba(255, 255, 255, 0.7)",
  },
  logoFallback: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
    paddingHorizontal: 2,
  },
  body: {
    flex: 1,
    gap: 6,
    paddingVertical: 14,
    paddingLeft: 16,
    paddingRight: 14,
  },
  featuredBody: {
    justifyContent: "center",
    paddingVertical: 12,
  },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.xs,
  },
  brand: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  headline: {
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "800",
  },
  name: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
  },
  conditions: {
    fontSize: 13,
    lineHeight: 18,
  },
  notice: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  codeBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.xs,
    minHeight: 44,
    marginTop: 4,
    paddingHorizontal: v2Space.sm,
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderRadius: v2Shape.logo,
  },
  codeText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "800",
    letterSpacing: 1,
  },
  codeAction: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  codeActionText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  footer: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: v2Space.xs,
    marginTop: 2,
  },
  footerSpacer: {
    flexGrow: 1,
  },
  expiry: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    gap: 4,
  },
  expiryText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "500",
  },
  shopPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 44,
    paddingHorizontal: v2Space.md,
    borderRadius: v2Shape.pill,
  },
  shopPillText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "700",
  },
  terms: {
    gap: 6,
  },
  termsToggle: {
    alignSelf: "flex-start",
  },
  termsToggleText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  termsText: {
    fontSize: 13,
    lineHeight: 20,
  },
  perforation: {
    position: "absolute",
    top: NOTCH / 2 + 4,
    bottom: NOTCH / 2 + 4,
    width: 2,
    pointerEvents: "none",
  },
  notch: {
    position: "absolute",
    width: NOTCH,
    height: NOTCH,
    borderRadius: NOTCH / 2,
    borderWidth: 1,
  },
  notchTop: {
    top: -NOTCH / 2,
  },
  notchBottom: {
    bottom: -NOTCH / 2,
  },
});
