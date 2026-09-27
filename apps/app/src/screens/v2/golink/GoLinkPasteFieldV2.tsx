import { useEffect } from "react";
import { AccessibilityInfo, Platform, StyleSheet, View } from "react-native";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { webGoLinkFeature } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { AlertCircle, ClipboardText, Link2 } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";

import { GOLINK_V2, GoLinkDecorative, goLinkV2Palette } from "./goLinkV2Parts";

export type GoLinkPasteFieldV2Props = {
  /** The last pasted link ("" before a paste). Display only. */
  readonly value: string;
  readonly hasError: boolean;
  /** The screen's Paste and Go: the field is a button, never a text box. */
  readonly onPress: () => void;
};

/*
 * The paste target. The link is never typed (#1413: an editable field raised
 * a keyboard that covered the sheet with no way to dismiss it), so this is a
 * button that looks like a drop zone: a tinted, dashed GoGoLink box with a
 * link glyph, the pasted link (or the placeholder), and a clipboard badge.
 * Tapping anywhere on it runs the same Paste and Go as the pill below.
 *
 * Errors switch it to the danger tint with a solid border; the message itself
 * renders below as GoLinkFieldErrorV2, so colour is never the only cue.
 */
export function GoLinkPasteFieldV2({ hasError, onPress, value }: GoLinkPasteFieldV2Props) {
  const { colors } = useTheme();
  const palette = goLinkV2Palette(colors);
  const tc = useCopy();
  const placeholder = tc(webGoLinkFeature.inputPlaceholder);
  const hasValue = value.length > 0;

  return (
    <SpringPressable
      accessibilityHint={tc("Tap to paste your copied link")}
      accessibilityLabel={tc(webGoLinkFeature.inputLabel)}
      accessibilityRole="button"
      accessibilityValue={{ text: hasValue ? value : placeholder }}
      contentStyle={[
        styles.field,
        hasError
          ? {
              backgroundColor: palette.danger.tint,
              borderColor: palette.danger.fg,
              borderStyle: "solid",
            }
          : {
              backgroundColor: palette.tone.tint,
              borderColor: palette.tone.fg,
              borderStyle: "dashed",
            },
      ]}
      onPress={() => onPress()}
      pressScale={motion.scale.subtlePress}
      testID="golink-v2-paste-field"
    >
      <GoLinkDecorative>
        <Link2 color={palette.tone.fg} size={20} weight="bold" />
      </GoLinkDecorative>
      <Text
        ellipsizeMode={hasValue ? "middle" : "tail"}
        numberOfLines={hasValue ? 1 : 2}
        style={[styles.value, { color: hasValue ? palette.ink : palette.meta }]}
        testID="golink-v2-paste-value"
      >
        {hasValue ? value : placeholder}
      </Text>
      <GoLinkDecorative>
        <View style={[styles.badge, { backgroundColor: palette.sheet }]}>
          <ClipboardText color={palette.tone.fg} size={18} weight="bold" />
        </View>
      </GoLinkDecorative>
    </SpringPressable>
  );
}

/**
 * The message under the field: an icon plus text in the danger tone, spoken
 * politely when it appears (role alert maps to a live region on web).
 */
export function GoLinkFieldErrorV2({ text }: { readonly text: string }) {
  const { colors } = useTheme();
  const palette = goLinkV2Palette(colors);
  // A live region that mounts together with its text is often skipped
  // (VoiceOver always, Android sometimes): announce each new message on
  // native. Web keeps role="alert", which live-announces on insert.
  useEffect(() => {
    if (Platform.OS !== "web" && text) AccessibilityInfo.announceForAccessibility(text);
  }, [text]);

  return (
    <View style={styles.errorRow}>
      <View style={styles.errorGlyph}>
        <GoLinkDecorative>
          <AlertCircle color={palette.danger.fg} size={16} weight="bold" />
        </GoLinkDecorative>
      </View>
      <Text
        accessibilityLiveRegion="polite"
        accessibilityRole="alert"
        style={[styles.errorText, { color: palette.danger.fg }]}
        testID="golink-v2-error"
      >
        {text}
      </Text>
    </View>
  );
}

const BADGE_SIZE = 36;

const styles = StyleSheet.create({
  field: {
    alignItems: "center",
    borderRadius: GOLINK_V2.fieldRadius,
    borderWidth: 1.5,
    flexDirection: "row",
    gap: 10,
    minHeight: GOLINK_V2.fieldHeight,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  value: {
    flex: 1,
    fontSize: 15,
    lineHeight: 22,
  },
  badge: {
    alignItems: "center",
    borderRadius: BADGE_SIZE / 2,
    height: BADGE_SIZE,
    justifyContent: "center",
    width: BADGE_SIZE,
  },
  errorRow: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 6,
    marginTop: 8,
  },
  errorGlyph: {
    paddingTop: 1,
  },
  errorText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
});
