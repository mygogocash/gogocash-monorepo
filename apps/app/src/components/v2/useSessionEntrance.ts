import { useEffect, useState } from "react";
import {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from "react-native-reanimated";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { motion } from "@mobile/theme/motion";
import { springConfig, timingConfig } from "@mobile/theme/reanimatedMotion";

/*
 * First-load entrance, once per app session per key (Gojek does not re-animate
 * a tab when you come back to it). Retained menu screens keep their content, so
 * a key that has played stays still for the rest of the session.
 *
 * Opacity + transform only. The stagger is capped at `motion.staggerMaxItems`
 * so a long grid never keeps a member waiting. Reduce Motion: no entrance.
 *
 * Launch V2: an entrance never plays hidden under the launch overlay. It waits
 * for `useLaunchRevealed()` — true at once when no overlay claimed the launch,
 * otherwise at the overlay's reveal — and is not marked played until it starts.
 */
const played = new Set<string>();

/** Test hook: forget which entrances played. */
export function resetSessionEntrances(): void {
  played.clear();
}

export type EntranceKind = "rise" | "pop";

export function useSessionEntrance(
  key: string,
  index = 0,
  kind: EntranceKind = "rise",
) {
  const reducedMotion = useReducedMotion();
  // Design mix: the 2.0 launch overlay (launch/launchStore) is not in this app, so
  // no overlay ever claims the launch and content is always revealed.
  const revealed = true;
  // Decided once at mount: a remount later in the session starts settled.
  const [animate] = useState(() => !played.has(key));
  const progress = useSharedValue(animate ? 0 : 1);

  useEffect(() => {
    if (!animate || !revealed) return;
    played.add(key);
    if (reducedMotion) {
      progress.value = 1;
      return;
    }
    const delay =
      Math.min(index, motion.staggerMaxItems - 1) * (motion.staggerStep * 0.6);
    progress.value = withDelay(
      delay,
      kind === "pop"
        ? withSpring(1, springConfig("gentle"))
        : withTiming(1, timingConfig(motion.duration.base, "out")),
    );
  }, [animate, index, key, kind, progress, reducedMotion, revealed]);

  const style = useAnimatedStyle(() => {
    const p = progress.value;
    return kind === "pop"
      ? { opacity: Math.min(1, p * 1.4), transform: [{ scale: 0.88 + 0.12 * p }] }
      : {
          opacity: p,
          transform: [{ translateY: (1 - p) * motion.distance.enterY }],
        };
  });
  /**
   * `firstPlay`: this mount runs the entrance (false on later remounts). False
   * until the launch reveal, so follow-on moments keyed to it (ServiceTile's
   * greeting tilt) wait for the entrance they follow.
   */
  return { style, firstPlay: animate && !reducedMotion && revealed };
}
