import type { ReactNode } from "react";
import {
  Animated,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { GradientFillStop } from "@mobile/components/GradientFill";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { buttonHaptic, type ButtonHapticProps } from "@mobile/lib/buttonHaptic";
import { Text } from "@mobile/theme/AppText";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { elevationCss } from "@mobile/theme/elevation";
import { X, type IconComponent } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import {
  getServiceTone,
  SERVICE_ART_ACCENTS,
  type ServiceTone,
} from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import {
  v2Shape,
  v2Space,
  v2StatusTone,
  v2Surfaces,
  type StatusTone,
} from "@mobile/theme/v2Tokens";

/*
 * Shared pieces for the v2 (Gojek-pattern) GoGoLink sheets: the entry sheet
 * and the link-preview result sheet.
 *
 * Presentation only. Nothing here reads the clipboard, resolves or mints a
 * link, navigates, logs or tracks. Every press reports back through the
 * handler it was given, and every string arrives already translated.
 */

/** Sheet geometry (dp). Local to GoGoLink on purpose; v2Tokens stays shared. */
export const GOLINK_V2 = {
  /** Centred column on tablets. */
  sheetMaxWidth: 560,
  sheetRadius: v2Shape.sheet,
  gutter: v2Space.gutter,
  /** Room above the hero plate; the art rises into it. */
  sheetTopPadding: 32,
  /** The sheet never grows closer than this to the status bar. */
  sheetTopClearance: 64,
  /** Added to the bottom safe-area inset. */
  bottomPadding: 16,
  /** Floating close: a white circle above the sheet's top-right corner. */
  closeSize: 40,
  /** Gap between the close button's bottom edge and the sheet top. */
  closeGap: 12,
  closeInset: 16,
  /** 40 + 2 + 2 = the 44dp target floor. */
  closeHitSlop: 2,
  plateMinHeight: 148,
  plateMinHeightShort: 132,
  plateRadius: 24,
  /** Left zone of the plate that holds the art; the step chips start here. */
  plateArtZone: 128,
  artSize: 104,
  artSizeShort: 88,
  /** How far the art breaks the plate's top edge. */
  artRise: 20,
  /** Below this window height the plate and art shrink. */
  shortScreenHeight: 700,
  fieldHeight: 56,
  fieldRadius: v2Shape.card,
  ctaHeight: 52,
  pillRadius: v2Shape.pill,
  chipMinHeight: 36,
  numeralSize: 24,
  /** Tap-target floor. */
  target: 44,
} as const;

export type GoLinkV2Palette = {
  readonly sheet: string;
  readonly scrim: string;
  /** Headlines and money figures only. */
  readonly inkStrong: string;
  readonly ink: string;
  /** Secondary text: host, disclaimer, visit note, placeholder (>= 4.5:1). */
  readonly meta: string;
  readonly borderSubtle: string;
  /** The GoGoLink service hue. `fg` for glyphs/borders, `tint` for fills. */
  readonly tone: ServiceTone;
  /** Hero plate gradient. Theme-invariant, like Gojek art. */
  readonly plateStops: ReadonlyArray<GradientFillStop>;
  /** Step chips stay white on the plate in both themes. */
  readonly chipFill: string;
  readonly chipInk: string;
  readonly connector: string;
  readonly ctaFill: string;
  readonly ctaInk: string;
  readonly secondaryFill: string;
  readonly secondaryBorder: string;
  readonly secondaryInk: string;
  readonly danger: StatusTone;
  readonly success: StatusTone;
  readonly closeFill: string;
  readonly closeInk: string;
  readonly closeBorder: string;
  readonly closeShadow: string;
};

/*
 * Every colour role the GoGoLink sheets paint, from tokens only.
 *
 * - Primary CTA: deep green under white in light (accentSoft, 5.1:1). The
 *   brand mint under white is 2.08:1, which is the defect this replaces. Dark
 *   uses the app's dark primary pair (primaryDark under onPrimaryDark, 9.25:1),
 *   the same pairing as the v2 Shop Now button.
 * - Meta text uses the neutral status tone, not `colors.muted`: muted grey on
 *   white is 4.0:1, below AA for body-size text.
 * - The plate gradient and its white chips come from the light tone, so the
 *   illustration looks the same in dark mode; white text never sits on the
 *   gradient itself (its bright stop is 3.46:1).
 */
export function goLinkV2Palette(colors: ThemeColors): GoLinkV2Palette {
  const surfaces = v2Surfaces(colors);
  const tone = getServiceTone(colors, "golink");
  return {
    sheet: colors.card,
    scrim: surfaces.scrim,
    inkStrong: surfaces.inkStrong,
    ink: colors.ink,
    meta: v2StatusTone(colors, "neutral").fg,
    borderSubtle: surfaces.borderSubtle,
    tone,
    plateStops: [
      ["0", tone.gradient[0]],
      ["1", tone.gradient[1]],
    ],
    chipFill: SERVICE_ART_ACCENTS.shine,
    chipInk: v2Surfaces({ isDark: false }).inkStrong,
    connector: SERVICE_ART_ACCENTS.shine,
    ctaFill: colors.isDark ? colors.primaryDark : colors.accentSoft,
    ctaInk: colors.isDark ? colors.onPrimaryDark : colors.onPrimary,
    secondaryFill: colors.card,
    secondaryBorder: colors.controlLine,
    secondaryInk: colors.ink,
    danger: v2StatusTone(colors, "danger"),
    success: v2StatusTone(colors, "success"),
    closeFill: colors.card,
    closeInk: colors.ink,
    // Light: a soft lift off the scrim. Dark: no shadow, a hairline edge.
    closeBorder: colors.isDark ? surfaces.borderSubtle : colors.card,
    closeShadow: colors.isDark ? "none" : elevationCss(colors, "raised"),
  };
}

/** Hides a decorative glyph or shape from assistive tech on every platform. */
export function GoLinkDecorative({ children }: { readonly children: ReactNode }) {
  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={styles.decorative}
    >
      {children}
    </View>
  );
}

