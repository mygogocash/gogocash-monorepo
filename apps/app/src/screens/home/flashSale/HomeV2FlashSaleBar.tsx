import { useCallback, useEffect, useRef, useState } from "react";
import { iosTextWeight } from "@mobile/design/designMixType";
import { Platform, StyleSheet, useWindowDimensions, View, type LayoutChangeEvent } from "react-native";
import * as ReanimatedModule from "react-native-reanimated";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { resolveFlashSaleAppearance } from "@gogocash/contracts";

import { trackClientEvent } from "@mobile/analytics/bus";
import { LinearGradientFill, type GradientFillStop } from "@mobile/components/GradientFill";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { isFlashSaleEnabled } from "@mobile/config/featureFlags";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { useCopy } from "@mobile/i18n/useCopy";
import { useOpenCustomerV2Link } from "@mobile/navigation/useOpenCustomerV2Link";
import { Text } from "@mobile/theme/AppText";
import { elevationCss } from "@mobile/theme/elevation";
import { ArrowRight, X } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import { useFlashSaleRemainingMs, FlashSaleCountdown } from "./FlashSaleCountdown";
import { FLASH_SALE_COPY } from "./flashSaleCopy";
import { dismissFlashSaleCampaign, useFlashSaleDismissal } from "./flashSaleDismissal";
import {
  FLASH_BAR_ARROW_DISC,
  FLASH_BAR_CLOSE_HIT,
  FLASH_BAR_DOCK_TOP_ROOM,
  FLASH_BAR_HEIGHT,
  FLASH_BAR_PLATE,
  flashSaleBarAccessibilityLabel,
  flashSaleBarOverlayEstimate,
  flashSalePromise,
  flashSaleUpcomingAccessibilityLabel,
  formatFlashSaleStart,
  type FlashSaleView,
} from "./flashSaleModel";
import { useFlashSale } from "./useFlashSale";

export { FLASH_BAR_HEIGHT } from "./flashSaleModel";

/** Where the bar and its arrow lead. I-home adds the `routes.ts` entry. */
export const FLASH_SALE_PAGE_HREF = "/flash-sale";

/*
 * The × badge's hit box fills the room above the plate, kept INSIDE the
 * dock's bounds (Android delivers no touches outside a parent). The room is
 * sized so the hit box ends before the arrow starts; the disc sits at the hit
 * box's bottom, centred on the plate's top edge.
 */
const CLOSE_HIT = FLASH_BAR_CLOSE_HIT;
const CLOSE_DISC = 24;
const DOCK_TOP_ROOM = FLASH_BAR_DOCK_TOP_ROOM;
const GLYPH = 28;
const ARROW_DISC = FLASH_BAR_ARROW_DISC;
/** Lightning shimmer rhythm while live: every 8s, at most 4 times a session. */
const SHIMMER_EVERY_MS = 8_000;
const SHIMMER_MAX_PER_SESSION = 4;

/*
 * Layout animations read off the namespace, so a runtime without them (the
 * render harness) simply gets none. ReduceMotion.System turns the slide into
 * an instant change.
 */
const layoutAnimations = ReanimatedModule as Partial<
  Pick<typeof ReanimatedModule, "SlideInDown" | "SlideOutDown">
>;
const reduceMotionSystem = ReanimatedModule.ReduceMotion?.System;
const BAR_ENTER = layoutAnimations.SlideInDown?.duration(motion.duration.emphasis).reduceMotion(
  reduceMotionSystem,
);
const BAR_EXIT = layoutAnimations.SlideOutDown?.duration(motion.duration.base).reduceMotion(
  reduceMotionSystem,
);

let entrancePlayed = false;
let shimmersPlayed = 0;
const viewedCampaigns = new Set<string>();

/** Test hook: a fresh session for the entrance, shimmer budget and view event. */
export function resetFlashSaleBarSession(): void {
  entrancePlayed = false;
  shimmersPlayed = 0;
  viewedCampaigns.clear();
}

export type HomeV2FlashSaleBarProps = {
  /**
   * Distance from the bottom of the overlay container to the bottom of the
   * bar. I-home passes `tabBarHeight + insets.bottom + 8`.
   */
  readonly bottom?: number;
  /**
   * `dock` (default) pins the bar above the tab bar. `inline` lays it in the
   * page flow as a rounded card (local design mix: under the legacy Home grid).
   */
  readonly placement?: "dock" | "inline";
  /** A keyboard, search overlay or sheet is open: render nothing. */
  readonly hidden?: boolean;
  /**
   * `(true, overlayHeight)` while the bar is on screen and `(false, 0)` when
   * it is not (including on unmount). `overlayHeight` is the room the docked
   * bar takes above `bottom` — the plate plus the × room above it — measured
   * once laid out (larger text grows it) and estimated before that. I-home
   * lifts the Back-to-top pill and the floating widget by `overlayHeight + 8`
   * and pads Home's scroll content to match. Called again when it changes.
   */
  readonly onVisibilityChange?: (visible: boolean, overlayHeight: number) => void;
};

