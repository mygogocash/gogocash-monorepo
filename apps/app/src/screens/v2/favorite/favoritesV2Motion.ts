import { useEffect, useState } from "react";
import { Platform } from "react-native";
import {
  FadeOut,
  LinearTransition,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { motion } from "@mobile/theme/motion";
import { reanimatedEasing, springConfig } from "@mobile/theme/reanimatedMotion";

/*
 * /favorite v2 motion, all from the tokens:
 * - a removed row fades out over `fast` (140) while the rows below close the
 *   gap over `base` (220) on the standard curve;
 * - the title card rises cardRiseY → 0 on spring gentle, once per session.
 * Reduce Motion: the row snaps away, the card is simply there.
 */

/** Exit for a saved row that leaves the list (un-hearted or searched out). */
export function savedRowExiting() {
  return FadeOut.duration(motion.duration.fast).reduceMotion(ReduceMotion.System);
}

/** The rows below a removed one slide up into its place. */
export function savedRowLayout() {
  return LinearTransition.duration(motion.duration.base)
    .easing(reanimatedEasing.standard)
    .reduceMotion(ReduceMotion.System);
}

let cardRisePlayed = false;

/** Test hook: let the title card rise again. */
export function resetFavoritesV2Entrance(): void {
  cardRisePlayed = false;
}

/** Title card entrance: once per app session, never under Reduce Motion. */
export function useFavoritesCardRise() {
  const reducedMotion = useReducedMotion();
  // Decided once at mount: coming back later in the session starts settled.
  const [animate] = useState(() => !cardRisePlayed);
  const progress = useSharedValue(animate ? 0 : 1);

  useEffect(() => {
    if (!animate) return;
    cardRisePlayed = true;
    progress.value = reducedMotion ? 1 : withSpring(1, springConfig("gentle"));
  }, [animate, progress, reducedMotion]);

  return useAnimatedStyle(
    () => ({
      opacity: Math.min(1, progress.value * 1.25),
      transform: [{ translateY: (1 - progress.value) * motion.distance.cardRiseY }],
    }),
    Platform.OS === "web" ? [] : undefined,
  );
}
