import { Link } from "expo-router";
import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import {
  lineMiniAppSetupAction,
  lineMiniAppSetupBody,
  lineMiniAppSetupTitle,
  shouldPromptLineMiniAppNativeSignInSetup,
} from "@mobile/account/lineAppSignInCompleteness";
import { useCopy } from "@mobile/i18n/useCopy";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { Text } from "@mobile/theme/AppText";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";

/**
 * LINE mini-app only. Native LINE login is not offered on the store app, so a
 * member whose account has no phone cannot sign in there until they attach one
 * here. Phone is the working path: verify-phone is web-only and this card only
 * mounts inside LINE's webview.
 */
export function LineMiniAppSignInSetupCard({
  inLineMiniApp,
  phone,
}: {
  inLineMiniApp: boolean;
  phone: string;
}) {
  const styles = useThemedStyles(createLineMiniAppSignInSetupStyles);
  const tc = useCopy();

  if (
    !shouldPromptLineMiniAppNativeSignInSetup({
      inLineMiniApp,
      phone,
    })
  ) {
    return null;
  }

  return (
    <View style={styles.card} testID="line-mini-app-sign-in-setup">
      <Text accessibilityRole="header" style={styles.title}>
        {tc(lineMiniAppSetupTitle)}
      </Text>
      <Text style={styles.body}>{tc(lineMiniAppSetupBody)}</Text>
      <Link asChild href="/profile/verify-phone">
        <MotionPressable
          hoverLift={false}
          accessibilityLabel={tc(lineMiniAppSetupAction)}
          accessibilityRole="link"
          style={styles.action}
        >
          <Text style={styles.actionText}>{tc(lineMiniAppSetupAction)}</Text>
        </MotionPressable>
      </Link>
    </View>
  );
}

function createLineMiniAppSignInSetupStyles(colors: ThemeColors) {
  return StyleSheet.create({
    card: {
      backgroundColor: colors.warningSoft,
      borderColor: pickThemed(colors, "#F0D9A8", "#6B5A2E"),
      borderRadius: radii.md,
      borderWidth: 1,
      gap: spacing.sm,
      padding: spacing.md,
      width: "100%",
    },
    title: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "700",
      lineHeight: 22,
    },
    body: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "500",
      lineHeight: 20,
    },
    action: {
      alignItems: "center",
      alignSelf: "flex-start",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: 18,
    },
    actionText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
  });
}
