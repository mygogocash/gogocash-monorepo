import { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import Svg, { Line } from "react-native-svg";

import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { useShopCouponEngagement } from "@mobile/components/shop/useShopCouponEngagement";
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
import { dealExpiry } from "@mobile/screens/v2/deals/couponPresentation";
import { Text } from "@mobile/theme/AppText";
import { ArrowRight, Check, Clock3, Copy, Tag } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import {
  resolveShopV2CouponAction,
  shopV2CouponConditions,
  shopV2CouponNote,
  shopV2CouponQuantity,
  shopV2CouponValue,
} from "./shopV2CouponModel";

const STUB_WIDTH = 96;
const NOTCH = 18;
const DOT = 3;
/**
 * Longer codes stack above a full-width Copy row: beside the action they would
 * not fit the ticket body on a phone, and a code is never cut short.
 */
export const SHOP_V2_COUPON_CODE_STACK_AT = 11;

type ShopV2CouponTicketProps = {
  /** The coupon's own brand when it has one, else the page's brand. */
  readonly brandId: string;
  readonly brandName: string;
  readonly coupon: ShopCoupon;
  readonly index: number;
  /** One Bangkok-day clock for the whole list (useBangkokDayClock). */
  readonly now: number;
  /** The screen's handleUseCoupon: it mints and opens; the ticket never does. */
  readonly onUseCoupon: (coupon: ShopCoupon) => void;
};

/*
 * v2 brand-page voucher ticket (Gojek GoFood promo pattern). It keeps the
 * information hierarchy of the owner's 2026-09-05 "Design D" card — brand,
 * title, value, conditions, limit, validity, action — in the v2 Promos
 * styling: a Deals-tint stub carrying the saving in strong ink, a perforated
 * tear, then the coupon's own facts and one action.
 *
 * Presentation only. A visible code copies to the clipboard here; a code-less
 * coupon hands the coupon to the screen's `onUseCoupon`, which owns login,
 * the mint, the redirect and activation analytics. Coupon view/copy
 * engagement goes through useShopCouponEngagement, the legacy card's sinks.
 */
export function ShopV2CouponTicket({
  brandId,
  brandName,
  coupon,
  index,
  now,
  onUseCoupon,
}: ShopV2CouponTicketProps) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tone = getServiceTone(colors, "deals");
  const tc = useCopy();
  const locale = useActiveLocale();
  const engagement = useShopCouponEngagement(coupon, brandId);
  const [termsOpen, setTermsOpen] = useState(false);
  const { style: entrance } = useSessionEntrance(
    `shop-v2-coupon:${coupon.id}`,
    index,
    "rise",
  );

  const saving = shopV2CouponValue(coupon, tc);
  const conditions = shopV2CouponConditions(coupon, tc);
  const quantity = shopV2CouponQuantity(coupon, tc);
  const expiry = dealExpiry(coupon, now, locale, tc);
  const action = resolveShopV2CouponAction(coupon);
  const adminNote = shopV2CouponNote(coupon);
  const hasTerms = Boolean(coupon.termsAndConditions || adminNote);

  return (
    <Animated.View
      role="listitem"
      style={index < motion.staggerMaxItems ? entrance : undefined}
      testID={`shop-v2-coupon-${coupon.id}`}
    >
      <SurfaceCard style={styles.ticket}>
        <View style={[styles.stub, { backgroundColor: tone.tint }]}>
          <View
            accessibilityElementsHidden
            aria-hidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.stubGlyph, { backgroundColor: colors.card }]}
          >
            <Tag color={tone.fg} size={saving ? 16 : 22} weight="duotone" />
          </View>
          {saving ? (
            <>
              <Text
                numberOfLines={3}
                style={[styles.value, { color: surfaces.inkStrong }]}
                testID="coupon-headline"
              >
                {saving.value}
              </Text>
              {saving.cap ? (
                <Text
                  numberOfLines={2}
                  style={[styles.cap, { color: colors.ink }]}
                  testID="coupon-cap"
                >
                  {saving.cap}
                </Text>
              ) : null}
            </>
          ) : null}
        </View>
        <View style={styles.body}>
          <View style={styles.metaRow}>
            <Text
              numberOfLines={1}
              style={[styles.brand, { color: colors.muted }]}
              testID="coupon-brand"
            >
              {brandName}
            </Text>
            {expiry?.urgent ? (
              <StatusChip label={expiry.label} testID="coupon-period" tone="pending" />
            ) : null}
          </View>
          <Text
            numberOfLines={2}
            style={[styles.title, { color: surfaces.inkStrong }]}
            testID="coupon-name"
          >
            {coupon.name}
          </Text>
          <Text
            style={[styles.conditions, { color: colors.muted }]}
            testID="coupon-conditions"
          >
            {conditions}
          </Text>
          {quantity ? (
            <Text
              style={[styles.quantity, { color: colors.ink }]}
              testID="coupon-quantity"
            >
              {quantity}
            </Text>
          ) : null}
          {expiry && !expiry.urgent ? (
            <View style={styles.expiry}>
              <View
                accessibilityElementsHidden
                aria-hidden
                importantForAccessibility="no-hide-descendants"
              >
                <Clock3 color={colors.muted} size={14} />
              </View>
              <Text
                style={[styles.expiryText, { color: colors.muted }]}
                testID="coupon-period"
              >
                {expiry.label}
              </Text>
            </View>
          ) : null}
          <View style={styles.action}>
            {action === "copy" && coupon.code ? (
              <CouponCodeButton
                code={coupon.code}
                couponId={coupon.id}
                onCopied={engagement.copied}
              />
            ) : action === "use" ? (
              <SpringPressable
                accessibilityLabel={`${tc("Get code now!")} ${coupon.name}`}
                accessibilityRole="button"
                contentStyle={[styles.usePill, { backgroundColor: colors.primary }]}
                onPress={() => {
                  // Legacy parity: using a link-only coupon is its "use"
                  // signal, sent before the screen's handoff.
                  engagement.used();
                  onUseCoupon(coupon);
                }}
                pressScale={motion.scale.subtlePress}
                style={styles.usePillBox}
                testID={`shop-v2-coupon-use-${coupon.id}`}
              >
                <Text style={[styles.usePillText, { color: colors.onPrimary }]}>
                  {tc("Get code")}
                </Text>
                <ArrowRight color={colors.onPrimary} size={16} weight="bold" />
              </SpringPressable>
            ) : (
              <Text style={[styles.notice, { color: colors.muted }]}>
                {action === "codeUnavailable"
                  ? tc("Coupon code unavailable")
                  : tc("Coupon link unavailable")}
              </Text>
            )}
          </View>
          {hasTerms ? (
            <View style={styles.terms}>
              <SpringPressable
                accessibilityLabel={
                  termsOpen
                    ? `${tc("Hide terms & conditions")}: ${coupon.name}`
                    : `${tc("Read terms & conditions for")} ${coupon.name}`
                }
                accessibilityRole="button"
                accessibilityState={{ expanded: termsOpen }}
                // accessibilityState alone leaves aria-expanded unset on web.
                aria-expanded={termsOpen}
                contentStyle={styles.termsToggle}
                onPress={() => setTermsOpen((open) => !open)}
                pressScale={motion.scale.subtlePress}
                style={styles.termsToggleBox}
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
                    <Text
                      style={[styles.termsText, { color: colors.muted }]}
                      testID="coupon-terms-description"
                    >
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
        <TicketTear dotColor={tone.fg} />
      </SurfaceCard>
    </Animated.View>
  );
}

