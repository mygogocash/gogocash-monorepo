import { useEffect, useRef, useState } from "react";

import { motion } from "@mobile/theme/motion";

/*
 * Skeleton timing (v2 tokens): a load that settles within `skeletonDelay`
 * never flashes a skeleton at all, and a skeleton that did appear stays for at
 * least `skeletonMin` so it cannot blink away. The screen renders nothing
 * during the short delay, the skeleton while this returns true, and its
 * content (wrapped in ShopRevealView for the skeletonReveal cross-fade) after.
 */
export function useSkeletonGate(
  loading: boolean,
  {
    delay = motion.duration.skeletonDelay,
    minimum = motion.duration.skeletonMin,
  }: { readonly delay?: number; readonly minimum?: number } = {},
): boolean {
  const [shown, setShown] = useState(false);
  const shownAt = useRef<number | null>(null);

  useEffect(() => {
    if (loading) {
      if (shown) return;
      const timer = setTimeout(() => {
        shownAt.current = Date.now();
        setShown(true);
      }, delay);
      return () => clearTimeout(timer);
    }
    if (!shown) return;
    const elapsed = Date.now() - (shownAt.current ?? 0);
    const remaining = Math.max(0, minimum - elapsed);
    const timer = setTimeout(() => {
      shownAt.current = null;
      setShown(false);
    }, remaining);
    return () => clearTimeout(timer);
  }, [delay, loading, minimum, shown]);

  return shown;
}
