import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { LayoutChangeEvent } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { ChevronDown } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";

/** How far the content rises as it fades in (dp): a small move inside a box, not an entrance. */
const COLLAPSE_RISE = 6;

/** The arrow on an open/close box: down when closed, turned up when open. */
export function guideChevronAngle(open: boolean): 0 | 180 {
  return open ? 180 : 0;
}

/**
 * A box's content that opens and closes smoothly (founder option B,
 * 2026-10-23): its height grows to the measured content height while the
 * content fades in and rises into place, over the accordion duration, and
 * folds back the same way. The content is drawn only while open or while it
 * is folding away, so closed content stays out of the tree. When the content
 * grows while open (an error line appears), the height follows. The height is
 * the one animated layout value in the guide motion: it is the only way to
 * move what sits below the box. Reduce Motion opens and closes it at once.
 */
export function GuideCollapse({ children, open, testID }: { children: ReactNode; open: boolean; testID?: string }) {
  const reducedMotion = useReducedMotion();
  const [rendered, setRendered] = useState(open);
  const openRef = useRef(open);
  openRef.current = open;
  const alive = useRef(true);
  // Set on every setup, not only at first render: Activity and StrictMode run
  // the cleanup and then this effect again, and the box must still close after.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const measured = useRef(false);
  const progress = useSharedValue(open ? 1 : 0);
  const height = useSharedValue(0);

  const finishClose = useCallback(() => {
    if (alive.current && !openRef.current) setRendered(false);
  }, []);

  useEffect(() => {
    if (open) {
      setRendered(true);
      progress.value = reducedMotion ? 1 : withTiming(1, timingConfig(motion.duration.accordionExpand, "out"));
      return;
    }
    if (reducedMotion) {
      progress.value = 0;
      setRendered(false);
      return;
    }
    progress.value = withTiming(0, timingConfig(motion.duration.accordionExpand, "out"), (finished) => {
      if (finished) scheduleOnRN(finishClose);
    });
  }, [finishClose, open, progress, reducedMotion]);

  const onContentLayout = (event: LayoutChangeEvent) => {
    const next = event.nativeEvent.layout.height;
    // The first measure lands at once; a change while open (new content) eases there.
    height.value = measured.current && openRef.current && !reducedMotion ? withTiming(next, timingConfig(motion.duration.base, "out")) : next;
    measured.current = true;
  };

  const boxStyle = useAnimatedStyle(() => ({ height: height.value * progress.value, opacity: progress.value }));
  const contentStyle = useAnimatedStyle(() => ({ transform: [{ translateY: (1 - progress.value) * -COLLAPSE_RISE }] }));

  if (!rendered) return null;
  return (
    // Folding away, the content takes no taps: a row tapped mid-fold would act on a closed box.
    <Animated.View style={[{ overflow: "hidden", pointerEvents: open ? "auto" : "none" }, boxStyle]} testID={testID}>
      {/* Positioned so it measures its own height, not the folding box's. */}
      <Animated.View onLayout={onContentLayout} style={[{ left: 0, position: "absolute", right: 0, top: 0 }, contentStyle]}>
        {children}
      </Animated.View>
    </Animated.View>
  );
}

/** One down arrow that turns to point up as its box opens, over the accordion chevron duration. */
export function GuideChevron({ color, open, size = 20 }: { color: string; open: boolean; size?: 16 | 20 }) {
  const reducedMotion = useReducedMotion();
  const turn = useSharedValue<number>(guideChevronAngle(open));
  useEffect(() => {
    const angle = guideChevronAngle(open);
    turn.value = reducedMotion ? angle : withTiming(angle, timingConfig(motion.duration.accordionChevron, "out"));
  }, [open, reducedMotion, turn]);
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value}deg` }] }));
  return (
    <Animated.View style={style}>
      <ChevronDown color={color} size={size} />
    </Animated.View>
  );
}
