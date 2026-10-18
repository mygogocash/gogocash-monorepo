import type { ComponentProps, ComponentRef, ReactNode, Ref } from "react";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { webSearchInputFocusReset } from "@mobile/screens/home/homeAssets";
import { TextInput } from "@mobile/theme/AppText";
import { pickThemed } from "@mobile/theme/colorPalettes";
import { elevationCss } from "@mobile/theme/elevation";
import type { IconComponent } from "@mobile/theme/icons";
import { Search, X } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

/*
 * v2 shop-page search chrome (GoFood Explore / Search, SEEN dd634686 and
 * 51e4b1e3): a 44dp pill with a live text field, 40dp header circles and the
 * pinned header shell built like HomeV2Header. This is the kit's only file
 * that mounts a text box; it is listed in mobile-input-box-parity
 * SEARCH_CONTROLS (a search pill, not a form box).
 */

/** Search pill and header circles share one 44pt row (tap-target floor). */
export const SHOPS_V2_HEADER_ROW = 44;
const HEADER_BOTTOM = 12;
const CIRCLE = 40;
/** 40 + 4 either side = 48dp touch target. */
const CIRCLE_HIT_SLOP = 4;
const CIRCLE_GLYPH = 22;

/** Top padding: clear the status bar, or keep a little air when there is none. */
export function shopsV2HeaderPaddingTop(insetTop: number): number {
  const safeTop = Number.isFinite(insetTop) && insetTop > 0 ? insetTop : 0;
  return safeTop > 0 ? safeTop + 4 : v2Space.sm;
}

/** Full pinned-header height (119 on the 393×852 reference with safeTop 59). */
export function shopsV2HeaderHeight(insetTop: number): number {
  return shopsV2HeaderPaddingTop(insetTop) + SHOPS_V2_HEADER_ROW + HEADER_BOTTOM;
}

export type SearchPillV2Props = {
  readonly value: string;
  readonly onChangeText: (value: string) => void;
  readonly placeholder: string;
  /** Screen-reader name of the field (already translated). */
  readonly accessibilityLabel: string;
  /** Called by the ✕ button; the screen clears its query (and may refocus). */
  readonly onClear: () => void;
  readonly onSubmitEditing?: () => void;
  readonly autoFocus?: boolean;
  readonly onFocus?: () => void;
  readonly onBlur?: () => void;
  readonly inputRef?: Ref<ComponentRef<typeof TextInput>>;
  /** Clear button test id is `${testID}-clear`. */
  readonly testID?: string;
};

/*
 * Height 44, radius 999, 1dp borderSubtle, card fill (fieldMuted in dark).
 * MagnifyingGlass 20 muted, field 15/20 ink, and a ✕ (18) with its own 44dp
 * target whenever there is a value.
 */
export function SearchPillV2({
  value,
  onChangeText,
  placeholder,
  accessibilityLabel,
  onClear,
  onSubmitEditing,
  autoFocus,
  onFocus,
  onBlur,
  inputRef,
  testID,
}: SearchPillV2Props) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const hasValue = value.length > 0;

  return (
    <View
      style={[
        styles.pill,
        {
          backgroundColor: colors.isDark ? colors.fieldMuted : colors.card,
          borderColor: surfaces.borderSubtle,
          paddingRight: hasValue ? 0 : v2Space.md,
        },
      ]}
    >
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
      >
        <Search color={colors.muted} size={20} weight="bold" />
      </View>
      <TextInput
        accessibilityLabel={accessibilityLabel}
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus={autoFocus}
        onBlur={onBlur}
        onChangeText={onChangeText}
        onFocus={onFocus}
        onSubmitEditing={onSubmitEditing}
        placeholder={placeholder}
        // Muted grey clears 4.5:1 on the light field only a shade darker (HomeV2Header).
        placeholderTextColor={pickThemed(colors, "#6B6B6B", colors.muted)}
        ref={inputRef}
        returnKeyType="search"
        style={[styles.input, { color: colors.ink }, webSearchInputFocusReset]}
        testID={testID}
        value={value}
      />
      {hasValue ? (
        <Pressable
          accessibilityLabel={tc("Clear search")}
          accessibilityRole="button"
          onPress={onClear}
          style={styles.clear}
          testID={testID ? `${testID}-clear` : undefined}
        >
          <X color={colors.muted} size={18} weight="bold" />
        </Pressable>
      ) : null}
    </View>
  );
}

export type V2HeaderCircleButtonProps = {
  readonly icon: IconComponent;
  /** Required: the circle has no visible text. */
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
  /** Glyph colour; strong ink by default. */
  readonly iconColor?: string;
  /** Fill the glyph (e.g. a saved heart). */
  readonly filled?: boolean;
  readonly selected?: boolean;
  /** "link" when the circle navigates to a page (e.g. saved brands); "button" by default. */
  readonly accessibilityRole?: "button" | "link";
  /**
   * Style for the circle's fill (e.g. a scroll-linked animated opacity). When
   * set, the fill and its hairline become their own layer under the glyph, so
   * they can fade out while the glyph stays.
   */
  readonly fillStyle?: ComponentProps<typeof Animated.View>["style"];
  /** The fill layer's test id is `${testID}-fill`, the glyph's `${testID}-glyph`. */
  readonly testID?: string;
};

