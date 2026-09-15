import { useEffect, useState } from "react";
import { Link } from "expo-router";
import { Linking, Pressable, StyleSheet, View } from "react-native";

import { X as CloseIcon } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { detectLineMiniAppRuntime } from "@mobile/account/lineAppSignInCompleteness";
import {
  APP_STORE_LISTING_URL,
  PLAY_STORE_LISTING_URL,
  lineMiniAppHasStoreSignInIdentifier,
  lineMiniAppStoreLaunchAppStoreAction,
  lineMiniAppStoreLaunchBody,
  lineMiniAppStoreLaunchEmailAction,
  lineMiniAppStoreLaunchPhoneAction,
  lineMiniAppStoreLaunchPlaySoon,
  lineMiniAppStoreLaunchReadyBody,
  lineMiniAppStoreLaunchReadyTitle,
  lineMiniAppStoreLaunchTitle,
  readLineMiniAppStoreLaunchDismissed,
  readLineMiniAppStoreLaunchDismissedSync,
  shouldShowLineMiniAppStoreLaunch,
  writeLineMiniAppStoreLaunchDismissed,
} from "@mobile/account/lineMiniAppStoreLaunch";
import { resolveProfilePhone } from "@mobile/account/profileIdentity";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useCopy } from "@mobile/i18n/useCopy";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";

/**
 * #2116 — LINE mini-app homepage only. Native and ordinary mobile web stay
 * unchanged. Phone linking is the proven store-app path; email + password is
 * the second identifier product asked for.
 */
export function LineMiniAppStoreLaunchSection() {
  const session = useMobileSessionSnapshot();
  return (
    <LineMiniAppStoreLaunchCard
      hasEmailPassword={session?.has_email_password === true}
      inLineMiniApp={detectLineMiniAppRuntime()}
      phone={resolveProfilePhone(session)}
    />
  );
}

export function LineMiniAppStoreLaunchCard({
  dismissed: controlledDismissed,
  hasEmailPassword = false,
  inLineMiniApp,
  onDismiss,
  phone,
}: {
  dismissed?: boolean;
  hasEmailPassword?: boolean;
  inLineMiniApp: boolean;
  onDismiss?: () => void;
  phone: string;
}) {
  const styles = useThemedStyles(createLineMiniAppStoreLaunchStyles);
  const tc = useCopy();
  const [internalDismissed, setInternalDismissed] = useState<boolean>(() =>
    readLineMiniAppStoreLaunchDismissedSync(),
  );

  useEffect(() => {
    let active = true;
    void readLineMiniAppStoreLaunchDismissed().then((value) => {
      if (active) {
        setInternalDismissed((prev) => (prev !== value ? value : prev));
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const isDismissed = controlledDismissed ?? internalDismissed;

  if (!shouldShowLineMiniAppStoreLaunch({ inLineMiniApp, dismissed: isDismissed })) {
    return null;
  }

  const ready = lineMiniAppHasStoreSignInIdentifier({
    hasEmailPassword,
    phone,
  });

  const handleDismiss = () => {
    setInternalDismissed(true);
    void writeLineMiniAppStoreLaunchDismissed();
    onDismiss?.();
  };

  return (
    <View style={styles.card} testID="line-mini-app-store-launch">
      <View style={styles.headerRow}>
        <Text accessibilityRole="header" style={styles.title}>
          {tc(
            ready
              ? lineMiniAppStoreLaunchReadyTitle
              : lineMiniAppStoreLaunchTitle,
          )}
        </Text>
        <Pressable
          accessibilityLabel={tc("Close")}
          accessibilityRole="button"
          hitSlop={8}
          onPress={handleDismiss}
          style={styles.dismissButton}
          testID="line-mini-app-store-launch-close"
        >
          <CloseIcon
            color={styles.title.color as string}
            size={16}
            strokeWidth={2}
          />
        </Pressable>
      </View>
      <Text style={styles.body}>
        {tc(
          ready ? lineMiniAppStoreLaunchReadyBody : lineMiniAppStoreLaunchBody,
        )}
      </Text>
      {ready ? null : (
        <View style={styles.actions}>
          <Link asChild href="/profile/verify-phone">
            <Pressable
              accessibilityLabel={tc(lineMiniAppStoreLaunchPhoneAction)}
              accessibilityRole="link"
              style={styles.primaryAction}
            >
              <Text style={styles.primaryActionText}>
                {tc(lineMiniAppStoreLaunchPhoneAction)}
              </Text>
            </Pressable>
          </Link>
          <Link asChild href="/profile/link-email">
            <Pressable
              accessibilityLabel={tc(lineMiniAppStoreLaunchEmailAction)}
              accessibilityRole="link"
              style={styles.secondaryAction}
            >
              <Text style={styles.secondaryActionText}>
                {tc(lineMiniAppStoreLaunchEmailAction)}
              </Text>
            </Pressable>
          </Link>
        </View>
      )}
      <View style={styles.storeRow}>
        <Pressable
          accessibilityLabel={tc(lineMiniAppStoreLaunchAppStoreAction)}
          accessibilityRole="link"
          onPress={() => {
            void Linking.openURL(APP_STORE_LISTING_URL);
          }}
          style={
            ready ? styles.storePrimaryAction : styles.storeSecondaryAction
          }
        >
          <Text
            style={
              ready ? styles.primaryActionText : styles.secondaryActionText
            }
          >
            {tc(lineMiniAppStoreLaunchAppStoreAction)}
          </Text>
        </Pressable>
        <Pressable
          accessibilityLabel={tc(lineMiniAppStoreLaunchPlaySoon)}
          accessibilityRole="link"
          onPress={() => {
            void Linking.openURL(PLAY_STORE_LISTING_URL);
          }}
          style={styles.storeSecondaryAction}
        >
          <Text style={styles.secondaryActionText}>
            {tc(lineMiniAppStoreLaunchPlaySoon)}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

function createLineMiniAppStoreLaunchStyles(colors: ThemeColors) {
  return StyleSheet.create({
    card: {
      backgroundColor: pickThemed(colors, "#E8F6F1", "#1A3A32"),
      borderColor: pickThemed(colors, "#B7E0D2", "#2E5C50"),
      borderRadius: radii.md,
      borderWidth: 1,
      gap: spacing.sm,
      marginBottom: spacing.md,
      padding: spacing.md,
      width: "100%",
    },
    headerRow: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: spacing.sm,
      justifyContent: "space-between",
      width: "100%",
    },
    title: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "700",
      lineHeight: 22,
    },
    dismissButton: {
      alignItems: "center",
      height: 24,
      justifyContent: "center",
      width: 24,
    },
    body: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "500",
      lineHeight: 20,
    },
    actions: {
      gap: spacing.sm,
    },
    primaryAction: {
      alignItems: "center",
      alignSelf: "flex-start",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: 18,
    },
    primaryActionText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    secondaryAction: {
      alignItems: "center",
      alignSelf: "flex-start",
      borderColor: colors.primary,
      borderRadius: radii.chip,
      borderWidth: 1,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: 18,
    },
    secondaryActionText: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    storeRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing.sm,
      width: "100%",
    },
    storePrimaryAction: {
      alignItems: "center",
      alignSelf: "stretch",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      flexBasis: "45%",
      flexGrow: 1,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: 18,
    },
    storeSecondaryAction: {
      alignItems: "center",
      alignSelf: "stretch",
      borderColor: colors.primary,
      borderRadius: radii.chip,
      borderWidth: 1,
      flexBasis: "45%",
      flexGrow: 1,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: 18,
    },
  });
}
