import { useRouter } from "expo-router";
import { Platform, ScrollView, StyleSheet, useColorScheme, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { GuideSelectedFill } from "@mobile/design/guide/GuideMotion";
import { GuideSection } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import type { GuidePalette } from "@mobile/design/guide/guideTokens";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { goBackOr } from "@mobile/navigation/goBackOr";
import { Text } from "@mobile/theme/AppText";
import { darkColors } from "@mobile/theme/colorPalettes";
import { EyeSlash } from "@mobile/theme/icons";
import { resolveWalletWidgetPalettes } from "@mobile/widgets/walletWidgetPalette";
import { WALLET_WIDGET_PENDING_AMOUNT, WALLET_WIDGET_READY } from "@mobile/widgets/walletWidgetCopy";
import type { WalletWidgetPalette, WidgetStyle } from "@mobile/widgets/walletWidgetTypes";
import { WIDGET_CUSTOMIZE_COPY as COPY } from "@mobile/widgets/widgetCustomizeCopy";
import { saveWidgetSettings, useWidgetSettings } from "@mobile/widgets/widgetSettings";
import {
  WALLET_WIDGET_BRAND_MARK,
  WALLET_WIDGET_BRAND_NAME,
  WALLET_WIDGET_MASKED_DIGITS,
} from "@mobile/widgets/widgetSnapshot";

import { SettingsHeader, SettingsList, SettingsRow, SettingsSwitch } from "../settings/SettingsGuideParts";
import { GUIDE_NAV_CLEARANCE } from "../wallet/WalletGuide";

/** The four styles, in the drawn order. Light and Dark reuse the app's reviewed Appearance words. */
const STYLE_OPTIONS: ReadonlyArray<{ label: string; value: WidgetStyle }> = [
  { label: COPY.green, value: "green" },
  { label: "Light", value: "light" },
  { label: "Dark", value: "dark" },
  { label: COPY.auto, value: "auto" },
];

/**
 * The design's sample figures. The preview shows how the widget LOOKS; the
 * widget itself shows the member's own wallet once it is on the home screen.
 */
const SAMPLE_READY = "฿1,240.50";
const SAMPLE_PENDING = "฿312.00";
const MASKED = `฿${WALLET_WIDGET_MASKED_DIGITS}`;

/** The colours the widget would draw now: Match phone follows the phone's current light or dark setting. */
function usePreviewPalette(style: WidgetStyle): WalletWidgetPalette {
  const scheme = useColorScheme();
  const { colors, colorsDark } = resolveWalletWidgetPalettes(style);
  return scheme === "dark" && colorsDark ? colorsDark : colors;
}

/**
 * The 2×2 Wallet card (Android N1; iOS draws the same small card) as the
 * member's settings would draw it, at the widget's own sizes. The real widget
 * uses the system font (its process has no app fonts), so letterforms differ
 * slightly here; colours, sizes and masking are exact.
 */
function WidgetPreview({ hideAmounts, style }: { hideAmounts: boolean; style: WidgetStyle }) {
  const styles = useGuideStyles(createStyles);
  const tc = useCopy();
  const palette = usePreviewPalette(style);
  const ready = hideAmounts ? MASKED : SAMPLE_READY;
  const pending = hideAmounts ? MASKED : SAMPLE_PENDING;
  return (
    <View accessibilityLabel={tc(COPY.preview)} style={styles.previewFrame}>
      <View style={[styles.card, { backgroundColor: palette.background }]} testID={`widget-customize-card-${style}`}>
        <View style={styles.brand}>
          <View style={[styles.mark, { backgroundColor: palette.mark }]}>
            <Text style={[styles.markWord, { color: palette.markInk }]}>{WALLET_WIDGET_BRAND_MARK}</Text>
          </View>
          <Text numberOfLines={1} style={[styles.small, { color: palette.brandLabel }]}>
            {WALLET_WIDGET_BRAND_NAME}
          </Text>
        </View>
        <View>
          <Text numberOfLines={1} style={[styles.small, { color: palette.soft }]}>
            {tc(WALLET_WIDGET_READY)}
          </Text>
          <Text numberOfLines={2} style={[styles.amount, { color: palette.ink }]}>
            {ready}
          </Text>
          <Text numberOfLines={2} style={[styles.small, { color: palette.soft }]}>
            {tc(WALLET_WIDGET_PENDING_AMOUNT, { amount: pending })}
          </Text>
        </View>
      </View>
    </View>
  );
}

/**
 * Match phone has no single card colour (it is Light or Dark by the phone), so
 * its swatch is the design's neutral grey (#9AA3A0, the dark palette's muted
 * token) rather than the Light card's white, which read as a second Light.
 */
const MATCH_PHONE_SWATCH = darkColors.muted;

/** Four tiles, each with the style's own card colour as its swatch (Match phone: grey); the picked one has the Green edge. */
function StyleTiles({ onPick, value }: { onPick: (next: WidgetStyle) => void; value: WidgetStyle }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <View accessibilityRole="radiogroup" style={styles.tiles}>
      {STYLE_OPTIONS.map((option) => {
        const on = option.value === value;
        const swatch = option.value === "auto" ? MATCH_PHONE_SWATCH : resolveWalletWidgetPalettes(option.value).colors.background;
        return (
          <MotionPressable
            hoverLift={false}
            pressScale={motion.scale.tilePress}
            accessibilityLabel={tc(option.label)}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            aria-checked={on}
            key={option.value}
            onPress={() => onPick(option.value)}
            style={[styles.tile, { borderColor: g.line }]}
          >
            {/* The chosen style's green edge fades in over its line edge (founder option B, 2026-10-23). */}
            <GuideSelectedFill borderColor={g.green} color={g.card} edgeWidth={1.5} outset={1.5} radius={12} selected={on} />
            <View style={[styles.swatch, { backgroundColor: swatch }]} testID={`widget-customize-swatch-${option.value}`} />
            <GText bold={on} size={12}>
              {tc(option.label)}
            </GText>
          </MotionPressable>
        );
      })}
    </View>
  );
}