/*
 * The Gojek Flash Sale bar (IMG_2203, owner 2026-09-27): pinned above the v2
 * tab bar on Home. A lightning glyph, "Flash Sale" with a live server-clock
 * countdown, the campaign's one-line promise, a round arrow, and × to hide it
 * for this campaign. Tapping the bar or the arrow opens `/flash-sale`; × never
 * does.
 *
 * Loading, errors, the flag off, `none` and a dismissed campaign all render
 * nothing: this is a non-critical promo and never holds Home up. A live
 * campaign that reaches its end collapses (the hook re-reads once).
 */
export function HomeV2FlashSaleBar({
  bottom = 0,
  hidden = false,
  onVisibilityChange,
  placement = "dock",
}: HomeV2FlashSaleBarProps) {
  const flagOn = isFlashSaleEnabled();
  const sale = useFlashSale({ enabled: flagOn });
  const { view } = sale;
  const shown = view.kind === "live" || view.kind === "upcoming" ? view : null;
  const campaignId = shown?.campaign.id ?? null;
  const dismissal = useFlashSaleDismissal(campaignId);
  const visible = flagOn && !hidden && shown !== null && dismissal.ready && !dismissal.dismissed;

  const { fontScale } = useWindowDimensions();
  const [measuredHeight, setMeasuredHeight] = useState<number | null>(null);
  useEffect(() => {
    // A hidden bar re-measures when it shows again (the text size may differ).
    if (!visible) setMeasuredHeight(null);
  }, [visible]);
  const overlayHeight = visible ? (measuredHeight ?? flashSaleBarOverlayEstimate(fontScale)) : 0;

  const onVisibilityRef = useRef(onVisibilityChange);
  onVisibilityRef.current = onVisibilityChange;
  useEffect(() => {
    onVisibilityRef.current?.(visible, overlayHeight);
  }, [overlayHeight, visible]);
  useEffect(() => () => onVisibilityRef.current?.(false, 0), []);

  const viewKind = shown?.kind ?? null;
  useEffect(() => {
    if (!visible || !campaignId || !viewKind || viewedCampaigns.has(campaignId)) return;
    viewedCampaigns.add(campaignId);
    trackClientEvent("flash_sale_viewed", { campaign_id: campaignId, status: viewKind });
  }, [campaignId, viewKind, visible]);

  if (!visible || !shown) return null;
  return (
    <FlashSaleBarBody
      active={sale.active}
      bottom={bottom}
      offsetMs={sale.offsetMs}
      onDockHeight={setMeasuredHeight}
      placement={placement}
      view={shown}
    />
  );
}

