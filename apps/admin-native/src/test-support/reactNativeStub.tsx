/**
 * Minimal react-native stub for the node/happy-dom test environments.
 *
 * react-native ships Flow-typed source vitest's parser cannot read, so the real
 * package can never be imported here. This maps the handful of primitives the
 * admin screens use onto plain DOM elements, which is enough to assert rendered
 * TEXT and press behaviour — the things worth testing — without pretending to
 * verify native layout, which only a device can.
 *
 * Platform.OS defaults to "ios" so the DEFAULT path under test is the native
 * one; web is the exceptional case and is asserted explicitly where it matters.
 *
 * WHAT IS DELIBERATELY ABSENT: `Modal`, `Animated`, `Switch`, `Dimensions`.
 * Nothing renders them — the bottom sheet is an in-tree positioned View, the
 * toggle is built from Views inside a Pressable, and the hook is the supported
 * dimensions API. Stubbing a primitive nothing uses invites someone to render it
 * untested, and faked `Animated` semantics are where stubs rot. Motion is
 * covered by a separate render config aliasing to react-native-web instead.
 */
import { createElement, type ReactNode } from "react";

export const Platform = {
  OS: "ios" as string,
  // `native` sits between `ios` and `default` so Platform.select({web, native})
  // resolves under test the way it does on device.
  select: <T,>(o: Record<string, T>) => o.ios ?? o.native ?? o.default,
};

export const StyleSheet = {
  create: <T,>(styles: T): T => styles,
  hairlineWidth: 1,
  /** Shallow-merges an array style, which is how composed styles are asserted. */
  flatten: (style: unknown): Record<string, unknown> =>
    Object.assign(
      {},
      ...(Array.isArray(style)
        ? style.flat(Number.POSITIVE_INFINITY)
        : [style]
      ).filter(Boolean),
    ),
};

// ── environment the theme layer reads ───────────────────────────────────────
//
// Defaults are chosen so every pre-existing test renders EXACTLY as before:
//   colorScheme null      → resolveTheme("system", null) === "light"
//   390x844 (iPhone 14)   → classifyDevice(...) === "mobile"

let colorScheme: "light" | "dark" | null = null;
let windowDimensions = { width: 390, height: 844, scale: 1, fontScale: 1 };
let reduceMotion = false;

export const useColorScheme = () => colorScheme;
export const useWindowDimensions = () => windowDimensions;

export const AccessibilityInfo = {
  isReduceMotionEnabled: () => Promise.resolve(reduceMotion),
  addEventListener: () => ({ remove: () => {} }),
};

/** Test-only. */
export const __setColorScheme = (next: "light" | "dark" | null) => {
  colorScheme = next;
};
/** Test-only. */
export const __setWindowDimensions = (next: {
  width: number;
  height: number;
}) => {
  windowDimensions = { ...windowDimensions, ...next };
};
/** Test-only. */
export const __setReduceMotion = (next: boolean) => {
  reduceMotion = next;
};

/**
 * Test-only. Wired into the global `afterEach` in vitest.setup.ts.
 *
 * Vitest isolates per FILE, not per test — without this, a test that switches to
 * dark leaks into the next test in the same file.
 */
export const __resetTestEnvironment = () => {
  colorScheme = null;
  windowDimensions = { width: 390, height: 844, scale: 1, fontScale: 1 };
  reduceMotion = false;
  Platform.OS = "ios";
};

type Props = Record<string, unknown> & { children?: ReactNode };

type PressableState = {
  pressed: boolean;
  hovered: boolean;
  focused: boolean;
};

/**
 * Pressed-state styling passes a function child. The resting state is what a
 * render test should assert, so all three flags are false.
 */
function resolveChildren(children: unknown): ReactNode {
  if (typeof children === "function") {
    return (children as (s: PressableState) => ReactNode)({
      pressed: false,
      hovered: false,
      focused: false,
    });
  }
  return children as ReactNode;
}