/** The perforation: a dotted tear on the stub's edge between two notches. */
function TicketTear({ dotColor }: { readonly dotColor: string }) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const notch = {
    left: STUB_WIDTH - NOTCH / 2,
    backgroundColor: surfaces.page,
    borderColor: surfaces.borderSubtle,
  };
  return (
    <>
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        style={styles.perforation}
      >
        <Svg height="100%" width={DOT}>
          <Line
            stroke={dotColor}
            strokeDasharray={`0.1 ${DOT * 2.5}`}
            strokeLinecap="round"
            strokeOpacity={0.45}
            strokeWidth={DOT}
            x1={DOT / 2}
            x2={DOT / 2}
            y1={DOT / 2}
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
 * The code, tappable as one control (legacy "Get code {code}" pill, v2 Promos
 * styling). A successful copy commits the `valueCopied` haptic and the app's
 * toast, then reports the copy; the trailing label swaps to a check + "Copied"
 * for the toast's dwell. A failed copy says so and reports nothing.
 */
function CouponCodeButton({
  code,
  couponId,
  onCopied,
}: {
  readonly code: string;
  readonly couponId: string;
  readonly onCopied: () => void;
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
      onCopied();
    });
  };

  const handleLongPress = () => {
    playHaptic("longPressMenu");
    handleCopy();
  };

  const handleAccessibilityAction = (event: {
    nativeEvent: { actionName: string };
  }) => {
    if (event.nativeEvent.actionName === "copy") {
      handleCopy();
    }
  };

  const ActionIcon = copied ? Check : Copy;
  const stacked = code.length >= SHOP_V2_COUPON_CODE_STACK_AT;
  return (
    <SpringPressable
      accessibilityActions={[
        {
          name: "copy",
          label: `${tc("Copy code")} ${code}`,
        },
      ]}
      accessibilityLabel={copied ? tc("Copied") : `${tc("Copy code")} ${code}`}
      accessibilityRole="button"
      contentStyle={[
        styles.codeBox,
        stacked ? styles.codeBoxStacked : null,
        { backgroundColor: tone.tint, borderColor: tone.fg },
      ]}
      onAccessibilityAction={handleAccessibilityAction}
      onLongPress={handleLongPress}
      onPress={handleCopy}
      pressScale={motion.scale.subtlePress}
      testID={`shop-v2-coupon-code-${couponId}`}
    >
      {/* Wraps rather than truncates: the member types this code at checkout. */}
      <Text
        numberOfLines={2}
        style={[
          styles.codeText,
          stacked ? styles.codeTextStacked : null,
          { color: surfaces.inkStrong },
        ]}
        testID={`shop-v2-coupon-code-text-${couponId}`}
      >
        {code}
      </Text>
      <Animated.View
        style={[styles.codeAction, stacked ? styles.codeActionStacked : null, revealStyle]}
      >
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
    overflow: "hidden",
  },
  stub: {
    width: STUB_WIDTH,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: v2Space.xs,
    paddingVertical: v2Space.md,
  },
  stubGlyph: {
    alignItems: "center",
    justifyContent: "center",
    width: 32,
    height: 32,
    borderRadius: v2Shape.pill,
    marginBottom: 2,
  },
  value: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
    textAlign: "center",
  },
  cap: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
    textAlign: "center",
  },
  body: {
    flex: 1,
    gap: 6,
    paddingVertical: 14,
    paddingLeft: 18,
    paddingRight: 14,
  },
  metaRow: {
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
  title: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
  },
  conditions: {
    fontSize: 13,
    lineHeight: 18,
  },
  quantity: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  expiry: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  expiryText: {
    flexShrink: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "500",
  },
  action: {
    marginTop: 4,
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
    paddingHorizontal: v2Space.sm,
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderRadius: v2Shape.pill,
  },
  codeBoxStacked: {
    flexDirection: "column",
    alignItems: "stretch",
    gap: 4,
    paddingVertical: v2Space.xs,
    borderRadius: v2Shape.card,
  },
  codeText: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "800",
    letterSpacing: 1,
  },
  codeTextStacked: {
    flexBasis: "auto",
    textAlign: "center",
  },
  codeAction: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  codeActionStacked: {
    justifyContent: "center",
  },
  codeActionText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  usePillBox: {
    alignSelf: "flex-start",
  },
  usePill: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    minHeight: 44,
    paddingHorizontal: v2Space.md,
    borderRadius: v2Shape.pill,
  },
  usePillText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "700",
  },
  terms: {
    gap: 4,
  },
  termsToggleBox: {
    alignSelf: "flex-start",
  },
  termsToggle: {
    justifyContent: "center",
    minHeight: 44,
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
    left: STUB_WIDTH - DOT / 2,
    width: DOT,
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
