import {
  createElement,
  type PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Animated, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { getToastBottomClearance } from "@mobile/design/webDesignParity";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import {
  type ShownToast,
  ToastContext,
  type ToastContextValue,
  type ToastIcon,
  type ToastOptions,
  ToastSheetContext,
  type ToastSheetHost,
  type ToastVariant,
} from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import {
  AlertCircle,
  CoinVertical,
  Hourglass,
  Info,
  type IconComponent,
} from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { Text } from "@mobile/theme/AppText";
import { useThemeColors } from "@mobile/theme/ThemeProvider";
import {
  minimumTapTargetStyle,
  TAP_TARGET_HIT_SLOP,
} from "@mobile/theme/tapTarget";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";
import { runFadeSlideTiming } from "@mobile/theme/animatedMotion";

/** Default auto-dismiss timeout for a toast (~2.5s). */
export const TOAST_DEFAULT_DURATION_MS = motion.duration.toast;

/** Auto-dismiss timeout for a failure, which takes longer to read (~6s). */
export const TOAST_LONG_DURATION_MS = motion.duration.toastLong;

/** Which painted surface each variant uses. See createToastStyles. */
const TOAST_SURFACE_STYLE = {
  neutral: "surfaceNeutral",
  success: "surfaceSuccess",
  error: "surfaceError",
  info: "surfaceInfo",
} as const satisfies Record<ToastVariant, string>;

/** An open guide sheet's pop-up sits this far above the sheet's top edge (owner, 2026-10-16). */
const TOAST_SHEET_GAP = 12;

/** The glyph each ToastIcon draws, in the label colour so it shares the label's contrast. */
const TOAST_ICONS = {
  points: CoinVertical,
  pending: Hourglass,
  info: Info,
  alert: AlertCircle,
} as const satisfies Record<ToastIcon, IconComponent>;

const TOAST_ICON_SIZE = 20;

type ToastViewProps = {
  /** Drawn on an open guide sheet, just above its top edge, instead of at the bottom of the screen. */
  readonly aboveSheet?: boolean;
  readonly detail?: string;
  readonly icon?: ToastIcon;
  readonly message: string;
  readonly onDismiss: () => void;
  // Re-mount key changes per show() so the entrance animation replays.
  readonly toastKey: number;
  readonly variant: ToastVariant;
};

// Presentational toast surface. Slides up + fades in on mount; when reduced
// motion is on it appears instantly (no slide/fade), per A1.
function ToastView({
  aboveSheet = false,
  detail,
  icon,
  message,
  onDismiss,
  toastKey,
  variant,
}: ToastViewProps) {
  const reducedMotion = useReducedMotion();
  const tc = useCopy();
  const colors = useThemeColors();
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
      style={
        aboveSheet
          ? styles.aboveSheet
          : [styles.overlay, { paddingBottom: getToastBottomClearance(insets.bottom) }]
      }
      testID={aboveSheet ? "toast-above-sheet" : undefined}
    >
      <Animated.View
        accessibilityLiveRegion="polite"
        accessibilityRole="alert"
        style={[styles.pillLayout, { opacity, transform: [{ translateY }] }]}
      >
        {/*
         * The pill itself is the dismiss target. No accessibilityLabel here on
         * purpose: the accessible NAME must stay the message so the surrounding
         * alert still announces what happened. The hint carries the affordance.
         */}
        <MotionPressable
          accessibilityHint={tc("Dismiss")}
          accessibilityRole="button"
          hitSlop={TAP_TARGET_HIT_SLOP}
          onPress={onDismiss}
          pressScale={motion.scale.subtlePress}
          style={[styles.toast, styles[TOAST_SURFACE_STYLE[variant]]]}
          testID="toast-pill"
        >
          {detail || icon ? (
            // Opt-in layout: a glyph, the message, and a lighter detail line,
            // left-aligned. Every toast shown without them keeps the centred
            // single line it was designed against.
            <View style={styles.richRow}>
              {icon
                ? createElement(TOAST_ICONS[icon], {
                    color: colors.background,
                    size: TOAST_ICON_SIZE,
                    weight: icon === "points" ? "fill" : "bold",
                  })
                : null}
              <View style={styles.richWords}>
                <Text style={styles.richTitle}>{message}</Text>
                {detail ? <Text style={styles.richDetail}>{detail}</Text> : null}
              </View>
            </View>
          ) : (
            <Text style={styles.text}>{message}</Text>
          )}
        </MotionPressable>
      </Animated.View>
    </View>
  );
}

