import { ActivityIndicator, StyleSheet, View, type LayoutChangeEvent } from "react-native";
import Animated from "react-native-reanimated";
import { useIntl } from "react-intl";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { elevationCss } from "@mobile/theme/elevation";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { ArrowRight } from "@mobile/theme/icons";
import { v2Shape, v2Surfaces } from "@mobile/theme/v2Tokens";

import {
  SHOP_V2_ACTIVATION_BAR_RADIUS,
  SHOP_V2_ACTIVATION_BUTTON_HEIGHT,
  SHOP_V2_ACTIVATION_PILL_HEIGHT,
  SHOP_V2_CONTENT_MAX_WIDTH,
  formatShopV2MaxCap,
  resolveShopV2HeadlineRate,
  type ShopDetailV2Shop,
} from "./shopDetailV2Model";

/*
 * Floating Shop Now bar (GoFood cart bar), inset 16 directly ABOVE the dock
 * (#1090 keeps the dock; this bar never covers it). Owner, 2026-09-27: it
 * says plainly what the brand's MAXIMUM cashback is — a card-coloured bar
 * with "Max cashback" over the real rate in strong ink (plus the Max cap when
 * the offer sets one) on the left, and one solid deep-green button on the
 * right. The button is the page's ONE "Shop now at {brand}" control.
 *
 * Truth rules: the left block shows only a real catalog rate (never "—" or
 * "0%"); with no real rate it is not drawn and the button fills the bar. The
 * cap line appears only when the offer sets a cap. Colour never sits on a
 * figure — money is strong ink; green is the button alone.
 *
 * It only presents controller state:
 * - press → the controller's `onShopNow` (handleShopNow), the same function
 *   and analytics the legacy card button calls. Single-flight stays the
 *   controller's clickoutInFlightRef — this bar adds no guard, debounce or
 *   timer that could drift from it, so a tap while `redirecting` still reaches
 *   (and is refused by) that ref.
 * - `redirecting` → busy look (the arrow becomes a spinner, aria-busy); the
 *   redirect overlay covers the page meanwhile.
 * - `!authReady` → disabled look; handleShopNow's `wait` path is a no-op then.
 *
 * Button colour: light theme is deep green (accentSoft) under a white label,
 * 5.1:1 — the brand #00CC99 under white is 2.08:1. Dark theme's accentSoft is
 * a light mint (white would fail), so dark uses the app's dark primary pair
 * (primaryDark under onPrimaryDark, 9.25:1).
 */
export function ShopV2ActivationBar({
  authReady,
  bottomOffset,
  bottomPadding,
  onLayout,
  onShopNow,
  redirecting,
  shop,
}: {
  readonly authReady: boolean;
  /** Distance from the frame bottom: the dock's height, so the bar floats above it. */
  readonly bottomOffset: number;
  /** Gap between the bar and the dock (or the safe area when there is no dock). */
  readonly bottomPadding: number;
  readonly onLayout?: (event: LayoutChangeEvent) => void;
  readonly onShopNow: () => void;
  readonly redirecting: boolean;
  readonly shop: ShopDetailV2Shop;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const { locale } = useIntl();
  const { style: entrance } = useSessionEntrance("shop-detail-v2:bar", 2, "rise");
  const rate = resolveShopV2HeadlineRate(shop.cashback);
  const maxCap = rate ? formatShopV2MaxCap(shop.maxCap, shop.maxCapCurrency, locale) : null;
  const disabled = !authReady;
  const buttonFill = colors.isDark ? colors.primaryDark : colors.accentSoft;
  const buttonInk = colors.isDark ? colors.onPrimaryDark : colors.onPrimary;
  const caption = tc("Max cashback");
  const capLine = maxCap ? `${tc("Max cap")} ${maxCap}` : null;

  return (
    <Animated.View
      onLayout={onLayout}
      style={[styles.bar, { bottom: bottomOffset, paddingBottom: bottomPadding }, entrance]}
      testID="shop-detail-v2-activation-bar"
    >
      <View
        style={[
          styles.surface,
          {
            backgroundColor: colors.card,
            // Light: a soft lift off the page. Dark: no shadow, a hairline edge.
            borderColor: colors.isDark ? surfaces.borderSubtle : colors.card,
            boxShadow: colors.isDark ? "none" : elevationCss(colors, "raised"),
          },
        ]}
      >
        {rate ? (
          <View
            accessible
            accessibilityLabel={capLine ? `${caption}, ${rate}, ${capLine}` : `${caption}, ${rate}`}
            accessibilityRole="text"
            style={styles.recap}
            testID="shop-detail-v2-bar-recap"
          >
            <Text numberOfLines={1} style={[styles.recapCaption, { color: colors.muted }]}>
              {caption}
            </Text>
            <Text
              numberOfLines={1}
              style={[styles.recapFigure, { color: surfaces.inkStrong }]}
              testID="shop-detail-v2-bar-rate"
            >
              {rate}
            </Text>
            {capLine ? (
              <Text
                numberOfLines={2}
                style={[styles.recapCap, { color: colors.muted }]}
                testID="shop-detail-v2-bar-max-cap"
              >
                {capLine}
              </Text>
            ) : null}
          </View>
        ) : null}
        <SpringPressable
          accessibilityLabel={tc("Shop now at {brand}", { brand: shop.brand })}
          accessibilityRole="button"
          accessibilityState={{ disabled }}
          // aria-busy, not accessibilityState.busy: react-native-web drops the latter.
          aria-busy={redirecting}
          contentStyle={[
            styles.button,
            {
              backgroundColor: buttonFill,
              opacity: disabled || redirecting ? 0.5 : 1,
            },
          ]}
          disabled={disabled}
          haptic="primaryPress"
          onPress={onShopNow}
          style={rate ? styles.buttonBox : styles.buttonBoxFull}
          testID="shop-detail-v2-shop-now"
        >
          <Text numberOfLines={1} style={[styles.buttonText, { color: buttonInk }]}>
            {tc(shop.shopNowLabel)}
          </Text>
          <View
            accessibilityElementsHidden
            aria-hidden
            importantForAccessibility="no-hide-descendants"
            style={styles.glyph}
          >
            {redirecting ? (
              <ActivityIndicator color={buttonInk} size="small" />
            ) : (
              <ArrowRight color={buttonInk} size={18} weight="bold" />
            )}
          </View>
        </SpringPressable>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  bar: {
    position: "absolute",
    left: 0,
    right: 0,
    paddingHorizontal: 16,
    pointerEvents: "box-none",
  },
  surface: {
    width: "100%",
    maxWidth: SHOP_V2_CONTENT_MAX_WIDTH,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: SHOP_V2_ACTIVATION_PILL_HEIGHT,
    padding: 8,
    borderRadius: SHOP_V2_ACTIVATION_BAR_RADIUS,
    borderWidth: 1,
  },
  recap: {
    flex: 1,
    minWidth: 0,
    paddingLeft: 12,
  },
  recapCaption: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  recapFigure: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  recapCap: {
    fontSize: 13,
    lineHeight: 18,
    fontVariant: ["tabular-nums"],
  },
  buttonBox: {
    flexShrink: 0,
  },
  buttonBoxFull: {
    flex: 1,
  },
  button: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    minHeight: SHOP_V2_ACTIVATION_BUTTON_HEIGHT,
    paddingHorizontal: 20,
    borderRadius: v2Shape.pill,
  },
  buttonText: {
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "700",
  },
  glyph: {
    width: 20,
    height: 20,
    alignItems: "center",
    justifyContent: "center",
  },
});
