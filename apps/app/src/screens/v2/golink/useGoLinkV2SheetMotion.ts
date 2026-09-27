import { useCallback, useEffect, useRef, useState } from "react";
import { Animated } from "react-native";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { motion } from "@mobile/theme/motion";

/** The sheet rises this far on enter (dp). */
const ENTER_RISE_Y = 24;
/** The sheet drops this far on exit (dp). */
const EXIT_DROP_Y = 40;

export type GoLinkV2SheetMotion = {
  /** Scrim opacity, bound on an RN Animated.View by the scaffold. */
  readonly backdropOpacity: Animated.Value;
  /** Sheet rise, bound on an RN Animated.View by the scaffold. */
  readonly sheetTranslateY: Animated.Value;
  /** True from the first exit call: the sheet stops taking touches. */
  readonly isClosing: boolean;
  /**
   * Plays the exit, then calls `after` (or `onDismiss` when omitted) once the
   * animation has finished. Runs at most once per mount.
   */
  readonly exit: (after?: () => void) => void;
};

/*
 * Enter and exit motion for a v2 GoGoLink sheet that owns its own lifetime
 * (the link preview over the entry sheet), with the same semantics as the
 * legacy screen's overlay motion:
 *
 * - Enter: the scrim fades in over `base` while the sheet rises over
 *   `emphasis`, both easing out.
 * - Exit: the scrim fades over `fast` and the sheet drops over `base`, easing
 *   in; the callback runs only if the animation finished.
 * - The exit is guarded by a ref, so a second tap while it runs does nothing.
 *   That is what stops a double tap on Shop Now from handing off twice.
 * - Reduce Motion: no tween. Values jump to their end state and the exit
 *   callback runs synchronously.
 *
 * RN Animated (not reanimated) on purpose: the scaffold binds these values on
 * RN Animated.View, exactly like the entry sheet's values from the screen.
 */
export function useGoLinkV2SheetMotion({
  onDismiss,
}: {
  readonly onDismiss: () => void;
}): GoLinkV2SheetMotion {
  const reduced = useReducedMotion();
  const closingRef = useRef(false);
  const [isClosing, setIsClosing] = useState(false);
  const [backdropOpacity] = useState(() => new Animated.Value(reduced ? 1 : 0));
  const [sheetTranslateY] = useState(() => new Animated.Value(reduced ? 0 : ENTER_RISE_Y));

  useEffect(() => {
    // Once the exit has started, a late Reduce Motion change must not reopen it.
    if (closingRef.current) return;
    if (reduced) {
      backdropOpacity.stopAnimation();
      sheetTranslateY.stopAnimation();
      backdropOpacity.setValue(1);
      sheetTranslateY.setValue(0);
      return;
    }
    const enter = Animated.parallel([
      Animated.timing(backdropOpacity, {
        duration: motion.duration.base,
        easing: motion.easing.out,
        toValue: 1,
        useNativeDriver: motion.useNativeDriver,
      }),
      Animated.timing(sheetTranslateY, {
        duration: motion.duration.emphasis,
        easing: motion.easing.out,
        toValue: 0,
        useNativeDriver: motion.useNativeDriver,
      }),
    ]);
    enter.start();
    return () => enter.stop();
  }, [backdropOpacity, reduced, sheetTranslateY]);

  const exit = useCallback(
    (after?: () => void) => {
      if (closingRef.current) return;
      closingRef.current = true;
      setIsClosing(true);
      backdropOpacity.stopAnimation();
      sheetTranslateY.stopAnimation();
      const done = after ?? onDismiss;

      if (reduced) {
        backdropOpacity.setValue(0);
        sheetTranslateY.setValue(EXIT_DROP_Y);
        done();
        return;
      }

      Animated.parallel([
        Animated.timing(backdropOpacity, {
          duration: motion.duration.fast,
          easing: motion.easing.in,
          toValue: 0,
          useNativeDriver: motion.useNativeDriver,
        }),
        Animated.timing(sheetTranslateY, {
          duration: motion.duration.base,
          easing: motion.easing.in,
          toValue: EXIT_DROP_Y,
          useNativeDriver: motion.useNativeDriver,
        }),
      ]).start(({ finished }) => {
        if (finished) done();
      });
    },
    [backdropOpacity, onDismiss, reduced, sheetTranslateY],
  );

  return { backdropOpacity, exit, isClosing, sheetTranslateY };
}
