import {
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { Text } from "@mobile/theme/AppText";
import { radii, spacing, typography } from "@mobile/theme/tokens";

/**
 * Confirm prompt shown before tearing down the session. Shared by the mobile
 * profile hub and the desktop profile sidebar so the copy + styling stay aligned.
 *
 * Expo web: nested RN `<Modal>` still painted inline under Log Out on Seeker
 * (2026-07-27). Use a viewport-fixed overlay (same trick as bottom nav). Native
 * keeps `<Modal>` so it covers the full screen above the navigator.
 */
export function LogoutConfirmCard({
  onCancel,
  onConfirm,
  pending,
}: {
  onCancel: () => void;
  onConfirm: () => void;
  pending: boolean;
}) {
  const tc = useCopy();
  const styles = useThemedStyles(createLogoutConfirmCardStyles);

  const dialog = (
    <>
      <Pressable
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        onPress={pending ? undefined : onCancel}
        style={styles.backdrop}
      />
      <View
        {...({ role: "dialog" } as const)}
        accessibilityLabel={tc("Log out of GoGoCash?")}
        style={styles.card}
      >
        <Text style={styles.title}>{tc("Log out of GoGoCash?")}</Text>
        <Text style={styles.body}>
          {tc("This clears your saved session on this device before returning to sign in.")}
        </Text>
        <View style={styles.actions}>
          <MotionPressable
            accessibilityRole="button"
            disabled={pending}
            onPress={onCancel}
            pressScale={0.98}
            style={styles.cancelButton}
          >
            <Text style={styles.cancelText}>{tc("Cancel")}</Text>
          </MotionPressable>
          <MotionPressable
            accessibilityRole="button"
            disabled={pending}
            onPress={onConfirm}
            pressScale={0.98}
            style={styles.confirmButton}
          >
            <Text style={styles.confirmText}>{pending ? tc("Logging out") : tc("Log out")}</Text>
          </MotionPressable>
        </View>
      </View>
    </>
  );

  if (Platform.OS === "web") {
    return <View style={[styles.overlay, webFixedOverlayStyle]}>{dialog}</View>;
  }

  return (
    // onRequestClose: Android hardware/gesture back while Modal is visible.
    <Modal
      animationType="fade"
      onRequestClose={onCancel}
      statusBarTranslucent
      transparent
      visible
    >
      <View style={styles.overlay}>{dialog}</View>
    </Modal>
  );
}

/** RN web accepts `fixed`; escape scroll parents the way bottom nav does. */
const webFixedOverlayStyle = {
  position: "fixed",
  zIndex: 1000,
} as unknown as ViewStyle;

function createLogoutConfirmCardStyles(colors: ThemeColors) {
  return StyleSheet.create({
    overlay: {
      alignItems: "center",
      bottom: 0,
      justifyContent: "center",
      left: 0,
      paddingHorizontal: spacing.lg,
      position: "absolute",
      right: 0,
      top: 0,
      zIndex: 1000,
    },
    backdrop: {
      backgroundColor: "rgba(0, 0, 0, 0.5)",
      bottom: 0,
      left: 0,
      position: "absolute",
      right: 0,
      top: 0,
    },
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      gap: spacing.sm,
      maxWidth: 360,
      padding: spacing.md,
      width: "100%",
      zIndex: 1,
    },
    title: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "800",
    },
    body: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: 18,
    },
    actions: {
      flexDirection: "row",
      gap: spacing.sm,
    },
    cancelButton: {
      alignItems: "center",
      borderColor: colors.borderStrong,
      borderRadius: radii.chip,
      borderWidth: 1,
      flex: 1,
      justifyContent: "center",
      minHeight: 44,
    },
    cancelText: {
      color: colors.accent,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "700",
    },
    confirmButton: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      flex: 1,
      justifyContent: "center",
      minHeight: 44,
    },
    confirmText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "800",
    },
  });
}