const host =
  (tag: string) =>
  ({
    children,
    accessibilityLabel,
    accessibilityRole,
    testID,
    ...rest
  }: Props) =>
    createElement(
      tag,
      {
        "aria-label": accessibilityLabel as string | undefined,
        role: accessibilityRole as string | undefined,
        // Maestro selects by testID on device. Mapping it to data-testid keeps
        // React from warning about an unknown DOM attribute, and lets a unit
        // test assert the id a flow depends on actually renders.
        "data-testid": testID as string | undefined,
        ...stripNativeOnlyProps(rest),
      },
      resolveChildren(children),
    );

/** Drop RN-only props so React does not warn about unknown DOM attributes. */
function stripNativeOnlyProps(props: Props): Props {
  const {
    style: _style,
    onPress,
    accessibilityState: _state,
    secureTextEntry: _secure,
    autoCapitalize: _caps,
    autoComplete: _complete,
    inputMode: _mode,
    editable: _editable,
    onChangeText: _onChangeText,
    // Touch and layout props. `contentContainerStyle` is not speculative — it is
    // passed at 7 live sites today and currently reaches the DOM as an unknown
    // attribute, so this closes a pre-existing warning.
    contentContainerStyle: _contentContainerStyle,
    hitSlop: _hitSlop,
    pressRetentionOffset: _pressRetentionOffset,
    android_ripple: _ripple,
    pointerEvents: _pointerEvents,
    horizontal: _horizontal,
    pagingEnabled: _pagingEnabled,
    snapToInterval: _snapToInterval,
    snapToAlignment: _snapToAlignment,
    decelerationRate: _decelerationRate,
    showsHorizontalScrollIndicator: _showsHorizontal,
    showsVerticalScrollIndicator: _showsVertical,
    keyboardShouldPersistTaps: _persistTaps,
    keyboardDismissMode: _dismissMode,
    stickyHeaderIndices: _stickyHeaderIndices,
    refreshControl: _refreshControl,
    // Text props.
    numberOfLines: _numberOfLines,
    ellipsizeMode: _ellipsizeMode,
    selectable: _selectable,
    allowFontScaling: _allowFontScaling,
    maxFontSizeMultiplier: _maxFontSizeMultiplier,
    adjustsFontSizeToFit: _adjustsFontSizeToFit,
    placeholderTextColor: _placeholderTextColor,
    keyboardType: _keyboardType,
    returnKeyType: _returnKeyType,
    multiline: _multiline,
    underlineColorAndroid: _underlineColorAndroid,
    // Accessibility props with no DOM equivalent.
    accessibilityHint: _accessibilityHint,
    accessibilityValue: _accessibilityValue,
    accessibilityViewIsModal: _accessibilityViewIsModal,
    importantForAccessibility: _importantForAccessibility,
    ...rest
  } = props;
  return onPress ? { ...rest, onClick: onPress } : rest;
}

export const View = host("div");
export const ScrollView = host("div");
export const Text = host("span");
export const Pressable = host("button");
export const ActivityIndicator = ({ accessibilityLabel }: Props) =>
  createElement("div", {
    "aria-label": accessibilityLabel as string | undefined,
  });

export const TextInput = ({
  accessibilityLabel,
  testID,
  value,
  onChangeText,
}: Props) =>
  createElement("input", {
    "aria-label": accessibilityLabel as string | undefined,
    "data-testid": testID as string | undefined,
    value: value as string | undefined,
    onChange: (e: { target: { value: string } }) =>
      (onChangeText as ((v: string) => void) | undefined)?.(e.target.value),
  });

export function FlatList({
  data,
  renderItem,
  keyExtractor,
  ListEmptyComponent,
}: Props) {
  const rows = (data ?? []) as unknown[];
  if (rows.length === 0) return (ListEmptyComponent ?? null) as ReactNode;
  const render = renderItem as (a: { item: unknown }) => ReactNode;
  const key = keyExtractor as
    | ((item: unknown, i: number) => string)
    | undefined;
  return createElement(
    "div",
    null,
    rows.map((item, i) =>
      createElement(
        "div",
        { key: key ? key(item, i) : String(i) },
        render({ item }),
      ),
    ),
  );
}
