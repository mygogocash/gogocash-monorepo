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
 */
import { createElement, type ReactNode } from "react";

export const Platform = {
  OS: "ios" as string,
  select: <T,>(o: Record<string, T>) => o.ios ?? o.default,
};

export const StyleSheet = { create: <T,>(styles: T): T => styles };

type Props = Record<string, unknown> & { children?: ReactNode };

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
      children,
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
    ((item: unknown, i: number) => string) | undefined;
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
