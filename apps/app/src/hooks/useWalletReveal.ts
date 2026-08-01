import { useCallback, useEffect, useRef, useState } from "react";
import { Animated } from "react-native";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { motion } from "@mobile/theme/motion";

export type RevealOrigin = { readonly x: number; readonly y: number };

/** Navigate at 60% so the Wallet screen mounts while the circle still covers it. */
export const WALLET_REVEAL_NAVIGATE_AT = 0.6;

export type WalletReveal = {
  readonly progress: Animated.Value;
  readonly origin: RevealOrigin | null;
  readonly active: boolean;
  readonly start: (origin: RevealOrigin | null, onNavigate: () => void) => void;
};

export function useWalletReveal(): WalletReveal {
  const reduced = useReducedMotion();
  const progress = useRef(new Animated.Value(0)).current;
  const [origin, setOrigin] = useState<RevealOrigin | null>(null);
  const [active, setActive] = useState(false);
  const animation = useRef<Animated.CompositeAnimation | null>(null);

  useEffect(() => {
    return () => {
      animation.current?.stop();
      animation.current = null;
    };
  }, []);

  const start = useCallback(
    (nextOrigin: RevealOrigin | null, onNavigate: () => void) => {
      // Reduce-motion and a failed measurement both mean: just go. Navigation
      // is never gated on the animation.
      if (reduced || !nextOrigin) {
        onNavigate();
        return;
      }

      setOrigin(nextOrigin);
      setActive(true);

      // A second tap before the first reveal finishes must not swallow it.
      // Stop the in-flight animation explicitly here — rather than relying
      // on progress.setValue's implicit stop a couple of lines down — so
      // the completion callback below is what decides whether `active`
      // stays true, not incidental ordering. That callback only treats the
      // reveal as over when `finished` is true: a stop() runs synchronously
      // and would otherwise report finished:false right after the
      // setActive(true) above, clobbering it back to false in the same
      // batch.
      animation.current?.stop();
      progress.setValue(0);

      const navigateTimer = setTimeout(
        onNavigate,
        motion.duration.emphasis * WALLET_REVEAL_NAVIGATE_AT,
      );

      const nextAnimation = Animated.timing(progress, {
        toValue: 1,
        duration: motion.duration.emphasis,
        easing: motion.easing.out,
        useNativeDriver: true,
      });
      animation.current = nextAnimation;
      nextAnimation.start(({ finished }) => {
        clearTimeout(navigateTimer);
        if (finished) {
          setActive(false);
        }
        animation.current = null;
      });
    },
    [progress, reduced],
  );

  return { progress, origin, active, start };
}
