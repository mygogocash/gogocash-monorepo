import { useEffect, useRef, type ReactNode } from "react";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { springConfig } from "@mobile/theme/reanimatedMotion";

import type { AuthV2Phase } from "./authV2ViewModel";

/** Horizontal travel of an entering step (dp). */
const STEP_SHIFT = 24;

/*
 * Moves between the sign-in steps (phone, code, email). When the phase
 * changes, the new step slides in from the side it logically comes from
 * (forward from the right, back from the left) while it fades up, on
 * spring.snappy. The first paint never animates: the phone field must be
 * usable the moment the screen appears. Reduce Motion: no transform, no fade,
 * the step simply swaps.
 *
 * Presentation only. The phase comes from the screen; this never changes it.
 */
export function AuthStepTransition({
  phase,
  children,
}: {
  phase: AuthV2Phase;
  children: ReactNode;
}) {
  const reducedMotion = useReducedMotion();
  const previousPhase = useRef(phase);
  const shift = useSharedValue(0);
  const opacity = useSharedValue(1);

  useEffect(() => {
    const from = previousPhase.current;
    previousPhase.current = phase;
    if (from === phase) return;
    if (reducedMotion) {
      shift.value = 0;
      opacity.value = 1;
      return;
    }
    // Leaving the phone step goes forward; returning to it goes back.
    const direction = from === "phone" ? 1 : -1;
    shift.value = direction * STEP_SHIFT;
    opacity.value = 0;
    shift.value = withSpring(0, springConfig("snappy"));
    opacity.value = withSpring(1, springConfig("snappy"));
  }, [opacity, phase, reducedMotion, shift]);

  const style = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateX: shift.value }],
  }));

  return <Animated.View style={style}>{children}</Animated.View>;
}
