import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { openExternalUrl } from "@mobile/components/openExternalUrl";
import { useCopy } from "@mobile/i18n/useCopy";
import { type ThemeColors } from "@mobile/theme/colorPalettes";
import { Text } from "@mobile/theme/AppText";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/**
 * Web body of the Learn Center viewer: the GitBook page in an iframe.
 *
 * GitBook serves `frame-ancestors https:`, so the embed only renders when the
 * app itself is on https (production and staging are; the local dev server is
 * plain http). On http the browser would show a dead grey frame with no error
 * we can catch, so we detect the scheme up front and render an honest fallback
 * that hands the reader to a browser tab instead.
 *
 * `GuideWebContent.native.tsx` is the phone-app counterpart (react-native-webview);
 * Metro picks it on iOS/Android while every web-facing tool resolves this file.
 */
export function GuideWebContent({ title, url }: { title: string; url: string }) {
  const styles = useThemedStyles(createGuideWebContentStyles);
  const tc = useCopy();
  const canEmbed =
    typeof window !== "undefined" && window.location.protocol === "https:";

  if (!canEmbed) {
    return (
      <View style={styles.fallback}>
        <Text style={styles.fallbackHint}>
          {tc("This preview build cannot show the guide inside the app.")}
        </Text>
        <MotionPressable
          accessibilityRole="button"
          onPress={() => openExternalUrl(url)}
          style={styles.fallbackButton}
        >
          <Text style={styles.fallbackButtonLabel}>{tc("Open in browser")}</Text>
        </MotionPressable>
      </View>
    );
  }

  return (
    <View style={styles.frameHolder}>
      <iframe src={url} style={iframeStyle} title={title} />
    </View>
  );
}

// Plain CSS for the DOM node — RN styles do not reach a raw iframe element.
const iframeStyle = {
  border: "0",
  display: "block",
  height: "100%",
  width: "100%",
} as const;

function createGuideWebContentStyles(colors: ThemeColors) {
  return StyleSheet.create({
    frameHolder: {
      backgroundColor: colors.card,
      flex: 1,
    },
    fallback: {
      alignItems: "center",
      flex: 1,
      gap: spacing.md,
      justifyContent: "center",
      paddingHorizontal: spacing.xl,
    },
    fallbackHint: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.body,
      lineHeight: typography.bodyLineHeight,
      textAlign: "center",
    },
    fallbackButton: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: 48,
      paddingHorizontal: spacing.xl,
    },
    fallbackButtonLabel: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: typography.action,
      fontWeight: typography.actionWeight,
    },
  });
}