function FlashSaleBarBody({
  view,
  offsetMs,
  active,
  bottom,
  onDockHeight,
  placement,
}: {
  readonly view: Extract<FlashSaleView, { kind: "live" | "upcoming" }>;
  readonly offsetMs: number;
  readonly active: boolean;
  readonly bottom: number;
  readonly onDockHeight: (height: number) => void;
  readonly placement: "dock" | "inline";
}) {
  const tc = useCopy();
  const { locale } = useLocale();
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale > 1.3;
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const reducedMotion = useReducedMotion();
  const openLink = useOpenCustomerV2Link();
  const appearance = resolveFlashSaleAppearance(view.campaign.appearance, colors.isDark);
  const live = view.kind === "live";
  const endsAtMs = view.endsAtMs;
  // Minute-precise for the label: a screen reader never hears a ticking clock.
  const minuteRemainingMs = useFlashSaleRemainingMs(live ? endsAtMs : null, offsetMs, "minute", !active);
  // Upcoming: re-render each minute so "Starts tomorrow at …" becomes "Starts
  // at …" once local midnight passes while Home stays open.
  useFlashSaleRemainingMs(view.kind === "upcoming" ? view.startsAtMs : null, offsetMs, "minute", !active);
  const serverNowMs = Date.now() + offsetMs;
  const startSentence =
    view.kind === "upcoming"
      ? formatFlashSaleStart(view.startsAtMs, serverNowMs, locale, undefined, tc)
      : null;
  const label = live
    ? flashSaleBarAccessibilityLabel(minuteRemainingMs, tc)
    : flashSaleUpcomingAccessibilityLabel(startSentence ?? "", tc);
  const secondLine =
    view.kind === "upcoming"
      ? formatFlashSaleStart(view.startsAtMs, serverNowMs, locale, undefined, tc, "short")
      : flashSalePromise(view.campaign, serverNowMs, undefined, tc);

  const [entering] = useState(() => {
    const play = !entrancePlayed && !reducedMotion;
    entrancePlayed = true;
    return play ? BAR_ENTER : undefined;
  });

  const [plateSize, setPlateSize] = useState<{ width: number; height: number } | null>(null);
  const onDockLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const height = Math.ceil(event.nativeEvent.layout.height);
      if (height > 0) onDockHeight(height);
    },
    [onDockHeight],
  );

  const onPlateLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setPlateSize((current) =>
      current && current.width === width && current.height === height ? current : { width, height },
    );
  }, []);

  const flash = useSharedValue(0);
  useEffect(() => {
    if (!live || !active || reducedMotion) return;
    const timer = setInterval(() => {
      if (shimmersPlayed >= SHIMMER_MAX_PER_SESSION) {
        clearInterval(timer);
        return;
      }
      shimmersPlayed += 1;
      flash.value = withSequence(
        withTiming(1, timingConfig(motion.duration.fast, "out")),
        withTiming(0, timingConfig(motion.duration.emphasis, "standard")),
      );
    }, SHIMMER_EVERY_MS);
    return () => clearInterval(timer);
  }, [active, flash, live, reducedMotion]);
  const glyphStyle = useAnimatedStyle(
    () => ({
      transform: [{ scale: 1 + 0.16 * flash.value }, { rotate: `${-10 * flash.value}deg` }],
    }),
    Platform.OS === "web" ? [] : undefined,
  );

  const stops: ReadonlyArray<GradientFillStop> = [
    ["0", appearance.background],
    ["1", appearance.backgroundEnd],
  ];
  const lifted = colors.isDark ? null : { boxShadow: elevationCss(colors, "raised") };

  const onDismiss = () => {
    // Hidden until the campaign's end, on the device clock.
    void dismissFlashSaleCampaign(view.campaign.id, endsAtMs - offsetMs);
  };

  return (
    <Animated.View
      entering={entering}
      exiting={BAR_EXIT}
      onLayout={onDockLayout}
      style={placement === "inline" ? styles.inline : [styles.dock, { bottom }]}
      testID="home-v2-flash-sale-bar"
    >
      <SpringPressable
        accessibilityLabel={label}
        accessibilityRole="link"
        contentStyle={[
          styles.plate,
          placement === "inline" ? styles.plateInline : null,
          { borderColor: surfaces.borderSubtle, backgroundColor: appearance.background },
          lifted,
        ]}
        onPress={() => openLink(FLASH_SALE_PAGE_HREF)}
        pressScale={motion.scale.subtlePress}
        testID="home-v2-flash-sale-open"
      >
        <View
          accessibilityElementsHidden
          aria-hidden
          importantForAccessibility="no-hide-descendants"
          onLayout={onPlateLayout}
          style={styles.plateArt}
        >
          {plateSize && !appearance.solid ? (
            <>
              <LinearGradientFill direction="diagonal135" size={plateSize} stops={stops} />
              <Svg height={plateSize.height} style={styles.stripe} width={plateSize.width}>
                <Path
                  d={stripePath(plateSize.width, plateSize.height)}
                  fill="#FFFFFF"
                  fillOpacity={colors.isDark ? 0.06 : 0.28}
                />
              </Svg>
            </>
          ) : null}
        </View>
        <Animated.View style={[styles.glyphBox, glyphStyle]}>
          <View
            accessibilityElementsHidden
            aria-hidden
            importantForAccessibility="no-hide-descendants"
          >
            <FlashSaleLightningGlyph color={appearance.accent} size={GLYPH} />
          </View>
        </Animated.View>
        <View style={styles.copy}>
          <View style={[styles.titleRow, largeText && styles.titleStack]}>
            <Text numberOfLines={largeText ? 2 : 1} style={[styles.title, { color: appearance.text }, iosTextWeight("headline")]}>
              {tc(FLASH_SALE_COPY.barTitle)}
            </Text>
            {live ? (
              <FlashSaleCountdown
                appearance={appearance}
                endsAtMs={endsAtMs}
                offsetMs={offsetMs}
                paused={!active}
                testID="home-v2-flash-sale-countdown"
              />
            ) : null}
          </View>
          <Text
            numberOfLines={largeText ? 2 : 1}
            style={[styles.promise, { color: appearance.text }]}
            testID="home-v2-flash-sale-promise"
          >
            {secondLine}
          </Text>
        </View>
        <View
          accessibilityElementsHidden
          aria-hidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.arrow, { backgroundColor: appearance.accent, borderColor: appearance.accent }]}
          testID="home-v2-flash-sale-arrow"
        >
          <ArrowRight color={appearance.onAccent} size={20} weight="bold" />
        </View>
      </SpringPressable>
      <SpringPressable
        accessibilityLabel={tc(FLASH_SALE_COPY.hideBar)}
        accessibilityRole="button"
        contentStyle={styles.closeHit}
        onPress={onDismiss}
        pressScale={motion.scale.tabIconPress}
        style={styles.close}
        testID="home-v2-flash-sale-dismiss"
      >
        <View
          style={[
            styles.closeDisc,
            { backgroundColor: colors.card, borderColor: surfaces.borderSubtle },
          ]}
        >
          <X color={colors.ink} size={14} weight="bold" />
        </View>
      </SpringPressable>
    </Animated.View>
  );
}