export type GoLinkFloatingCloseV2Props = {
  readonly label: string;
  readonly onPress: () => void;
  readonly testID: string;
};

/** Gojek's floating white close circle, 40dp plus a 2dp hit slop (44dp). */
export function GoLinkFloatingCloseV2({ label, onPress, testID }: GoLinkFloatingCloseV2Props) {
  const { colors } = useTheme();
  const palette = goLinkV2Palette(colors);
  return (
    <SpringPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      contentStyle={[
        styles.closeSurface,
        {
          backgroundColor: palette.closeFill,
          borderColor: palette.closeBorder,
          boxShadow: palette.closeShadow,
        },
      ]}
      hitSlop={GOLINK_V2.closeHitSlop}
      onPress={() => onPress()}
      pressScale={motion.scale.subtlePress}
      testID={testID}
    >
      <GoLinkDecorative>
        <X color={palette.closeInk} size={20} weight="bold" />
      </GoLinkDecorative>
    </SpringPressable>
  );
}

export type GoLinkSheetScaffoldV2Props = {
  /** Scrim opacity, owned and animated by the caller (RN Animated). */
  readonly backdropOpacity: Animated.Value;
  /** Sheet rise, owned and animated by the caller (RN Animated). */
  readonly sheetTranslateY: Animated.Value;
  /** While true the whole layer ignores touches (exit animation running). */
  readonly isClosing: boolean;
  /** Close button and backdrop both call this. */
  readonly onClose: () => void;
  readonly closeLabel: string;
  readonly backdropLabel: string;
  readonly closeTestID: string;
  readonly backdropTestID: string;
  readonly testID: string;
  /**
   * Omitted: a full-screen `flex: 1` layer (the route's own sheet). Set: an
   * absolute layer at this z-index over its parent (a sheet over a sheet).
   */
  readonly zIndex?: number;
  readonly accessibilityLabel?: string;
  readonly children: ReactNode;
  /** Rendered last inside the layer, outside the sheet (overlays). */
  readonly after?: ReactNode;
};

