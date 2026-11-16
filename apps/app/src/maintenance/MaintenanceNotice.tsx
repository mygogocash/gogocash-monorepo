import { useCallback, useEffect, useRef, useState } from "react";
import { Animated, Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { subscribeMaintenanceWrites } from "@mobile/maintenance/maintenanceWrites";
import { runFadeSlideTiming } from "@mobile/theme/animatedMotion";
import { Text } from "@mobile/theme/AppText";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { motion } from "@mobile/theme/motion";
import {
  minimumTapTargetStyle,
  TAP_TARGET_HIT_SLOP,
} from "@mobile/theme/tapTarget";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/**
 * #6406 Part 2: the notice shown while the server pauses writes.
 *
 * Mounted once, in `AppProviders`, as a sibling of the routed content. It
 * never wraps or replaces a screen: "You can still browse" is true, so the
 * notice is a dismissible banner at the top, and the page under it keeps
 * taking taps and scrolls. The overlay is `box-none`, so only the banner
 * itself takes a touch.
 *
 * Rules, all driven by the channel in `maintenanceWrites.ts`:
 * - Show: the first `paused` event (a 503 carrying the maintenance code).
 *   Nothing else shows it. There is no flag and no local switch.
 * - One notice: more `paused` events while it shows do not stack it. They only
 *   push its clear time out to the newest `Retry-After`.
 * - Dismiss: the member taps Dismiss (or presses Escape on web). A later
 *   refused write shows it again, except for refusals in the first
 *   MAINTENANCE_REOPEN_QUIET_MS after the dismiss: those are requests that
 *   were already in flight, and they must not pop it straight back.
 * - Clear: a `resumed` event (a later write succeeded), or the server's
 *   `Retry-After` passing with no new refusal, whichever comes first.
 * - Focus: it never takes focus when it appears (it would interrupt typing).
 *   The alert role announces it. If the member dismisses it from inside, focus
 *   goes back to the element that had it before.
 */

/** Refusals this soon after a dismiss are a burst already in flight. */
export const MAINTENANCE_REOPEN_QUIET_MS = 2000;

type Shown = { until: number };

type FocusableNode = {
  contains?: (node: unknown) => boolean;
  focus?: () => void;
};

export function MaintenanceNotice() {
  const tc = useCopy();
  const styles = useThemedStyles(createStyles);
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const [shown, setShown] = useState<Shown | null>(null);

  const shownRef = useRef<Shown | null>(null);
  const dismissedAtRef = useRef<number | null>(null);
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previousFocusRef = useRef<FocusableNode | null>(null);
  const containerRef = useRef<View | null>(null);

  const opacity = useRef(new Animated.Value(reducedMotion ? 1 : 0)).current;
  const translateY = useRef(
    new Animated.Value(reducedMotion ? 0 : -12),
  ).current;

  const cancelTimer = useCallback(() => {
    if (clearTimerRef.current !== null) {
      clearTimeout(clearTimerRef.current);
      clearTimerRef.current = null;
    }
  }, []);

  const hide = useCallback(() => {
    cancelTimer();
    shownRef.current = null;
    setShown(null);
  }, [cancelTimer]);

  const armTimer = useCallback(
    (until: number) => {
      cancelTimer();
      clearTimerRef.current = setTimeout(
        () => {
          clearTimerRef.current = null;
          shownRef.current = null;
          setShown(null);
        },
        Math.max(0, until - Date.now()),
      );
    },
    [cancelTimer],
  );

  useEffect(() => {
    const unsubscribe = subscribeMaintenanceWrites((event) => {
      if (event.kind === "resumed") {
        // A write got through. Writes are open, so the next refusal starts
        // fresh, with no quiet period.
        dismissedAtRef.current = null;
        if (shownRef.current) hide();
        return;
      }
      const now = Date.now();
      const until = now + event.retryAfterSeconds * 1000;
      const current = shownRef.current;
      if (current) {
        // Already showing: keep one notice, push the clear time out.
        if (until > current.until) {
          current.until = until;
          armTimer(until);
        }
        return;
      }
      const dismissedAt = dismissedAtRef.current;
      if (
        dismissedAt !== null &&
        now - dismissedAt < MAINTENANCE_REOPEN_QUIET_MS
      ) {
        return;
      }
      if (Platform.OS === "web" && typeof document !== "undefined") {
        const active =
          document.activeElement as unknown as FocusableNode | null;
        previousFocusRef.current =
          active && active !== (document.body as unknown as FocusableNode)
            ? active
            : null;
      }
      const next: Shown = { until };
      shownRef.current = next;
      setShown(next);
      armTimer(until);
    });
    return () => {
      unsubscribe();
      cancelTimer();
    };
  }, [armTimer, cancelTimer, hide]);

  const dismiss = useCallback(() => {
    dismissedAtRef.current = Date.now();
    let restore: FocusableNode | null = null;
    if (Platform.OS === "web" && typeof document !== "undefined") {
      const container = containerRef.current as unknown as FocusableNode | null;
      if (container?.contains?.(document.activeElement)) {
        restore = previousFocusRef.current;
      }
    }
    previousFocusRef.current = null;
    hide();
    restore?.focus?.();
  }, [hide]);

  // Web: Escape closes the notice, like any other dismissible banner.
  const visible = shown !== null;
  useEffect(() => {
    if (!visible || Platform.OS !== "web" || typeof document === "undefined") {
      return undefined;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [dismiss, visible]);

  // Entrance: opacity and transform only. Reduced motion shows it at once.
  useEffect(() => {
    if (!visible) return undefined;
    if (reducedMotion) {
      opacity.setValue(1);
      translateY.setValue(0);
      return undefined;
    }
    opacity.setValue(0);
    translateY.setValue(-12);
    const animation = runFadeSlideTiming({
      opacity,
      reducedMotion: false,
      slideOffset: -12,
      translateY,
      visible: true,
    });
    animation.start();
    return () => animation.stop();
  }, [opacity, reducedMotion, translateY, visible]);

  if (!visible) return null;

  return (
    <View
      style={[styles.overlay, { paddingTop: insets.top + spacing.sm }]}
      testID="maintenance-notice-layer"
    >
      <Animated.View
        style={[styles.layout, { opacity, transform: [{ translateY }] }]}
      >
        <View
          accessibilityLiveRegion="polite"
          accessibilityRole="alert"
          ref={containerRef}
          style={styles.card}
          testID="maintenance-notice"
        >
          <Text style={styles.text}>
            {tc(
              "GoGoCash is moving to a faster system. You can still browse. Saving changes and signing in are paused for a short time. Please try again soon.",
            )}
          </Text>
          <MotionPressable
            accessibilityLabel={tc("Dismiss")}
            accessibilityRole="button"
            hitSlop={TAP_TARGET_HIT_SLOP}
            onPress={dismiss}
            pressScale={motion.scale.subtlePress}
            style={styles.dismissButton}
            testID="maintenance-notice-dismiss"
          >
            <Text style={styles.dismissText}>{tc("Dismiss")}</Text>
          </MotionPressable>
        </View>
      </Animated.View>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      boxShadow: shadows.cardCss,
      gap: spacing.sm,
      maxWidth: 520,
      padding: spacing.lg,
      width: "100%",
    },
    dismissButton: {
      ...minimumTapTargetStyle,
      alignItems: "center",
      alignSelf: "flex-end",
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      justifyContent: "center",
      paddingHorizontal: spacing.lg,
    },
    dismissText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.label,
      fontWeight: "600",
    },
    // The animated wrapper shrinks to the card so `box-none` leaves the rest of
    // the band free: the page under the notice keeps taking touches.
    layout: {
      alignItems: "center",
      width: "100%",
    },
    overlay: {
      left: 0,
      paddingHorizontal: spacing.lg,
      pointerEvents: "box-none",
      position: "absolute",
      right: 0,
      top: 0,
      zIndex: 9999,
    },
    text: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      lineHeight: typography.bodyLineHeight,
    },
  });
}
