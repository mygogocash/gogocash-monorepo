import {
  type GestureResponderEvent,
  type MouseEvent,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type PressableProps,
  type PressableStateCallbackType,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { type ReactNode, useState } from "react";
import Animated, { type SharedValue, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { getInteractionTransformStyle, getPressedScaleStyle, motion } from "@mobile/theme/motion";
import { motionPressPlan } from "@mobile/theme/motionPressModel";
import { springConfig, timingConfig } from "@mobile/theme/reanimatedMotion";

type MotionPressableProps = PressableProps & {
  hoverLift?: boolean;
  pressScale?: number;
  /**
   * The colour a press fades in over the control (founder option B,
   * 2026-10-23): an absolutely filled layer under the content, with the
   * resolved style's corner radius, so a pressed background crossfades
   * instead of snapping.
   */
  pressedTint?: string;
  style?: StyleProp<ViewStyle> | ((state: PressableStateCallbackType) => StyleProp<ViewStyle>);
};

type WebMotionStyle = ViewStyle & {
  cursor?: string;
  transitionDuration?: string;
  transitionProperty?: string;
  transitionTimingFunction?: string;
  willChange?: string;
};

const webInteractiveStyle: WebMotionStyle = {
  cursor: "pointer",
  transitionDuration: motion.cssTransition.duration,
  transitionProperty: motion.cssTransition.property,
  transitionTimingFunction: motion.cssTransition.timingFunction,
  willChange: "transform",
};

const webTintTransition = {
  transitionDuration: motion.cssTransition.duration,
  transitionProperty: "opacity",
  transitionTimingFunction: motion.cssTransition.timingFunction,
} as ViewStyle;

function resolveStyle(style: MotionPressableProps["style"], state: PressableStateCallbackType) {
  return typeof style === "function" ? style(state) : style;
}

function tintRadius(style: StyleProp<ViewStyle>) {
  return StyleSheet.flatten(style)?.borderRadius;
}

function renderChildren(children: PressableProps["children"], state: PressableStateCallbackType): ReactNode {
  return typeof children === "function" ? children(state) : children;
}

/**
 * The press on phones: the shrink starts on the first frame of the touch and
 * the release springs back on the UI thread, the menu bar's feel. The caller's
 * style still sees `pressed`, so existing pressed styles keep working.
 */
export function NativeMotionPressable({
  children,
  disabled,
  hoverLift: _hoverLift,
  onPressIn,
  onPressOut,
  pressScale = motion.scale.press,
  pressedTint,
  style,
  testID,
  ...pressableProps
}: MotionPressableProps) {
  const reducedMotion = useReducedMotion();
  const plan = motionPressPlan({ disabled: Boolean(disabled), pressScale, reducedMotion });
  const [pressed, setPressed] = useState(false);
  const progress = useSharedValue(0);
  const tint = useSharedValue(0);
  const restScale = plan.scale;

  const handlePressIn = (event: GestureResponderEvent) => {
    onPressIn?.(event);
    setPressed(true);
    progress.value = plan.inMs > 0 ? withTiming(1, timingConfig(plan.inMs, "out")) : 1;
    tint.value = plan.tintMs > 0 ? withTiming(1, timingConfig(plan.tintMs, "out")) : 1;
  };
  const handlePressOut = (event: GestureResponderEvent) => {
    onPressOut?.(event);
    setPressed(false);
    progress.value = plan.release ? withSpring(0, springConfig(plan.release)) : 0;
    tint.value = plan.tintMs > 0 ? withTiming(0, timingConfig(plan.tintMs, "out")) : 0;
  };

  const scaleStyle = useAnimatedStyle(() => ({ transform: [{ scale: 1 - (1 - restScale) * progress.value }] }));

  const state = { hovered: false, pressed } as PressableStateCallbackType;
  const resolved = resolveStyle(style, state);
  return (
    <AnimatedPressable
      disabled={disabled}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      style={[resolved, scaleStyle]}
      testID={testID}
      {...pressableProps}
    >
      {pressedTint ? <PressTint color={pressedTint} radius={tintRadius(resolved)} testID={testID} tint={tint} /> : null}
      {renderChildren(children, state)}
    </AnimatedPressable>
  );
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/**
 * The pressed tint layer, its own component so a control without a tint does
 * not run an animated style for it (most guide rows and tiles have none).
 */
function PressTint({ color, radius, testID, tint }: { color: string; radius: ViewStyle["borderRadius"]; testID?: string; tint: SharedValue<number> }) {
  const tintStyle = useAnimatedStyle(() => ({ opacity: tint.value }));
  return (
    <Animated.View
      style={[StyleSheet.absoluteFill, { backgroundColor: color, borderRadius: radius, pointerEvents: "none" }, tintStyle]}
      testID={testID ? `press-tint:${testID}` : undefined}
    />
  );
}

/** The press on web: a CSS transition on transform, plus the same crossfading tint. */
function WebMotionPressable({
  children,
  disabled,
  hoverLift = true,
  onHoverIn,
  onHoverOut,
  pressScale = motion.scale.press,
  pressedTint,
  style,
  testID,
  ...pressableProps
}: MotionPressableProps) {
  const [hovered, setHovered] = useState(false);
  const reducedMotion = useReducedMotion();
  const interactive = !disabled;
  const effectivePressScale = reducedMotion ? 1 : pressScale;
  const effectiveHoverLift = reducedMotion ? false : hoverLift;

  const handleHoverIn = (event: MouseEvent) => {
    if (interactive) {
      setHovered(true);
    }
    onHoverIn?.(event);
  };

  const handleHoverOut = (event: MouseEvent) => {
    setHovered(false);
    onHoverOut?.(event);
  };

  return (
    <Pressable
      disabled={disabled}
      onHoverIn={handleHoverIn}
      onHoverOut={handleHoverOut}
      testID={testID}
      {...pressableProps}
      style={(state) =>
        StyleSheet.flatten([
          webInteractiveStyle,
          resolveStyle(style, state),
          effectiveHoverLift
            ? getInteractionTransformStyle({
                hovered: interactive && hovered,
                hoverLift: effectiveHoverLift,
                pressed: state.pressed,
                pressScale: effectivePressScale,
              })
            : getPressedScaleStyle(state.pressed, effectivePressScale),
        ])
      }
    >
      {(state) => (
        <>
          {pressedTint ? (
            <View
              style={[
                StyleSheet.absoluteFill,
                {
                  backgroundColor: pressedTint,
                  borderRadius: tintRadius(resolveStyle(style, state)),
                  opacity: state.pressed ? 1 : 0,
                  pointerEvents: "none",
                },
                reducedMotion ? null : webTintTransition,
              ]}
              testID={testID ? `press-tint:${testID}` : undefined}
            />
          ) : null}
          {renderChildren(children, state)}
        </>
      )}
    </Pressable>
  );
}

export function MotionPressable(props: MotionPressableProps) {
  return Platform.OS === "web" ? <WebMotionPressable {...props} /> : <NativeMotionPressable {...props} />;
}
