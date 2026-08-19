import { Animated, type EasingFunction } from "react-native";

import { motion } from "@mobile/theme/motion";

type CompositorTimingConfig = {
  toValue: number;
  duration?: number;
  easing?: EasingFunction;
  useNativeDriver?: boolean;
};

function createCompositorTiming(
  value: Animated.Value,
  config: CompositorTimingConfig
): Animated.CompositeAnimation {
  return Animated.timing(value, {
    duration: config.duration ?? motion.duration.base,
    easing: config.easing ?? motion.easing.out,
    toValue: config.toValue,
    useNativeDriver: config.useNativeDriver ?? motion.useNativeDriver,
  });
}

/** Opacity-only animation — compositor-safe on web and native. */
export function runOpacityTiming(
  value: Animated.Value,
  config: CompositorTimingConfig
): Animated.CompositeAnimation {
  return createCompositorTiming(value, config);
}

/** Transform-driven animation (translate/scale/rotate) — compositor-safe. */
export function runTransformTiming(
  value: Animated.Value,
  config: CompositorTimingConfig
): Animated.CompositeAnimation {
  return createCompositorTiming(value, config);
}

/**
 * Height is the one allowed layout property for house accordions. Native
 * driver cannot animate layout, so this always stays on the JS driver.
 */
export function runLayoutTiming(
  value: Animated.Value,
  config: Omit<CompositorTimingConfig, "useNativeDriver">
): Animated.CompositeAnimation {
  return createCompositorTiming(value, {
    ...config,
    useNativeDriver: false,
  });
}

/** Slide offset (px) for accordion hide/open — compositor `translateY`. */
export const ACCORDION_SLIDE_PX = 8;

type AccordionMotionConfig = {
  height: Animated.Value;
  opacity: Animated.Value;
  translateY: Animated.Value;
  open: boolean;
  measuredHeight: number;
  duration?: number;
};

/**
 * One interruptible accordion flight: height + fade + slide, all on the JS
 * driver so they stay in lockstep (height cannot use the native driver).
 */
export function runAccordionMotion({
  height,
  opacity,
  translateY,
  open,
  measuredHeight,
  duration = motion.duration.accordionExpand,
}: AccordionMotionConfig): Animated.CompositeAnimation {
  const easing = open ? motion.easing.out : motion.easing.in;
  const driverOff = { useNativeDriver: false as const };

  return Animated.parallel([
    runLayoutTiming(height, {
      duration,
      easing,
      toValue: open ? measuredHeight : 0,
    }),
    runOpacityTiming(opacity, {
      duration,
      easing,
      toValue: open ? 1 : 0,
      ...driverOff,
    }),
    runTransformTiming(translateY, {
      duration,
      easing,
      toValue: open ? 0 : ACCORDION_SLIDE_PX,
      ...driverOff,
    }),
  ]);
}

type FadeSlideConfig = {
  opacity: Animated.Value;
  translateY: Animated.Value;
  visible: boolean;
  durationIn?: number;
  durationOut?: number;
  slideOffset?: number;
  reducedMotion?: boolean;
};

/** Shared enter/exit for overlays, toasts, and popovers. */
export function runFadeSlideTiming({
  opacity,
  translateY,
  visible,
  durationIn = motion.duration.fast,
  durationOut = motion.duration.fast,
  slideOffset = 12,
  reducedMotion = false,
}: FadeSlideConfig): Animated.CompositeAnimation {
  if (reducedMotion) {
    opacity.setValue(visible ? 1 : 0);
    translateY.setValue(0);
    return Animated.parallel([]);
  }

  const duration = visible ? durationIn : durationOut;
  const easing = visible ? motion.easing.out : motion.easing.in;

  return Animated.parallel([
    runOpacityTiming(opacity, {
      duration,
      easing,
      toValue: visible ? 1 : 0,
    }),
    runTransformTiming(translateY, {
      duration,
      easing,
      toValue: visible ? 0 : slideOffset,
    }),
  ]);
}