/*
 * A bottom sheet in Gojek's floating-close pattern: a scrim, a full-screen
 * backdrop button, and a sheet anchored to the bottom (max 560 wide, 24dp top
 * corners) with a white close circle floating 12dp above its top-right corner.
 * There is no grabber: nothing here drags, so one would be a false affordance.
 *
 * The close circle lives in the same translating column as the sheet, above
 * it, rather than being offset outside the sheet's box. Android only delivers
 * touches inside a parent's bounds, so a button drawn outside the sheet would
 * look tappable and not be. The column and the close row are `box-none`, so a
 * tap beside the close circle still reaches the backdrop. The close circle is
 * the first element, so it comes first in reading order.
 *
 * The caller owns the RN Animated values; they are bound only on RN
 * Animated.View. `accessibilityViewIsModal` sits on the layer root (not the
 * sheet) so an overlay rendered in `after`, which carries its own modal root,
 * is a sibling of the sheet and can take VoiceOver focus from it, the same
 * structure as the legacy sheet and its dialogs.
 *
 * The body scrolls inside the sheet once it is taller than the window allows,
 * and clears the bottom safe area.
 */
export function GoLinkSheetScaffoldV2({
  accessibilityLabel,
  after,
  backdropLabel,
  backdropOpacity,
  backdropTestID,
  children,
  closeLabel,
  closeTestID,
  isClosing,
  onClose,
  sheetTranslateY,
  testID,
  zIndex,
}: GoLinkSheetScaffoldV2Props) {
  const { colors } = useTheme();
  const palette = goLinkV2Palette(colors);
  const insets = useSafeAreaInsets();
  const { height, width } = useWindowDimensions();
  const sheetWidth = Math.min(width, GOLINK_V2.sheetMaxWidth);
  const sheetMaxHeight = Math.max(0, height - insets.top - GOLINK_V2.sheetTopClearance);

  return (
    <View
      accessibilityLabel={accessibilityLabel}
      accessibilityViewIsModal
      style={[
        zIndex === undefined ? styles.screenLayer : [StyleSheet.absoluteFill, { zIndex }],
        styles.layer,
        { pointerEvents: isClosing ? "none" : "auto" },
      ]}
      testID={testID}
    >
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: palette.scrim, opacity: backdropOpacity, pointerEvents: "none" },
        ]}
      />
      <Pressable
        accessibilityLabel={backdropLabel}
        accessibilityRole="button"
        onPress={() => onClose()}
        style={StyleSheet.absoluteFill}
        testID={backdropTestID}
      />
      <Animated.View
        style={[
          styles.column,
          { transform: [{ translateY: sheetTranslateY }], width: sheetWidth },
        ]}
      >
        <View style={styles.closeRow}>
          <GoLinkFloatingCloseV2 label={closeLabel} onPress={onClose} testID={closeTestID} />
        </View>
        <View
          style={[styles.sheet, { backgroundColor: palette.sheet, maxHeight: sheetMaxHeight }]}
        >
          <ScrollView
            bounces={false}
            contentContainerStyle={[
              styles.body,
              { paddingBottom: insets.bottom + GOLINK_V2.bottomPadding },
            ]}
            showsVerticalScrollIndicator={false}
            style={styles.scroller}
          >
            {children}
          </ScrollView>
        </View>
      </Animated.View>
      {after}
    </View>
  );
}

export type GoLinkPillV2Props = ButtonHapticProps & {
  readonly label: string;
  readonly onPress: () => void;
  readonly testID: string;
  /** Defaults to `label`. */
  readonly accessibilityLabel?: string;
  readonly accessibilityHint?: string;
  /** Drawn at 20dp before the label, in the label colour, hidden from assistive tech. */
  readonly leadingIcon?: IconComponent;
  /** Drawn at 18dp after the label, in the label colour, hidden from assistive tech. */
  readonly trailingIcon?: IconComponent;
};

/**
 * Full-width 52dp primary pill: deep green with a light label (see palette).
 * A tap plays `primaryPress` unless the caller says otherwise (`lib/buttonHaptic`).
 */
