import { StyleSheet, View } from "react-native";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { webGoLinkFeature } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { ClipboardText, Info } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";

import { GoLinkHeroPlateV2 } from "./GoLinkHeroPlateV2";
import { GoLinkFieldErrorV2, GoLinkPasteFieldV2 } from "./GoLinkPasteFieldV2";
import type { GoLinkSheetV2ViewModel } from "./goLinkSheetV2ViewModel";
import {
  GOLINK_V2,
  GoLinkDecorative,
  GoLinkPrimaryPillV2,
  GoLinkSheetScaffoldV2,
  goLinkV2Palette,
} from "./goLinkV2Parts";

/*
 * The v2 (Gojek-pattern) GoGoLink entry sheet, opened from the bar's GoGoLink
 * tab. CustomerGoLinkScreen selects it with one gated early return and hands
 * it a view model of its existing state and handlers.
 *
 * Layout, top to bottom: the floating close, the violet hero plate with the
 * three steps, a left-aligned "GoGoLink" title with an info button, one line
 * of explanation, the paste target, any error, the deep-green Paste and Go
 * pill, and the per-visit note (#1873: tracking covers this visit only). The
 * screen's overlays (guide, link preview, consent wall) render over it.
 *
 * Presentation only: the paste field and the pill both call the screen's
 * Paste and Go, the info button opens the screen's guide, and close and the
 * backdrop run the screen's exit animation. The error text is the screen's
 * chosen copy key, translated here.
 */
export function GoLinkSheetV2({ vm }: { readonly vm: GoLinkSheetV2ViewModel }) {
  const { colors } = useTheme();
  const palette = goLinkV2Palette(colors);
  const tc = useCopy();
  const pasteAndGo = () => {
    void vm.onPasteAndGo();
  };

  return (
    <GoLinkSheetScaffoldV2
      after={vm.overlays}
      backdropLabel={tc("Close GoGoLink backdrop")}
      backdropOpacity={vm.backdropOpacity}
      backdropTestID="golink-v2-backdrop"
      closeLabel={tc("Close GoGoLink")}
      closeTestID="golink-v2-close"
      isClosing={vm.isClosing}
      onClose={vm.onClose}
      sheetTranslateY={vm.sheetTranslateY}
      testID="golink-v2-sheet"
    >
      <GoLinkHeroPlateV2 />

      <View style={styles.titleRow}>
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          style={[styles.title, { color: palette.inkStrong }]}
          testID="golink-v2-title"
        >
          {tc("GoGoLink")}
        </Text>
        <SpringPressable
          accessibilityLabel={tc("GoGoLink information")}
          accessibilityRole="button"
          contentStyle={styles.infoSurface}
          onPress={() => vm.onOpenGuide()}
          pressScale={motion.scale.subtlePress}
          style={styles.infoBox}
          testID="golink-v2-info"
        >
          <GoLinkDecorative>
            <Info color={palette.tone.fg} size={22} weight="bold" />
          </GoLinkDecorative>
        </SpringPressable>
      </View>

      <Text numberOfLines={3} style={[styles.body, { color: palette.ink }]}>
        {tc("Paste a shop or product link to track cashback")}
      </Text>

      <View style={styles.fieldGap}>
        <GoLinkPasteFieldV2
          hasError={vm.errorKey !== ""}
          onPress={pasteAndGo}
          value={vm.pastedText}
        />
      </View>
      {vm.errorKey ? <GoLinkFieldErrorV2 text={tc(vm.errorKey)} /> : null}

      <View style={styles.ctaGap}>
        <GoLinkPrimaryPillV2
          label={tc(webGoLinkFeature.ctaLabel)}
          leadingIcon={ClipboardText}
          onPress={pasteAndGo}
          testID="golink-v2-paste-and-go"
        />
      </View>

      <View style={styles.visitNote}>
        <View style={styles.visitGlyph}>
          <GoLinkDecorative>
            <Info color={palette.meta} size={16} />
          </GoLinkDecorative>
        </View>
        {/*
         * #1873 — tracking is per visit. Static literal, never interpolated:
         * tc() finds Thai and Vietnamese by looking this English text up.
         */}
        <Text style={[styles.visitText, { color: palette.meta }]} testID="golink-v2-visit-note">
          {tc(
            "This link tracks cashback for this visit only. Start from GoGoCash again every time you shop.",
          )}
        </Text>
      </View>
    </GoLinkSheetScaffoldV2>
  );
}

/** Half the gap between the 44dp info target and its 22dp glyph (optical edge). */
const INFO_EDGE = (GOLINK_V2.target - 22) / 2;

const styles = StyleSheet.create({
  titleRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    marginTop: 20,
    minHeight: GOLINK_V2.target,
  },
  title: {
    flex: 1,
    fontSize: 22,
    fontWeight: "800",
    lineHeight: 28,
  },
  infoBox: {
    marginRight: -INFO_EDGE,
  },
  infoSurface: {
    alignItems: "center",
    height: GOLINK_V2.target,
    justifyContent: "center",
    width: GOLINK_V2.target,
  },
  body: {
    fontSize: 15,
    lineHeight: 22,
    marginTop: 4,
  },
  fieldGap: {
    marginTop: 16,
  },
  ctaGap: {
    marginTop: 16,
  },
  visitNote: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 8,
    marginTop: 12,
  },
  visitGlyph: {
    paddingTop: 1,
  },
  visitText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
});
