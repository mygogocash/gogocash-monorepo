import { useCallback, useEffect, useRef } from "react";
import {
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { GUIDE_SHEET_CLOSE_MS, useGuideSheetPresence } from "@mobile/design/guide/GuideSheet";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { pushPermissionCopy } from "@mobile/push/pushPermissionCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { Text } from "@mobile/theme/AppText";
import { radii, spacing, typography } from "@mobile/theme/tokens";

/**
 * Short in-app why-sheet shown before the first OS notification permission
 * prompt (#2650). Account Settings only — never cold start.
 *
 * Same Modal / web-fixed overlay pattern as `LogoutConfirmCard`.
 */
/** The card grows to full size from this as it fades in (a dialog, not a sheet: it does not slide). */
const PRIMER_ENTER_SCALE = 0.96;

export function PushPermissionPrimer({
  onCancel,
  onContinue,
}: {
  onCancel: () => void;
  onContinue: () => void;
}) {
  const tc = useCopy();
  const styles = useThemedStyles(createPushPermissionPrimerStyles);
  // Motion (founder option B, 2026-10-23): the dim and the card fade in, the
  // card growing slightly; inside a GuideSheetPresence it fades back out before
  // it is dropped. Reduce Motion shows and hides it at once.
  const reducedMotion = useReducedMotion();
  const presence = useGuideSheetPresence();
  const presenceRef = useRef(presence);
  presenceRef.current = presence;
  const present = presence?.present ?? true;
  const alive = useRef(true);
  // Set on every setup: Activity and StrictMode run the cleanup and then this
  // effect again, and the primer must still leave after.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const exited = useCallback(() => {
    if (alive.current) presenceRef.current?.onExited();
  }, []);
  const shown = useSharedValue(reducedMotion ? 1 : 0);
  useEffect(() => {
    if (present) {
      shown.value = reducedMotion ? 1 : withTiming(1, timingConfig(motion.duration.base, "out"));
      return;
    }
    if (reducedMotion) {
      shown.value = 0;
      exited();
      return;
    }
    shown.value = withTiming(0, timingConfig(GUIDE_SHEET_CLOSE_MS, "in"), (finished) => {
      if (finished) scheduleOnRN(exited);
    });
  }, [exited, present, reducedMotion, shown]);
  const backdropStyle = useAnimatedStyle(() => ({ opacity: shown.value }));
  const cardStyle = useAnimatedStyle(() => ({
    opacity: shown.value,
    transform: [{ scale: PRIMER_ENTER_SCALE + (1 - PRIMER_ENTER_SCALE) * shown.value }],
  }));

  const dialog = (
    <>
      <Animated.View style={[StyleSheet.absoluteFill, backdropStyle]}>
        <Pressable
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          onPress={onCancel}
          style={styles.backdrop}
        />
      </Animated.View>
      <Animated.View
        {...({ role: "dialog" } as const)}
        accessibilityLabel={tc(pushPermissionCopy.primerTitle)}
        style={[styles.card, cardStyle]}
      >
        <Text style={styles.title}>{tc(pushPermissionCopy.primerTitle)}</Text>
        <Text style={styles.body}>{tc(pushPermissionCopy.primerBody)}</Text>
        <View style={styles.actions}>
          <MotionPressable
            accessibilityRole="button"
            onPress={onCancel}
            pressScale={0.98}
            style={styles.cancelButton}
          >
            <Text style={styles.cancelText}>
              {tc(pushPermissionCopy.primerNotNow)}
            </Text>
          </MotionPressable>
          <MotionPressable
            accessibilityRole="button"
            onPress={onContinue}
            pressScale={0.98}
            style={styles.confirmButton}
          >
            <Text style={styles.confirmText}>
              {tc(pushPermissionCopy.primerContinue)}
            </Text>
          </MotionPressable>
        </View>
      </Animated.View>
    </>
  );

  // Fading out, it takes no taps: "Continue" would open the permission prompt after the member left.
  const touches = { pointerEvents: present ? "auto" : "none" } as const;

  if (Platform.OS === "web") {
    return <View style={[styles.overlay, webFixedOverlayStyle, touches]}>{dialog}</View>;
  }

  return (
    <Modal
      animationType="none"
      onRequestClose={onCancel}
      statusBarTranslucent
      transparent
      visible
    >
      <View style={[styles.overlay, touches]}>{dialog}</View>
    </Modal>
  );
}

const webFixedOverlayStyle = {
  position: "fixed",
  zIndex: 1000,
} as unknown as ViewStyle;

function createPushPermissionPrimerStyles(colors: ThemeColors) {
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