export function GoLinkPrimaryPillV2(props: GoLinkPillV2Props) {
  const { colors } = useTheme();
  const palette = goLinkV2Palette(colors);
  return (
    <GoLinkPill
      {...props}
      fill={palette.ctaFill}
      haptic={buttonHaptic(props, "primary")}
      ink={palette.ctaInk}
      pressScale={motion.scale.press}
    />
  );
}

/** Full-width 52dp secondary pill: card fill, control-line border, ink label. Silent unless the caller names a moment. */
export function GoLinkSecondaryPillV2(props: GoLinkPillV2Props) {
  const { colors } = useTheme();
  const palette = goLinkV2Palette(colors);
  return (
    <GoLinkPill
      {...props}
      border={palette.secondaryBorder}
      fill={palette.secondaryFill}
      haptic={buttonHaptic(props, "secondary")}
      ink={palette.secondaryInk}
      pressScale={motion.scale.press}
    />
  );
}

function GoLinkPill({
  accessibilityHint,
  accessibilityLabel,
  border,
  fill,
  haptic,
  ink,
  label,
  leadingIcon: LeadingIcon,
  onPress,
  pressScale,
  testID,
  trailingIcon: TrailingIcon,
}: GoLinkPillV2Props & {
  readonly border?: string;
  readonly fill: string;
  readonly ink: string;
  readonly pressScale: number;
}) {
  return (
    <SpringPressable
      accessibilityHint={accessibilityHint}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityRole="button"
      contentStyle={[
        styles.pill,
        { backgroundColor: fill },
        border ? [styles.pillBordered, { borderColor: border }] : null,
      ]}
      haptic={haptic}
      onPress={() => onPress()}
      pressScale={pressScale}
      style={styles.pillBox}
      testID={testID}
    >
      {LeadingIcon ? (
        <GoLinkDecorative>
          <LeadingIcon color={ink} size={20} weight="bold" />
        </GoLinkDecorative>
      ) : null}
      <Text numberOfLines={1} style={[styles.pillLabel, { color: ink }]}>
        {label}
      </Text>
      {TrailingIcon ? (
        <GoLinkDecorative>
          <TrailingIcon color={ink} size={18} weight="bold" />
        </GoLinkDecorative>
      ) : null}
    </SpringPressable>
  );
}

const styles = StyleSheet.create({
  decorative: {
    alignItems: "center",
    justifyContent: "center",
    pointerEvents: "none",
  },
  screenLayer: {
    flex: 1,
  },
  layer: {
    alignItems: "center",
    backgroundColor: "transparent",
    justifyContent: "flex-end",
  },
  column: {
    pointerEvents: "box-none",
  },
  closeRow: {
    alignItems: "flex-end",
    paddingBottom: GOLINK_V2.closeGap,
    paddingRight: GOLINK_V2.closeInset,
    pointerEvents: "box-none",
  },
  closeSurface: {
    alignItems: "center",
    borderRadius: GOLINK_V2.closeSize / 2,
    borderWidth: 1,
    height: GOLINK_V2.closeSize,
    justifyContent: "center",
    width: GOLINK_V2.closeSize,
  },
  sheet: {
    borderTopLeftRadius: GOLINK_V2.sheetRadius,
    borderTopRightRadius: GOLINK_V2.sheetRadius,
    overflow: "hidden",
    width: "100%",
  },
  scroller: {
    flexGrow: 0,
    flexShrink: 1,
  },
  body: {
    paddingHorizontal: GOLINK_V2.gutter,
    paddingTop: GOLINK_V2.sheetTopPadding,
  },
  pillBox: {
    alignSelf: "stretch",
  },
  pill: {
    alignItems: "center",
    borderRadius: GOLINK_V2.pillRadius,
    flexDirection: "row",
    gap: 8,
    justifyContent: "center",
    minHeight: GOLINK_V2.ctaHeight,
    paddingHorizontal: 20,
    paddingVertical: 12,
  },
  pillBordered: {
    borderWidth: 1.5,
  },
  pillLabel: {
    flexShrink: 1,
    fontSize: 17,
    fontWeight: "700",
    lineHeight: 24,
  },
});