// Host provider: owns the visible-toast state + auto-dismiss timer, and exposes
// show() through context. Mount once near the root (AppProviders).
export function ToastProvider({ children }: PropsWithChildren) {
  const [toast, setToast] = useState<ShownToast | null>(null);
  // Open guide sheets holding the pop-up, oldest first (see ToastSheetSlot).
  const [holders, setHolders] = useState<readonly symbol[]>([]);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const counterRef = useRef(0);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  // Tap-to-dismiss. Must clear the pending timer as well as the state: a
  // surviving timer fires mid-dwell and closes whatever toast is up by then.
  const dismiss = useCallback(() => {
    clearTimer();
    setToast(null);
  }, [clearTimer]);

  const show = useCallback(
    (message: string, opts?: ToastOptions) => {
      clearTimer();
      counterRef.current += 1;
      const id = counterRef.current;
      const variant = opts?.variant ?? "neutral";
      setToast({
        message,
        id,
        variant,
        ...(opts?.detail ? { detail: opts.detail } : {}),
        ...(opts?.icon ? { icon: opts.icon } : {}),
      });
      const durationMs =
        opts?.durationMs ??
        (variant === "error" || opts?.detail
          ? TOAST_LONG_DURATION_MS
          : TOAST_DEFAULT_DURATION_MS);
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

  const claim = useCallback((key: symbol) => {
    setHolders((current) => [...current, key]);
    return () => setHolders((current) => current.filter((held) => held !== key));
  }, []);
  const holder = holders.length > 0 ? holders[holders.length - 1] : null;
  const sheetHost = useMemo<ToastSheetHost>(
    () => ({ claim, dismiss, holder, toast }),
    [claim, dismiss, holder, toast]
  );

  return (
    <ToastContext.Provider value={value}>
      <ToastSheetContext.Provider value={sheetHost}>
        {children}
        {toast && holder === null ? (
          <ToastView
            detail={toast.detail}
            icon={toast.icon}
            message={toast.message}
            onDismiss={dismiss}
            toastKey={toast.id}
            variant={toast.variant}
          />
        ) : null}
      </ToastSheetContext.Provider>
    </ToastContext.Provider>
  );
}

/**
 * Where an open guide sheet draws the pop-up: placed inside the sheet, it sits 12
 * above the sheet's top edge. While mounted it holds the pop-up, so the
 * page-level one (which the sheet's modal would cover) steps aside.
 */
export function ToastSheetSlot() {
  const host = useContext(ToastSheetContext);
  const key = useRef(Symbol("guide-sheet")).current;
  const claim = host?.claim;
  useEffect(() => claim?.(key), [claim, key]);
  if (!host?.toast || host.holder !== key) {
    return null;
  }
  return (
    <ToastView
      aboveSheet
      detail={host.toast.detail}
      icon={host.toast.icon}
      message={host.toast.message}
      onDismiss={host.dismiss}
      toastKey={host.toast.id}
      variant={host.toast.variant}
    />
  );
}

function createToastStyles(colors: ThemeColors) {
  return StyleSheet.create({
    /** On an open guide sheet: the bar's bottom edge 12 above the sheet's top edge. */
    aboveSheet: {
      bottom: "100%",
      left: 0,
      paddingBottom: TOAST_SHEET_GAP,
      paddingHorizontal: spacing.lg,
      pointerEvents: "box-none",
      position: "absolute",
      right: 0,
      zIndex: 9999,
    },
    overlay: {
      bottom: 0,
      left: 0,
      // #1421 — bottom clearance is applied INLINE by the component, not here:
      // it depends on the device safe-area inset, which a static StyleSheet
      // cannot see. See getToastBottomClearance.
      paddingHorizontal: spacing.lg,
      /*
       * #1868 — was "none", which made tap-to-dismiss structurally impossible:
       * no touch could reach the pill at all.
       *
       * "box-none" is the exact contract wanted here — the overlay itself never
       * takes a touch (app content in that band stays reachable) but its
       * children do. react-native-web 0.21 compiles it to
       * `pointer-events: none!important` on the overlay plus
       * `pointer-events: auto` on `> *`, so the behaviour matches native.
       * Kept in style, not the deprecated prop, as before.
       */
      pointerEvents: "box-none",
      position: "absolute",
      right: 0,
      // Keep the toast above app content.
      zIndex: 9999,
    },
    /*
     * The animated wrapper. It carries the entrance transform and, critically,
     * shrinks to the pill: `box-none` grants `pointer-events: auto` to the
     * overlay's direct children, so a full-width wrapper here would swallow
     * every tap across the toast's band even where nothing is painted.
     */
    pillLayout: {
      alignSelf: "center",
      maxWidth: 480,
    },
    toast: {
      alignSelf: "center",
      // react-native-web ignores hitSlop (theme/tapTarget.ts:8-10), so the
      // painted box has to clear the floor on its own. The label's line box
      // plus padding already does; this makes it a guarantee rather than a
      // coincidence of the current type scale.
      ...minimumTapTargetStyle,
      borderRadius: radii.md,
      maxWidth: 480,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
      // Use the boxShadow token (cross-platform on RN 0.85; react-native-web
      // deprecates the spread-in shadow* props) to match the app-wide card pattern.
      boxShadow: shadows.cardCss,
    },
    /*
     * #1421 / #1868 — the surfaces, and every one of them is an INVERSE PAIR
     * with the single label colour below.
     *
     * `ink` is the theme's primary *text* colour, so using it as a background
     * flips with the theme: #3B3B3B in light, #E8ECEA in dark. Paired with a
     * hardcoded white label that made the dark-mode toast near-white text on a
     * near-white pill — the "low contrast" in the report. Pairing it with
     * `background` keeps the inversion but makes it deliberate, and the same
     * trick generalises: each variant picks a surface that sits on the opposite
     * side of the luminance from `background` in BOTH themes, so one label
     * colour serves all four.
     *
     * On what is missing: the palette has no `success` or `info` token, so
     * these are built from what exists — and deliberately NOT from brand green.
     * colorPalettes.ts:38-43 records the founder accepting white on #00CC99 at
     * 2.08:1; measured against the light-mode label, `primary` is 1.84:1 and
     * `primaryDark` 2.63:1. A success toast on the obvious brand colour would
     * be the least readable surface in the app. `accent` is the green that
     * survives both themes (7.00:1 light / 12.81:1 dark).
     *
     * Every pair is measured in toast-contrast.test.ts. Do not add a variant
     * without adding it there.
     */
    surfaceNeutral: {
      backgroundColor: colors.ink,
    },
    surfaceSuccess: {
      backgroundColor: colors.accent,
    },
    surfaceError: {
      backgroundColor: colors.danger,
    },
    surfaceInfo: {
      backgroundColor: colors.link,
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
    /*
     * The opt-in layout (a detail line or a glyph). The title, detail and glyph
     * all use the same label colour as `text`, so the pairs measured in
     * toast-contrast.test.ts cover them; size and weight carry the hierarchy.
     */
    richRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.sm,
    },
    richWords: {
      flexShrink: 1,
      // design-ok: the smallest spacing token (xs, 6) splits a title and its
      // detail into two separate-looking items inside the pill; 2 keeps them
      // one message, like the title/caption stacks in SettingsGuideParts.
      gap: 2,
    },
    richTitle: {
      color: colors.background,
      fontFamily: typography.family,
      fontSize: typography.label,
      fontWeight: typography.actionWeight,
      lineHeight: typography.labelLineHeight,
      textAlign: "left",
    },
    richDetail: {
      color: colors.background,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.captionWeight,
      lineHeight: typography.captionLineHeight,
      textAlign: "left",
    },
  });
}
