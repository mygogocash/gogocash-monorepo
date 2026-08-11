import { useRef, type ComponentProps, type ComponentType } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";

import {
  control,
  radii,
  space,
  type as typeScale,
  useTheme,
  useThemedStyles,
  type AdminTheme,
  type ThemePreference,
} from "@admin/theme";

/**
 * The appearance control: System / Day / Night.
 *
 * Everything behind this already shipped — `ThemeProvider` exposes `preference`
 * and `setPreference`, and `themePreferenceStore` persists the choice to
 * SecureStore on native and localStorage on web. Until now there was no way for
 * an operator to reach any of it, so the app silently followed the OS with no
 * override. This is that control and nothing more.
 *
 * WHY ARIA-STYLE PROPS, AGAINST HOUSE STYLE. Every other screen here uses
 * `accessibilityRole` / `accessibilityState`, which is the React Native idiom and
 * is correct on iOS and Android. It is NOT correct on web:
 * react-native-web@0.21 reads `accessibilityState` only in the legacy
 * `TouchableWithoutFeedback` and in `isDisabled` — `Pressable` and `View` ignore
 * it, so `accessibilityState={{ checked }}` emits no `aria-checked` and a screen
 * reader would hear three options with no indication of which is active.
 * React Native 0.86 accepts `role` and `aria-checked` itself
 * (`ViewAccessibility.d.ts` — `'aria-checked'?: boolean | 'mixed'`, `role?: Role`),
 * so the ARIA spelling is the only one correct on both platforms. It also needs no
 * test-stub change: the stub strips `accessibilityState` and forwards DOM-valid
 * props untouched.
 *
 * SELECTION IS NOT SIGNALLED BY COLOUR ALONE (WCAG 1.4.1). The chosen option
 * carries a tick, a heavier label and an accent fill — three channels, so it still
 * reads under a colour-vision deficiency or in a monochrome screenshot. Each option
 * is `flex: 1`, so adding the tick cannot shift the controls; only the label
 * recentres inside a box whose geometry is fixed.
 */

/**
 * Labels are a `Record<ThemePreference, …>` on purpose: adding a fourth
 * preference to `@gogocash/brand-shell` then fails typecheck here instead of
 * silently rendering a picker that cannot reach the new value.
 */
const OPTION_LABELS: Record<ThemePreference, string> = {
  system: "System",
  light: "Day",
  dark: "Night",
};

const OPTION_ORDER: readonly ThemePreference[] = ["system", "light", "dark"];

/** What "System" is currently following, in the same words as the options. */
const RESOLVED_LABELS = { light: "Day", dark: "Night" } as const;

/**
 * `onKeyDown` is a react-native-web extension; React Native's `PressableProps`
 * has no such prop, so the component is widened once here rather than casting at
 * the call site. The handler is only attached on web — passing it to a native
 * `View` would be a silently ignored prop at best.
 */
type WebKeyEvent = { key: string; preventDefault: () => void };
const KeyboardPressable = Pressable as unknown as ComponentType<
  ComponentProps<typeof Pressable> & { onKeyDown?: (event: WebKeyEvent) => void }
>;

/** A node we can move focus to. Native `View` exposes no cross-platform `focus()`. */
type FocusableNode = { focus?: () => void };

