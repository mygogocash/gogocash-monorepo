import { createElement, forwardRef, useRef, type ComponentType } from "react";
import { ScrollView, Text, View, type ViewStyle } from "react-native";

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

type AnimationCallback = (finished?: boolean) => void;

let heldCallbacks: AnimationCallback[] | null = null;

/** An animation's "finished" callback: at once, or queued while a test holds them. */
function finish(callback?: AnimationCallback) {
  if (!callback) return;
  if (heldCallbacks) heldCallbacks.push(callback);
  else callback(true);
}

/**
 * Test-only: keep animations "running" by queueing their finished callbacks
 * until the returned flush runs, so a test can see the steps in between (a
 * sheet still on screen while it slides out). The flush runs them in order.
 */
export function holdAnimationCallbacks(): () => void {
  heldCallbacks = [];
  return () => {
    const queued = heldCallbacks ?? [];
    heldCallbacks = null;
    for (const callback of queued) callback(true);
  };
}

/**
 * Test-only: forget a hold that a test never flushed (it failed first), so
 * the next test's animations finish at once again. The render setup runs this
 * after every test.
 */
export function resetAnimationCallbacksForTests(): void {
  heldCallbacks = null;
}

/** Animation collapses to its end value: tests assert states, not tweens. */
export function withTiming<T>(toValue: T, _config?: unknown, callback?: AnimationCallback): T {
  finish(callback);
  return toValue;
}

/** Springs settle instantly here, for the same reason `withTiming` does. */
export function withSpring<T>(toValue: T, _config?: unknown, callback?: AnimationCallback): T {
  finish(callback);
  return toValue;
}

/** A stagger is a delay plus a value; only the value is observable in a test. */
export function withDelay<T>(_delay: number, animation: T): T {
  return animation;
}

/**
 * `useSharedValue` is a plain box, matching `makeMutable`, and the same box on
 * every render, as in Reanimated. A fresh box per render (as this stub once
 * did) reset every shared value on re-render, so a test could never see an
 * animated style move: a pressed control read as unpressed (review, 2026-10-23).
 */
export function useSharedValue<T>(initial: T): SharedValue<T> {
  const box = useRef<SharedValue<T> | null>(null);
  if (box.current === null) box.current = { value: initial };
  return box.current;
}

export const Easing = {
  bezier:
    (_x1: number, _y1: number, _x2: number, _y2: number) =>
    (t: number): number =>
      t,
};

/** Enum values only matter as opaque tokens in tests. */
export const ReduceMotion = {
  System: "system",
  Always: "always",
  Never: "never",
} as const;

export const Extrapolation = {
  CLAMP: "clamp",
  EXTEND: "extend",
  IDENTITY: "identity",
} as const;

/** Loops and sequences settle to their final value, like withTiming. */
export function withRepeat<T>(animation: T, ..._rest: unknown[]): T {
  return animation;
}

export function withSequence<T>(...animations: T[]): T {
  return animations[animations.length - 1];
}

export function cancelAnimation(_value: unknown): void {}

/** The handler runs synchronously with the event payload, as on the JS path. */
export function useAnimatedScrollHandler(
  handlers:
    | ((event: unknown) => void)
    | { onScroll?: (event: unknown) => void },
): (event: { nativeEvent?: unknown }) => void {
  const onScroll =
    typeof handlers === "function" ? handlers : handlers.onScroll;
  return (event) => onScroll?.(event?.nativeEvent ?? event);
}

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

/** A colour lands on its nearest stop: tests assert end states, not tweens. */
export function interpolateColor(value: number, input: readonly number[], output: readonly string[]): string {
  let nearest = 0;
  for (let i = 1; i < input.length; i += 1) {
    if (Math.abs(value - input[i]) < Math.abs(value - input[nearest])) nearest = i;
  }
  return output[nearest];
}

/** Animated props are their initial values, the same semantics as useAnimatedStyle. */
export function useAnimatedProps<T>(factory: () => T, _dependencies?: readonly unknown[]): T {
  return factory();
}

/**
 * The component itself: an animated style is applied once, as useAnimatedStyle's
 * initial style. `animatedProps` (an SVG arc's dash offset, say) is spread onto
 * the component as the real library does, so a test sees the drawn value rather
 * than an unknown `animatedProps` attribute.
 */
export function createAnimatedComponent<T>(component: T): T {
  const Inner = component as unknown as ComponentType<Record<string, unknown>>;
  const Animated = forwardRef<unknown, Record<string, unknown>>(function Animated({ animatedProps, ...props }, ref) {
    return createElement(Inner, { ...props, ...(animatedProps as Record<string, unknown> | undefined), ref });
  });
  return Animated as unknown as T;
}

const Reanimated = { ScrollView, Text, View, createAnimatedComponent };

export default Reanimated;
