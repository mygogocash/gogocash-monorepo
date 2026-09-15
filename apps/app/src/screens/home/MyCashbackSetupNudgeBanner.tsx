import { Link } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { X as CloseIcon } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";

import {
  isMyCashbackLinkFlowAvailable,
  shouldShowMyCashbackSetupNudge,
} from "@mobile/account/myCashbackSurfaces";
import {
  readMyCashbackSetupNudgeDismissed,
  writeMyCashbackSetupNudgeDismissed,
} from "@mobile/account/mycashbackSetupNudgeStorage";
import { useLinkedMyCashbackAccountRows } from "@mobile/account/useLinkedMyCashbackAccountRows";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { getMobileEnv } from "@mobile/config/env";
import { useCopy } from "@mobile/i18n/useCopy";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { motion } from "@mobile/theme/motion";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";

/**
 * #1119 — one-time home nudge for signed-in users with no MyCashBack link.
 * Any login method (Google / Facebook / phone / …). Persists dismiss like the
 * region banner.
 */
export function MyCashbackSetupNudgeBanner() {
  const accountDataSource = getMobileEnv().accountDataSource;
  if (!isMyCashbackLinkFlowAvailable(accountDataSource)) {
    return null;
  }

  return <ActiveMyCashbackSetupNudgeBanner />;
}

function ActiveMyCashbackSetupNudgeBanner() {
  const styles = useThemedStyles(createMyCashbackSetupNudgeStyles);
  const tc = useCopy();
  const { isAuthed, ready } = useAuthGuardSession();
  const linkedAccounts = useLinkedMyCashbackAccountRows();
  const [dismissed, setDismissed] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    void readMyCashbackSetupNudgeDismissed().then((value) => {
      if (active) setDismissed(value);
    });
    return () => {
      active = false;
    };
  }, []);

  if (
    !ready ||
    dismissed === null ||
    !shouldShowMyCashbackSetupNudge({
      signedIn: isAuthed,
      linkFlowAvailable: true,
      linkedAccountCount: linkedAccounts.length,
      dismissed,
    })
  ) {
    return null;
  }

  return (
    <View style={styles.bannerRow}>
      <Text numberOfLines={2} style={styles.bannerText}>
        {tc("Had a MyCashBack account? Link it to recover your balance.")}
      </Text>
      <Link asChild href="/profile/mycashback">
        <MotionPressable
          accessibilityRole="link"
          pressScale={motion.scale.subtlePress}
          style={styles.bannerChangeButton}
        >
          <Text style={styles.bannerChangeText}>{tc("Set up")}</Text>
        </MotionPressable>
      </Link>
      <Pressable
        accessibilityLabel={tc("Dismiss MyCashBack setup notice")}
        accessibilityRole="button"
        onPress={() => {
          setDismissed(true);
          void writeMyCashbackSetupNudgeDismissed();
        }}
        style={styles.bannerDismissButton}
      >
        <CloseIcon color={styles.bannerText.color as string} size={14} strokeWidth={2} />
      </Pressable>
    </View>
  );
}

function createMyCashbackSetupNudgeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    bannerRow: {
      alignItems: "center",
      backgroundColor: pickThemed(colors, "rgba(255, 255, 255, 0.16)", "rgba(255, 255, 255, 0.12)"),
      borderRadius: radii.md,
      flexDirection: "row",
      gap: spacing.sm,
      marginTop: spacing.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
    },
    bannerText: {
      color: "rgba(255, 255, 255, 0.88)",
      flex: 1,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.bodyWeight,
      minWidth: 0,
    },
    bannerChangeButton: {
      paddingVertical: 4,
    },
    bannerChangeText: {
      color: "#FFFFFF",
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    bannerDismissButton: {
      alignItems: "center",
      height: 24,
      justifyContent: "center",
      width: 24,
    },
  });
}