export function ThemePicker() {
  const { preference, resolved, setPreference } = useTheme();
  const styles = useThemedStyles(createThemePickerStyles);
  const optionRefs = useRef<Partial<Record<ThemePreference, FocusableNode>>>({});

  /**
   * Arrow keys select AND move focus in one step, which is what the WAI-ARIA
   * radio-group pattern specifies — the group is one tab stop, and arrows move
   * within it.
   *
   * Both halves of this are required together. Roving `tabIndex` alone would make
   * the two unselected options unreachable: Tab skips `tabIndex={-1}` and, without
   * this handler, arrows do nothing — measured, react-native-web's press responder
   * only treats Enter (and Space on genuinely button-ish elements) as activation,
   * so on a `div[role="radio"]` Space and every arrow key are inert. Shipping one
   * without the other would turn a working control into an unusable one.
   */
  const selectAndFocus = (next: ThemePreference) => {
    setPreference(next);
    if (Platform.OS === "web") optionRefs.current[next]?.focus?.();
  };

  const step = (from: ThemePreference, delta: number) => {
    const index = OPTION_ORDER.indexOf(from);
    const wrapped =
      (index + delta + OPTION_ORDER.length) % OPTION_ORDER.length;
    selectAndFocus(OPTION_ORDER[wrapped]);
  };

  const handleKeyDown = (option: ThemePreference) => (event: WebKeyEvent) => {
    switch (event.key) {
      case "ArrowRight":
      case "ArrowDown":
        event.preventDefault();
        return step(option, 1);
      case "ArrowLeft":
      case "ArrowUp":
        event.preventDefault();
        return step(option, -1);
      case "Home":
        event.preventDefault();
        return selectAndFocus(OPTION_ORDER[0]);
      case "End":
        event.preventDefault();
        return selectAndFocus(OPTION_ORDER[OPTION_ORDER.length - 1]);
      case " ":
      case "Spacebar":
        // Enter already activates via the press responder; Space does not, and it
        // is the key the ARIA pattern tells users to press.
        event.preventDefault();
        return setPreference(option);
      default:
        return undefined;
    }
  };

  return (
    <View style={styles.section}>
      <Text style={styles.label}>Appearance</Text>

      <View aria-label="Appearance" role="radiogroup" style={styles.row}>
        {OPTION_ORDER.map((option) => {
          const isSelected = option === preference;
          return (
            <KeyboardPressable
              aria-checked={isSelected}
              aria-label={OPTION_LABELS[option]}
              key={option}
              onPress={() => setPreference(option)}
              ref={(node: FocusableNode | null) => {
                if (node) optionRefs.current[option] = node;
                else delete optionRefs.current[option];
              }}
              role="radio"
              style={isSelected ? styles.optionSelected : styles.option}
              // One tab stop for the whole group, per the ARIA pattern. Paired with
              // the arrow handling above, never shipped without it.
              tabIndex={isSelected ? 0 : -1}
              {...(Platform.OS === "web"
                ? { onKeyDown: handleKeyDown(option) }
                : null)}
            >
              {isSelected ? <Text style={styles.tick}>✓</Text> : null}
              <Text
                style={
                  isSelected ? styles.optionTextSelected : styles.optionText
                }
              >
                {OPTION_LABELS[option]}
              </Text>
            </KeyboardPressable>
          );
        })}
      </View>

      <Text style={styles.hint}>
        {preference === "system"
          ? `Following your device, which is currently set to ${RESOLVED_LABELS[resolved]}.`
          : "Saved on this device. Your device setting is ignored."}
      </Text>
    </View>
  );
}

/**
 * Exported for the 44pt assertion only.
 *
 * The test stub strips `style` rather than emitting it as a DOM attribute, and
 * happy-dom computes no layout, so there is no way to measure the rendered target
 * in a unit test. Asserting the style objects directly is the honest substitute:
 * it proves BOTH the selected and unselected branches carry the touch target, which
 * is the specific mistake this app has already shipped twice.
 */
export function createThemePickerStyles(t: AdminTheme) {
  // One shared base so a change to the touch target cannot land on only one of the
  // two states. The bug this app has already shipped twice is a 44pt rule that
  // applied to the wrapper instead of the thing you actually tap.
  const optionBase = {
    alignItems: "center" as const,
    borderRadius: radii.control,
    borderWidth: control.hairline,
    flex: 1,
    // Pinned, not inherited. React Native defaults to `column` and CSS to `row`,
    // so an unset direction centres vertically on native and horizontally on web.
    flexDirection: "row" as const,
    gap: space.xs,
    justifyContent: "center" as const,
    minHeight: control.minTouch,
    paddingHorizontal: space.sm,
  };

  return StyleSheet.create({
    section: { gap: space.xs, marginTop: space.lg },
    label: { ...typeScale.label, color: t.colors.inkMuted },
    row: {
      // Left-aligned and bounded, not stretched. With three `flex: 1` options and
      // no cap, each one measured 464px wide at 1440 — a 464px "Day" button. Eight
      // touch targets is about the width a segmented control wants; expressed
      // against `minTouch` so it tracks the touch target rather than drifting from
      // it. Below ~352pt of available width this never binds, so mobile is
      // unaffected and the options stay ~109pt there.
      alignSelf: "flex-start",
      flexDirection: "row",
      gap: space.sm,
      maxWidth: control.minTouch * 8,
      width: "100%",
    },
    option: {
      ...optionBase,
      backgroundColor: t.colors.field,
      borderColor: t.colors.controlBorder,
    },
    optionSelected: {
      ...optionBase,
      backgroundColor: t.colors.accentContainer,
      // `accentText`, not `accentContainerBorder`. The container border is a 28%
      // mint that renders FAINTER than the unselected options' `controlBorder`
      // (4.76:1), which inverts the hierarchy — the active control ends up with the
      // weakest boundary on screen. `accentText` is the accent at text strength in
      // both palettes (5.13:1 day, 8.53:1 night), so the chosen option reads as the
      // strongest and satisfies WCAG 1.4.11 for the state boundary.
      borderColor: t.colors.accentText,
    },
    optionText: { ...typeScale.body, color: t.colors.ink },
    optionTextSelected: { ...typeScale.bodyStrong, color: t.colors.accentText },
    tick: { ...typeScale.bodyStrong, color: t.colors.accentText },
    hint: { ...typeScale.caption, color: t.colors.inkSubtle },
  });
}
