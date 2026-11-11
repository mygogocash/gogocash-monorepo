import { useEffect, useRef, useState, type RefObject } from "react";
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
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

import { webAuthPage } from "@mobile/design/webDesignParity";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { Text } from "@mobile/theme/AppText";
import { elevationCss } from "@mobile/theme/elevation";
import { Check } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { springConfig, timingConfig } from "@mobile/theme/reanimatedMotion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import { AuthDecorative } from "./authV2Parts";

/*
 * Country picker as a bottom sheet (modelled on the v2 SortSheet: radius 24
 * at the top, a 36x4 grabber, 52dp rows). Motion: spring.sheet in, a quick
 * timing out; Reduce Motion snaps both. Android back (onRequestClose) and a
 * tap on the scrim close it. Haptics (#6058): a row that changes the choice
 * ticks `segmentChange` like every other picker. This sheet was silent before,
 * so that the sign-in flow kept its own haptics as the only ones. Opening and
 * closing the sheet stay silent.
 *
 * `panelRef` is the screen's existing country-menu ref. On web the screen
 * closes the menu on any pointerdown outside that node (and on Escape), so
 * the ref sits on the panel: a tap inside the sheet is "inside".
 *
 * Choosing a country is the screen's existing handler; the sheet only reports
 * which row was pressed.
 */

const ROW_HEIGHT = 52;
const MAX_WIDTH = 640;

export type AuthV2Country = (typeof webAuthPage.countries)[number];

export type AuthCountrySheetV2Props = {
  visible: boolean;
  countries: readonly AuthV2Country[];
  selectedCode: string;
  onSelect(c: AuthV2Country): void;
  onClose(): void;
  panelRef?: RefObject<View | null>;
  disabled: boolean;
};

export function AuthCountrySheetV2({
  visible,
  countries,
  selectedCode,
  onSelect,
  onClose,
  panelRef,
  disabled,
}: AuthCountrySheetV2Props) {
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

  const sheetStyle = useAnimatedStyle(
    () => ({ transform: [{ translateY: offset.value }] }),
    Platform.OS === "web" ? [] : undefined,
  );

  if (!mounted) return null;

  const heading = tc(webAuthPage.selectCountryLabel);

  return (
    <Modal
      animationType="none"
      onRequestClose={() => onClose()}
      statusBarTranslucent
      transparent
      visible
    >
      <View style={styles.root}>
        <Pressable
          accessibilityLabel={tc("Close")}
          accessibilityRole="button"
          onPress={() => onClose()}
          style={[styles.scrim, { backgroundColor: surfaces.scrim }]}
          testID="auth-v2-country-sheet-scrim"
        />
        <Animated.View style={[styles.sheetPosition, sheetStyle]}>
          <View
            {...({ role: "dialog" } as const)}
            accessibilityLabel={heading}
            accessibilityViewIsModal
            ref={panelRef}
            style={[
              styles.panel,
              {
                backgroundColor: colors.card,
                borderColor: surfaces.borderSubtle,
                borderWidth: colors.isDark ? 1 : 0,
                boxShadow: colors.isDark ? "none" : elevationCss(colors, "floating"),
                maxHeight: Math.round(windowHeight * 0.8),
                paddingBottom: insets.bottom + v2Space.md,
              },
            ]}
            testID="auth-v2-country-sheet"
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
            <ScrollView bounces={false} showsVerticalScrollIndicator={false}>
              {/* One choice from a set, like the v2 SortSheet: a radio group. */}
              <View accessibilityLabel={heading} accessibilityRole="radiogroup">
                {countries.map((country) => {
                  const selected = country.code === selectedCode;
                  return (
                    <Pressable
                      accessibilityLabel={`${country.label} ${country.dialCode}`}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: selected, disabled, selected }}
                      // react-native-web reads the checked state from aria-checked.
                      {...(Platform.OS === "web" ? ({ "aria-checked": selected } as const) : null)}
                      disabled={disabled}
                      key={country.code}
                      onPress={() => {
                        // Only a real change ticks: the country already in use changes nothing.
                        if (!selected) playHaptic("segmentChange");
                        onSelect(country);
                      }}
                      style={[styles.row, disabled ? styles.dimmed : null]}
                      testID={`auth-v2-country-option-${country.code}`}
                    >
                      <AuthDecorative>
                        <Text style={styles.flag}>{country.flag}</Text>
                      </AuthDecorative>
                      <Text numberOfLines={1} style={[styles.label, { color: colors.ink }]}>
                        {country.label}
                      </Text>
                      <Text style={[styles.dial, { color: colors.muted }]}>
                        {country.dialCode}
                      </Text>
                      <View style={styles.checkSlot}>
                        {selected ? (
                          <AuthDecorative>
                            <Check color={colors.accentSoft} size={18} weight="bold" />
                          </AuthDecorative>
                        ) : null}
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            </ScrollView>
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
  sheetPosition: {
    alignSelf: "center",
    maxWidth: MAX_WIDTH,
    width: "100%",
  },
  panel: {
    borderTopLeftRadius: v2Shape.sheet,
    borderTopRightRadius: v2Shape.sheet,
    paddingHorizontal: v2Space.gutter,
    paddingTop: v2Space.xs,
  },
  grabber: {
    alignSelf: "center",
    borderRadius: v2Shape.pill,
    height: 4,
    marginBottom: v2Space.md,
    width: 36,
  },
  title: {
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "700",
    marginBottom: v2Space.xs,
  },
  row: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.sm,
    minHeight: ROW_HEIGHT,
  },
  flag: {
    fontSize: 17,
    lineHeight: 24,
  },
  label: {
    flex: 1,
    fontSize: 15,
    lineHeight: 22,
  },
  dial: {
    fontSize: 15,
    lineHeight: 22,
  },
  checkSlot: {
    alignItems: "center",
    height: 24,
    justifyContent: "center",
    width: 24,
  },
  dimmed: {
    opacity: 0.5,
  },
});
