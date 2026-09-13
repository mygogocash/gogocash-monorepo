import { Text, View, type ViewStyle } from "react-native";

/*
 * Test double for react-native-reanimated, same pattern as flashListStub: the
 * real package (and its official mock) is externalized in the node env, so its
 * internal `import "react-native"` bypasses the react-native-web alias and
 * hits the Flow-typed package. This stub provides exactly the surface the app
 * uses — shared values as plain boxes, withTiming as an immediate assignment,
 * useAnimatedStyle as the initial style — which is also precisely the official
 * mock's semantics, minus its unresolvable import.
 */
export type SharedValue<T> = { value: T };

export function makeMutable<T>(initial: T): SharedValue<T> {
  return { value: initial };
}

/** Animation collapses to its end value: tests assert states, not tweens. */
export function withTiming<T>(toValue: T, _config?: unknown): T {
  return toValue;
}

/** Springs settle instantly here, for the same reason `withTiming` does. */
export function withSpring<T>(toValue: T, _config?: unknown): T {
  return toValue;
}

/** A stagger is a delay plus a value; only the value is observable in a test. */
export function withDelay<T>(_delay: number, animation: T): T {
  return animation;
}

/**
 * `useSharedValue` is a plain box, matching `makeMutable`. Kept as its own
 * export because components import the hook, not the factory.
 */
export function useSharedValue<T>(initial: T): SharedValue<T> {
  return { value: initial };
}

export const Easing = {
  bezier:
    (_x1: number, _y1: number, _x2: number, _y2: number) =>
    (t: number): number =>
      t,
};

export function interpolate(
  value: number,
  inputRange: readonly number[],
  outputRange: readonly number[],
): number {
  const clamped = Math.min(
    Math.max(value, inputRange[0]),
    inputRange[inputRange.length - 1],
  );
  for (let index = 1; index < inputRange.length; index += 1) {
    if (clamped <= inputRange[index]) {
      const spanIn = inputRange[index] - inputRange[index - 1];
      const spanOut = outputRange[index] - outputRange[index - 1];
      const progress =
        spanIn === 0 ? 0 : (clamped - inputRange[index - 1]) / spanIn;
      return outputRange[index - 1] + progress * spanOut;
    }
  }
  return outputRange[outputRange.length - 1];
}

export function useAnimatedStyle(
  factory: () => ViewStyle,
  _dependencies?: readonly unknown[],
): ViewStyle {
  return factory();
}

const Reanimated = { Text, View };

export default Reanimated;
