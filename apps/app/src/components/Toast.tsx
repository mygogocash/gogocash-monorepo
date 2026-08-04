import {
  type PropsWithChildren,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Animated, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { getToastBottomClearance } from "@mobile/design/webDesignParity";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import {
  ToastContext,
  type ToastContextValue,
  type ToastOptions,
} from "@mobile/hooks/useToast";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";
import { runFadeSlideTiming } from "@mobile/theme/animatedMotion";

/** Default auto-dismiss timeout for a toast (~2.5s). */
export const TOAST_DEFAULT_DURATION_MS = 2500;

type ToastState = {
  readonly message: string;
  // Monotonic id so re-showing the same message restarts the timer/animation.
  readonly id: number;
};

type ToastViewProps = {
  readonly message: string;
  // Re-mount key changes per show() so the entrance animation replays.
  readonly toastKey: number;
};

// Presentational toast surface. Slides up + fades in on mount; when reduced
// motion is on it appears instantly (no slide/fade), per A1.
function ToastView({ message, toastKey }: ToastViewProps) {
  const reducedMotion = useReducedMotion();
  // The nav's occupied height is inset-dependent (#1456), so the space the
  // toast must clear is too. Read it live instead of baking in a constant.
  const insets = useSafeAreaInsets();
  const styles = useThemedStyles(createToastStyles);
  const opacity = useRef(new Animated.Value(reducedMotion ? 1 : 0)).current;
  const translateY = useRef(new Animated.Value(reducedMotion ? 0 : 12)).current;

  useEffect(() => {
    if (reducedMotion) {
      opacity.setValue(1);
      translateY.setValue(0);
      return;
    }
    opacity.setValue(0);
    translateY.setValue(12);
    const animation = runFadeSlideTiming({
      opacity,
      reducedMotion: false,
      translateY,
      visible: true,
    });
    animation.start();
    return () => animation.stop();
    // toastKey re-triggers the entrance when a new toast replaces the current one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reducedMotion, toastKey]);

  return (
    <View
      style={[
        styles.overlay,
        { paddingBottom: getToastBottomClearance(insets.bottom) },
      ]}
    >
      <Animated.View
        accessibilityLiveRegion="polite"
        accessibilityRole="alert"
        style={[styles.toast, { opacity, transform: [{ translateY }] }]}
      >
        <Text style={styles.text}>{message}</Text>
      </Animated.View>
    </View>
  );
}

// Host provider: owns the visible-toast state + auto-dismiss timer, and exposes
// show() through context. Mount once near the root (AppProviders).
export function ToastProvider({ children }: PropsWithChildren) {
  const [toast, setToast] = useState<ToastState | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const counterRef = useRef(0);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const show = useCallback(
    (message: string, opts?: ToastOptions) => {
      clearTimer();
      counterRef.current += 1;
      const id = counterRef.current;
      setToast({ message, id });
      const durationMs = opts?.durationMs ?? TOAST_DEFAULT_DURATION_MS;
      timerRef.current = setTimeout(() => {
        // Only dismiss if this timer still owns the visible toast (a newer show()
        // would have cleared this timer already, but guard against races).
        setToast((current) => (current?.id === id ? null : current));
        timerRef.current = null;
      }, durationMs);
    },
    [clearTimer]
  );

  // Clean up a pending timer on unmount (no leak).
  useEffect(() => clearTimer, [clearTimer]);

  const value = useMemo<ToastContextValue>(() => ({ show }), [show]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      {toast ? <ToastView message={toast.message} toastKey={toast.id} /> : null}
    </ToastContext.Provider>
  );
}

function createToastStyles(colors: ThemeColors) {
  return StyleSheet.create({
    overlay: {
      bottom: 0,
      left: 0,
      // #1421 — bottom clearance is applied INLINE by the component, not here:
      // it depends on the device safe-area inset, which a static StyleSheet
      // cannot see. See getToastBottomClearance.
      paddingHorizontal: spacing.lg,
      // Non-interactive overlay — kept in style (not the deprecated prop) so touches pass
      // through to the app content below. Cross-platform in RN 0.85 + react-native-web 0.21.
      pointerEvents: "none",
      position: "absolute",
      right: 0,
      // Keep the toast above app content.
      zIndex: 9999,
    },
    toast: {
      alignSelf: "center",
      /*
       * #1421 — an INVERSE surface, and it has to be built as a pair.
       *
       * `ink` is the theme's primary *text* colour, so using it as a background
       * flips with the theme: it is #3B3B3B in light mode and #E8ECEA in dark.
       * Paired with a hardcoded white label that made the dark-mode toast
       * near-white text on a near-white pill — the "low contrast" in the report.
       *
       * Pairing `ink` with `background` keeps the inversion but makes it
       * deliberate: dark pill / light text in light mode, light pill / dark text
       * in dark mode. Contrast holds in both by construction rather than by a
       * colour that happens to work in one theme.
       */
      backgroundColor: colors.ink,
      borderRadius: radii.md,
      maxWidth: 480,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
      // Use the boxShadow token (cross-platform on RN 0.85; react-native-web
      // deprecates the spread-in shadow* props) to match the app-wide card pattern.
      boxShadow: shadows.cardCss,
    },
    text: {
      // The other half of the inverse pair above — never a fixed white.
      color: colors.background,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: typography.actionWeight,
      lineHeight: typography.bodyLineHeight,
      textAlign: "center",
    },
  });
}