/*
 * 40dp header circle (hitSlop to 48): rgba(255,255,255,0.92) in light,
 * fieldMuted in dark, a borderSubtle hairline so it reads on the white header
 * and on a tinted band alike, and a 22dp glyph. The glyph sits in its own
 * zIndex 1 box: on react-native-web an absolutely positioned fill paints over
 * in-flow siblings, which hid the glyph of a fading circle.
 */
export function V2HeaderCircleButton({
  icon: Icon,
  accessibilityLabel,
  onPress,
  iconColor,
  filled = false,
  selected,
  accessibilityRole = "button",
  fillStyle,
  testID,
}: V2HeaderCircleButtonProps) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const color = iconColor ?? surfaces.inkStrong;
  const surface = {
    backgroundColor: pickThemed(colors, "rgba(255, 255, 255, 0.92)", colors.fieldMuted),
    borderColor: surfaces.borderSubtle,
  };
  const layered = fillStyle !== undefined;
  return (
    <SpringPressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole={accessibilityRole}
      accessibilityState={selected === undefined ? undefined : { selected }}
      {...(Platform.OS === "web" && selected !== undefined
        ? ({ "aria-pressed": selected } as const)
        : null)}
      contentStyle={[styles.circle, layered ? null : [styles.circleSurface, surface]]}
      hitSlop={CIRCLE_HIT_SLOP}
      onPress={onPress}
      pressScale={motion.scale.tabIconPress}
      testID={testID}
    >
      {layered ? (
        <Animated.View
          style={[styles.circleFill, styles.circleSurface, surface, fillStyle]}
          testID={testID ? `${testID}-fill` : undefined}
        />
      ) : null}
      <View style={styles.glyph} testID={testID ? `${testID}-glyph` : undefined}>
        <Icon
          color={color}
          fill={filled ? color : undefined}
          size={CIRCLE_GLYPH}
          weight={filled ? "fill" : "bold"}
        />
      </View>
    </SpringPressable>
  );
}

export type ShopsV2PinnedHeaderProps = {
  /** Usually a V2HeaderCircleButton (back). */
  readonly leading?: ReactNode;
  /** Usually a SearchPillV2; takes the remaining width. */
  readonly children: ReactNode;
  /** Usually a V2HeaderCircleButton (saved brands). */
  readonly trailing?: ReactNode;
  /**
   * Absolutely positioned over the scroll content (HomeV2Header style); the
   * screen then offsets its content by shopsV2HeaderHeight(insets.top).
   * Default: in normal flow above the list.
   */
  readonly floating?: boolean;
  readonly testID?: string;
};

/*
 * Pinned header shell, same geometry as HomeV2Header: paddingTop safeTop+4,
 * bottom 12, bottom radius 16, a soft shadow in light and a hairline in dark
 * (depth comes from the surface step there). Slots: leading circle, flex
 * search, trailing circle, on one 44dp row with 12dp gaps.
 */
export function ShopsV2PinnedHeader({
  leading,
  children,
  trailing,
  floating = false,
  testID = "shops-v2-header",
}: ShopsV2PinnedHeaderProps) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.header,
        floating ? styles.floating : null,
        {
          paddingTop: shopsV2HeaderPaddingTop(insets.top),
          backgroundColor: colors.card,
          borderColor: surfaces.borderSubtle,
          borderBottomWidth: colors.isDark ? 1 : 0,
          boxShadow: colors.isDark ? "none" : elevationCss(colors, "card"),
        },
      ]}
      testID={testID}
    >
      <View style={styles.row}>
        {leading}
        <View style={styles.search}>{children}</View>
        {trailing}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    height: SHOPS_V2_HEADER_ROW,
    paddingLeft: 14,
    borderWidth: 1,
    borderRadius: v2Shape.pill,
  },
  input: {
    flex: 1,
    minWidth: 0,
    height: SHOPS_V2_HEADER_ROW - 2,
    paddingVertical: 0,
    paddingHorizontal: 0,
    fontSize: 15,
    lineHeight: 20,
  },
  clear: {
    width: SHOPS_V2_HEADER_ROW,
    height: SHOPS_V2_HEADER_ROW - 2,
    alignItems: "center",
    justifyContent: "center",
  },
  circle: {
    width: CIRCLE,
    height: CIRCLE,
    borderRadius: v2Shape.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  circleSurface: {
    borderWidth: 1,
  },
  circleFill: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: v2Shape.pill,
  },
  glyph: {
    zIndex: 1,
  },
  header: {
    zIndex: 10,
    paddingHorizontal: v2Space.gutter,
    paddingBottom: HEADER_BOTTOM,
    borderBottomLeftRadius: v2Shape.card,
    borderBottomRightRadius: v2Shape.card,
  },
  floating: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.sm,
    minHeight: SHOPS_V2_HEADER_ROW,
  },
  search: {
    flex: 1,
    minWidth: 0,
  },
});
