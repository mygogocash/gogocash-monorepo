import { useEffect, useMemo, useRef, useState } from "react";
import {
  Modal,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { Text } from "@mobile/theme/AppText";
import { motion } from "@mobile/theme/motion";
import { springConfig, timingConfig } from "@mobile/theme/reanimatedMotion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

/*
 * Sort bottom sheet (a simplified GoFood flow 9970167e): radius 24 at the top,
 * a 36×4 grabber, "Sort by" 20/26 700 and 52dp radio rows. A choice applies
 * immediately and closes the sheet. Motion: spring.sheet in, a quick timing
 * out; Reduce Motion snaps both. Android back (Modal onRequestClose), a tap on
 * the scrim and a swipe down on the sheet all close it.
 *
 * The repo has no animated sheet primitive with swipe-to-close (the locale
 * and spend sheets are static Modals, and there is no gesture-handler), so the
 * drag uses RN's PanResponder.
 */

const ROW_HEIGHT = 52;
const RADIO = 22;
const DISMISS_DISTANCE = 80;
const DISMISS_VELOCITY = 0.8;

export type SortSheetOption<T extends string> = {
  readonly value: T;
  /** Visible label, already translated. */
  readonly label: string;
};

export type SortSheetProps<T extends string> = {
  readonly visible: boolean;
  readonly value: T;
  readonly options: ReadonlyArray<SortSheetOption<T>>;
  /** Applied immediately; the sheet then asks to close through onClose. */
  readonly onSelect: (value: T) => void;
  readonly onClose: () => void;
  /** Defaults to tc("Sort by"). */
  readonly title?: string;
  readonly testID?: string;
};

export function SortSheet<T extends string>({
  visible,
  value,
  options,
  onSelect,
  onClose,
  title,
  testID = "shops-v2-sort-sheet",
}: SortSheetProps<T>) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  // Stay mounted through the exit so the sheet can slide away first.
  const [mounted, setMounted] = useState(visible);
  const offset = useSharedValue(visible ? 0 : windowHeight);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wasVisible = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    // Act on open/close transitions only (a rotation must not replay the entrance).
    const opening = visible && !wasVisible.current;
    const closing = !visible && wasVisible.current;
    wasVisible.current = visible;
    if (!opening && !closing) return;
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    if (opening) {
      setMounted(true);
      if (reducedMotion) {
        offset.value = 0;
      } else {
        offset.value = windowHeight;
        offset.value = withSpring(0, springConfig("sheet"));
      }
      playHaptic("sheetOpen");
      return;
    }
    if (reducedMotion) {
      offset.value = windowHeight;
      setMounted(false);
      return;
    }
    offset.value = withTiming(windowHeight, timingConfig(motion.duration.base, "in"));
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      setMounted(false);
    }, motion.duration.base);
  }, [offset, reducedMotion, visible, windowHeight]);

  useEffect(
    () => () => {
      if (closeTimer.current) clearTimeout(closeTimer.current);
    },
    [],
  );

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, gesture) =>
          gesture.dy > 4 && Math.abs(gesture.dy) > Math.abs(gesture.dx),
        onPanResponderMove: (_event, gesture) => {
          offset.value = Math.max(0, gesture.dy);
        },
        onPanResponderRelease: (_event, gesture) => {
          if (gesture.dy > DISMISS_DISTANCE || gesture.vy > DISMISS_VELOCITY) {
            onCloseRef.current();
            return;
          }
          offset.value = reducedMotion ? 0 : withSpring(0, springConfig("sheet"));
        },
        onPanResponderTerminate: () => {
          offset.value = reducedMotion ? 0 : withSpring(0, springConfig("sheet"));
        },
      }),
    [offset, reducedMotion],
  );

  const sheetStyle = useAnimatedStyle(
    () => ({ transform: [{ translateY: offset.value }] }),
    Platform.OS === "web" ? [] : undefined,
  );

  if (!mounted) return null;

  const heading = title ?? tc("Sort by");

  return (
    <Modal
      animationType="none"
      onRequestClose={onClose}
      statusBarTranslucent
      transparent
      visible
    >
      <View style={styles.root}>
        <Pressable
          accessibilityLabel={tc("Close")}
          accessibilityRole="button"
          onPress={onClose}
          style={[styles.scrim, { backgroundColor: surfaces.scrim }]}
          testID={`${testID}-scrim`}
        />
        <Animated.View
          {...({ role: "dialog" } as const)}
          accessibilityLabel={heading}
          accessibilityViewIsModal
          style={[
            styles.sheet,
            {
              backgroundColor: colors.card,
              borderColor: surfaces.borderSubtle,
              borderWidth: colors.isDark ? 1 : 0,
              paddingBottom: insets.bottom + v2Space.md,
            },
            sheetStyle,
          ]}
          testID={testID}
          {...panResponder.panHandlers}
        >
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.grabber, { backgroundColor: colors.border }]}
          />
          <Text
            accessibilityRole="header"
            style={[styles.title, { color: surfaces.inkStrong }]}
          >
            {heading}
          </Text>
          <View accessibilityRole="radiogroup" style={styles.options}>
            {options.map((option) => {
              const checked = option.value === value;
              return (
                <Pressable
                  accessibilityLabel={option.label}
                  accessibilityRole="radio"
                  accessibilityState={{ checked, selected: checked }}
                  // react-native-web reads the checked state from aria-checked.
                  {...(Platform.OS === "web" ? ({ "aria-checked": checked } as const) : null)}
                  key={option.value}
                  onPress={() => {
                    if (!checked) {
                      playHaptic("segmentChange");
                      onSelect(option.value);
                    }
                    onClose();
                  }}
                  style={styles.row}
                  testID={`${testID}-option-${option.value}`}
                >
                  <Text
                    numberOfLines={2}
                    style={[styles.rowLabel, { color: colors.ink }]}
                  >
                    {option.label}
                  </Text>
                  <View
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                    style={[
                      styles.radio,
                      // muted, not border: an unchecked ring must clear 3:1 (WCAG 1.4.11).
                      { borderColor: checked ? colors.primary : colors.muted },
                    ]}
                    testID={`${testID}-radio-${option.value}`}
                  >
                    {checked ? (
                      <View style={[styles.radioDot, { backgroundColor: colors.primary }]} />
                    ) : null}
                  </View>
                </Pressable>
              );
            })}
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: "flex-end",
  },
  scrim: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  sheet: {
    alignSelf: "center",
    width: "100%",
    maxWidth: 640,
    paddingTop: v2Space.xs,
    paddingHorizontal: v2Space.gutter,
    borderTopLeftRadius: v2Shape.sheet,
    borderTopRightRadius: v2Shape.sheet,
  },
  grabber: {
    alignSelf: "center",
    width: 36,
    height: 4,
    borderRadius: v2Shape.pill,
    marginBottom: v2Space.md,
  },
  title: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: "700",
    marginBottom: v2Space.xs,
  },
  options: {
    gap: 0,
  },
  row: {
    minHeight: ROW_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: v2Space.sm,
  },
  rowLabel: {
    flex: 1,
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "500",
  },
  radio: {
    width: RADIO,
    height: RADIO,
    borderRadius: RADIO / 2,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  radioDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
});
