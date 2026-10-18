import { useEffect, useRef, useState } from "react";
import type { LayoutChangeEvent } from "react-native";
import { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { springConfig } from "@mobile/theme/reanimatedMotion";

import { segmentThumbMotion, withSegmentBox, type SegmentBox } from "./guideSegmentedModel";

/** Long enough for a tab's screen to mount; a press that went nowhere is put right after it. */
const SLIDE_RESYNC_MS = 800;

/**
 * The one surface that slides between a row of choices (the guide tabs' pill,
 * the dock's stadium): each choice reports its box through `measure`, and the
 * surface springs to the active one's box on the UI thread with the segment
 * spring (arrives and stops, no overshoot). It is placed, not slid, the first
 * time and under Reduce Motion, and hidden while nothing is active. Until the
 * active choice is measured, `measured` is false and the choice should paint
 * its own surface, so the first frame is never bare.
 *
 * `slideTo` starts the slide from the press itself, on the UI thread: waiting
 * for the new active value means waiting for React to mount the next screen
 * (a dock tab), and the surface lagged a quarter second behind the tap. If the
 * press does not end on that choice (a guest sent to sign-in), the surface
 * slides back to the active one.
 */
export function useSlidingThumb<T extends string>(active: T | undefined) {
  const reducedMotion = useReducedMotion();
  const [boxes, setBoxes] = useState<Partial<Record<T, SegmentBox>>>({});
  const target = active === undefined ? undefined : boxes[active];
  const placed = useRef(false);
  const x = useSharedValue(0);
  const width = useSharedValue(0);
  // Read from press handlers and the re-sync timer, which outlive a render.
  const boxesRef = useRef(boxes);
  boxesRef.current = boxes;
  const activeRef = useRef(active);
  activeRef.current = active;
  const motionRef = useRef(reducedMotion);
  motionRef.current = reducedMotion;
  const resync = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (resync.current) clearTimeout(resync.current);
    },
    [],
  );

  useEffect(() => {
    if (!target) return;
    if (segmentThumbMotion({ placed: placed.current, reducedMotion }) === "place") {
      x.value = target.x;
      width.value = target.width;
    } else {
      x.value = withSpring(target.x, springConfig("snappy"));
      width.value = withSpring(target.width, springConfig("snappy"));
    }
    placed.current = true;
  }, [reducedMotion, target, width, x]);

  const hasActive = active !== undefined;
  const style = useAnimatedStyle(
    () => ({
      // Hidden until measured (a 0-wide sliver otherwise) and when nothing is picked.
      opacity: hasActive && width.value > 0 ? 1 : 0,
      transform: [{ translateX: x.value }],
      width: width.value,
    }),
    [hasActive],
  );

  const measure = (value: T) => (event: LayoutChangeEvent) => {
    const { width: boxWidth, x: boxX } = event.nativeEvent.layout;
    setBoxes((known) => withSegmentBox(known, value, { width: boxWidth, x: boxX }));
  };

  const springTo = (box: SegmentBox) => {
    x.value = withSpring(box.x, springConfig("snappy"));
    width.value = withSpring(box.width, springConfig("snappy"));
  };

  const slideTo = (value: T) => {
    const box = boxesRef.current[value];
    if (!box || !placed.current || motionRef.current || value === activeRef.current) return;
    springTo(box);
    if (resync.current) clearTimeout(resync.current);
    resync.current = setTimeout(() => {
      const now = activeRef.current;
      const back = now === undefined ? undefined : boxesRef.current[now];
      if (now !== value && back) springTo(back);
    }, SLIDE_RESYNC_MS);
  };

  return { measured: target !== undefined, measure, slideTo, style };
}