export type WidgetCustomizeScreenProps = {
  /** Injectable for tests; picks the home-screen steps. Defaults to the running platform. */
  platformOs?: string;
};

/**
 * Customize the home-screen widget (design "Customize home screen widget",
 * owner approval 2026-10-22): a live preview, the style, Hide amounts, how to
 * add it, and the note that the settings are device-wide. Only what the Wallet
 * widget can do today; the design's content, brands and tap choices wait for
 * the widgets that need them. Every change applies at once: the bridge pushes
 * it to any placed widget.
 */
export function WidgetCustomizeScreen({ platformOs = Platform.OS }: WidgetCustomizeScreenProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const router = useRouter();
  const { settings } = useWidgetSettings();

  const pickStyle = (next: WidgetStyle) => {
    if (next === settings.style) return;
    playHaptic("segmentChange");
    void saveWidgetSettings({ style: next });
  };
  const toggleHideAmounts = () => {
    playHaptic("toggle");
    void saveWidgetSettings({ hideAmounts: !settings.hideAmounts });
  };

  return (
    <ScrollView contentContainerStyle={styles.scroll} style={styles.screen} testID="widget-customize-screen">
      <SettingsHeader onBack={() => goBackOr(router, "/profile")} section={tc("Profile")} title={tc(COPY.title)} />
      <View style={styles.body}>
        <WidgetPreview hideAmounts={settings.hideAmounts} style={settings.style} />
        <GuideSection title={tc(COPY.style)}>
          <StyleTiles onPick={pickStyle} value={settings.style} />
        </GuideSection>
        <SettingsList>
          <SettingsRow
            accessibilityRole="switch"
            checked={settings.hideAmounts}
            end={<SettingsSwitch dim={false} on={settings.hideAmounts} />}
            icon={EyeSlash}
            label={tc(COPY.hideAmounts)}
            last
            onPress={toggleHideAmounts}
            sub={tc(COPY.hideAmountsSub)}
            testID="widget-customize-hide-amounts"
          />
        </SettingsList>
        <GuideSection title={tc(COPY.howToAdd)}>
          <View style={styles.howTo}>
            <GText size={14}>{tc(platformOs === "ios" ? COPY.howToAddIos : COPY.howToAddAndroid)}</GText>
          </View>
        </GuideSection>
        <GText color={g.ink3} size={12} style={styles.footer}>
          {tc(COPY.footer)}
        </GText>
      </View>
    </ScrollView>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    body: { gap: 24, marginTop: 24 },
    brand: { alignItems: "center", flexDirection: "row", gap: 6 },
    // Widget N1's numbers: 28 corners, 18 padding, mark 20, words 12, amount 24 Bold.
    amount: { fontSize: 24, fontWeight: "700" },
    card: { borderRadius: 28, height: 168, justifyContent: "space-between", padding: 18, width: 168 },
    footer: { textAlign: "center" },
    howTo: { backgroundColor: g.card, borderRadius: 16, padding: 16 },
    mark: { alignItems: "center", borderRadius: 6, height: 20, justifyContent: "center", width: 20 },
    markWord: { fontSize: 12, fontWeight: "700" },
    previewFrame: { alignItems: "center", backgroundColor: g.surface, borderRadius: 20, height: 200, justifyContent: "center", paddingHorizontal: 16 },
    screen: { backgroundColor: g.page, flex: 1 },
    scroll: { paddingBottom: GUIDE_NAV_CLEARANCE, paddingHorizontal: 16, paddingTop: 12 },
    small: { fontSize: 12 },
    swatch: { borderColor: g.lineStrong, borderRadius: 8, borderWidth: 1, height: 26, width: 26 },
    tile: { alignItems: "center", backgroundColor: g.card, borderRadius: 12, borderWidth: 1.5, flex: 1, gap: 6, justifyContent: "center", minHeight: 64 },
    tiles: { flexDirection: "row", gap: 8 },
  });
