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
      progress.setValue(0);

      const navigateTimer = setTimeout(
        onNavigate,
        motion.duration.emphasis * WALLET_REVEAL_NAVIGATE_AT,
      );

      animation.current = Animated.timing(progress, {
        toValue: 1,
        duration: motion.duration.emphasis,
        easing: motion.easing.out,
        useNativeDriver: true,
      });
      animation.current.start(() => {
        clearTimeout(navigateTimer);
        setActive(false);
        animation.current = null;
      });
    },
    [progress, reduced],
  );

  return { progress, origin, active, start };
}