/** A diagonal light band across the right of the plate (Gojek's slash). */
function stripePath(width: number, height: number): string {
  const x = width * 0.62;
  const band = Math.max(28, width * 0.1);
  return `M${x} ${height} L${x + band} 0 L${x + band * 2} 0 L${x + band} ${height} Z`;
}

/**
 * Outlined lightning bolt, drawn locally (the icon adapter has none). Callers
 * wrap it in an accessibility-hidden View: react-native-svg would pass a11y
 * props straight to the web DOM.
 */
export function FlashSaleLightningGlyph({ color, size }: { readonly color: string; readonly size: number }) {
  return (
    <Svg height={size} viewBox="0 0 24 24" width={size}>
      <Path
        d="M13.5 2 L4.5 13.5 H11 L10 22 L19.5 10 H13 Z"
        fill="none"
        stroke={color}
        strokeLinejoin="round"
        strokeWidth={1.8}
      />
    </Svg>
  );
}

const styles = StyleSheet.create({
  dock: {
    position: "absolute",
    left: 0,
    right: 0,
    paddingTop: DOCK_TOP_ROOM,
    // The room above the plate (for the × badge) passes touches through.
    pointerEvents: "box-none",
  },
  // In the page flow; the room kept above the plate for the × badge overlaps
  // the gap before it, so the plate sits where the page's own gap ends.
  inline: {
    marginTop: -DOCK_TOP_ROOM,
    paddingTop: DOCK_TOP_ROOM,
    pointerEvents: "box-none",
  },
  plateInline: {
    borderRadius: v2Shape.card,
    borderWidth: StyleSheet.hairlineWidth,
  },
  plate: {
    minHeight: FLASH_BAR_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.sm,
    paddingLeft: v2Space.md,
    paddingRight: v2Space.sm,
    paddingVertical: FLASH_BAR_PLATE.paddingY,
    borderTopLeftRadius: v2Shape.card,
    borderTopRightRadius: v2Shape.card,
    borderTopWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  plateArt: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  stripe: {
    position: "absolute",
    top: 0,
    left: 0,
  },
  glyphBox: {
    width: GLYPH + 4,
    height: GLYPH + 4,
    alignItems: "center",
    justifyContent: "center",
  },
  copy: {
    flex: 1,
    minWidth: 0,
    gap: FLASH_BAR_PLATE.rowGap,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.xs,
  },
  titleStack: {
    flexDirection: "column",
    alignItems: "flex-start",
  },
  title: {
    flexShrink: 1,
    fontSize: 17,
    lineHeight: FLASH_BAR_PLATE.titleLineHeight,
    fontWeight: "800",
  },
  promise: {
    fontSize: 15,
    lineHeight: FLASH_BAR_PLATE.promiseLineHeight,
  },
  arrow: {
    width: ARROW_DISC,
    height: ARROW_DISC,
    borderRadius: ARROW_DISC / 2,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  close: {
    position: "absolute",
    top: 0,
    right: 0,
  },
  closeHit: {
    width: CLOSE_HIT,
    height: CLOSE_HIT,
    alignItems: "center",
    // The disc hugs the hit box's bottom so its centre lands on the plate's
    // top edge (the hit box is taller than the room above the plate).
    justifyContent: "flex-end",
    paddingBottom: Math.max(0, CLOSE_HIT - DOCK_TOP_ROOM - CLOSE_DISC / 2),
  },
  closeDisc: {
    width: CLOSE_DISC,
    height: CLOSE_DISC,
    borderRadius: CLOSE_DISC / 2,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
});
