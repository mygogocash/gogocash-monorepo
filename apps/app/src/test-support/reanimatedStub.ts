import { useState } from "react";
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
  linear: (t: number): number => t,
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

/*
 * Reanimated's `useReducedMotion` is SYNCHRONOUS (read once at app start), unlike
 * the app's async `src/hooks/useReducedMotion`. The launch overlay relies on
 * that, so the stub keeps it synchronous and lets a test choose the answer.
 */
let reducedMotionForTests = false;

export function setReducedMotionForTests(value: boolean): void {
  reducedMotionForTests = value;
}

export function useReducedMotion(): boolean {
  return reducedMotionForTests;
}

/** No UI thread in a test: the callback never runs; the handle is inert. */
export function useFrameCallback(
  _callback: (frameInfo: {
    timestamp: number;
    timeSincePreviousFrame: number | null;
    timeSinceFirstFrame: number;
  }) => void,
  _autostart = true,
): { setActive: (active: boolean) => void; isActive: boolean; callbackId: number } {
  return { setActive: () => {}, isActive: false, callbackId: -1 };
}

export function runOnJS<A extends unknown[], R>(
  fn: (...args: A) => R,
): (...args: A) => R {
  return fn;
}

export function useDerivedValue<T>(factory: () => T): SharedValue<T> {
  return { value: factory() };
}

export function useAnimatedReaction(): void {}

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

export function createAnimatedComponent<T>(component: T): T {
  return component;
}

/**
 * A callable ref with `.current`, like the real animated ref. `observe` hands
 * the observer no tag: nothing is listening on the UI thread in a test.
 */
export function useAnimatedRef<T>() {
  const [ref] = useState(() => {
    const created = Object.assign(
      (node?: T | null) => {
        if (node) created.current = node;
        return null;
      },
      {
        current: null as T | null,
        observe: (_observer: (tag: number | null) => unknown) => () => {},
      },
    );
    return created;
  });
  return ref;
}

/** Scroll offset rests at the top: tests assert states, not scroll frames. */
export function useScrollOffset(
  _animatedRef?: unknown,
  providedOffset?: SharedValue<number>,
): SharedValue<number> {
  return providedOffset ?? { value: 0 };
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

const Reanimated = { ScrollView, Text, View, createAnimatedComponent };

export default Reanimated;
