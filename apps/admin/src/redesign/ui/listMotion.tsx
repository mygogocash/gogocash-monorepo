"use client";

import { useState, type AnimationEvent } from "react";

import { useKitMotion } from "./MotionRoot";
import { DURATION_MS, KIT_SPRING } from "./motionTokens";

/**
 * List and loading motion (#5709 M4). The sheen, the slide and the fades are
 * CSS on the M1 tokens, so they run on the first paint and do not wait for
 * the motion chunk. A row that arrives after that chunk is ready springs in.
 * The classes are injected by `ListMotionStyle`, which sits outside every
 * live region: a style tag inside `role="status"` would be read out with the
 * label.
 *
 * A row that leaves is removed in the same paint. Keeping it in the flow
 * until an exit ends, then unmounting it, moves the rows under it and the
 * scroll position. Animating its height would do the same, so leave is instant.
 */

export const SHIMMER = "ggc-shimmer";
export const SLIDE_IN = "ggc-slide-in";
export const CONTENT_IN = "ggc-content-in";
export const FADE_OUT = "ggc-fade-out";

/** How far a new row rises, in pixels. Opacity and transform only. */
export const ROW_ENTER_Y = 8;
/** Seconds between one row and the next. Capped so a long page does not wait. */
export const ROW_CASCADE_STEP_S = 0.04;
export const ROW_CASCADE_CAP = 4;

export const LIST_MOTION_CSS = `
@keyframes ggc-shimmer-sweep {
  from { transform: translate3d(-120%, 0, 0); }
  to { transform: translate3d(320%, 0, 0); }
}
.ggc-shimmer {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  border-radius: inherit;
}
.ggc-shimmer::before {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  width: 45%;
  left: 0;
  /* design-ok: a 45% white sheen over any surface. No token is this highlight. */
  background: linear-gradient(90deg, transparent, rgb(255 255 255 / 0.45), transparent);
  transform: translate3d(-120%, 0, 0);
  animation: ggc-shimmer-sweep calc(var(--duration-ggc-page) * 4) linear infinite;
}
@keyframes ggc-slide-in {
  from { opacity: 0; transform: translateY(8px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes ggc-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes ggc-fade-out {
  from { opacity: 1; }
  to { opacity: 0; }
}
.ggc-slide-in {
  animation: ggc-slide-in var(--duration-ggc-small) var(--easing-ggc-enter) both;
}
.ggc-content-in {
  animation: ggc-fade-in var(--duration-ggc-small) var(--easing-ggc-enter) both;
}
.ggc-fade-out {
  animation: ggc-fade-out var(--duration-ggc-small) var(--easing-ggc-exit) both;
}
.ggc-fade-out.ggc-shimmer::before,
.ggc-fade-out .ggc-shimmer::before {
  animation: none;
  opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  .ggc-shimmer::before {
    animation: none;
    opacity: 0;
  }
  .ggc-slide-in {
    animation-name: ggc-fade-in;
    animation-duration: var(--duration-ggc-micro);
    animation-timing-function: linear;
  }
  .ggc-content-in {
    animation-duration: var(--duration-ggc-micro);
    animation-timing-function: linear;
  }
  .ggc-fade-out {
    animation-name: ggc-fade-out;
    animation-duration: var(--duration-ggc-micro);
    animation-timing-function: linear;
  }
}
`.trim();

/** The shared rules. Render it beside a live region, never inside one. */
export function ListMotionStyle() {
  return <style data-ggc-list-motion="">{LIST_MOTION_CSS}</style>;
}

type EnterMotion = ReturnType<typeof rowEnterProps>;

export type RowMotion =
  { contentIn: true; initial: false } | (EnterMotion & { contentIn: false });

/**
 * A new row. Full motion rises on the kit spring, with a short capped
 * cascade. Reduced motion fades opacity only: no rise, no delay, so a
 * frozen transform cannot park the row off its slot.
 */
export function rowEnterProps(reduced: boolean, index: number) {
  if (reduced) {
    return {
      initial: { opacity: 0 },
      animate: { opacity: 1 },
      transition: {
        duration: DURATION_MS.micro / 1000,
        ease: "linear" as const,
      },
    };
  }
  return {
    initial: { opacity: 0, y: ROW_ENTER_Y },
    animate: { opacity: 1, y: 0 },
    transition: {
      ...KIT_SPRING,
      delay: Math.min(index, ROW_CASCADE_CAP) * ROW_CASCADE_STEP_S,
    },
  };
}

/**
 * One answer per key for as long as that key is on the list. The first time
 * a key is seen before motion is ready, the row only fades (CSS). The first
 * time it is seen once motion is ready, it springs in, and it keeps those
 * props so a strict-mode second render does not drop the animation before
 * paint. A key that leaves is forgotten, so it can enter again if it returns.
 */
export function useRowMotion(keys: readonly string[]) {
  const { ready, reduced } = useKitMotion();
  // State, not a ref: this render has to know whether a row is still or
  // entering, and the answer has to survive the next render of the same key.
  const [seen, setSeen] = useState(() => new Map<string, "still" | "enter">());
  const live = new Set(keys);
  let next = seen;
  let changed = false;
  const write = () => {
    if (changed) return;
    next = new Map(seen);
    changed = true;
  };
  for (const key of seen.keys()) {
    if (!live.has(key)) {
      write();
      next.delete(key);
    }
  }
  for (const key of keys) {
    if (!next.has(key)) {
      write();
      next.set(key, ready ? "enter" : "still");
    }
  }
  if (changed) setSeen(next);
  return (key: string, index: number): RowMotion => {
    if (next.get(key) !== "enter") {
      return { contentIn: true, initial: false };
    }
    return { ...rowEnterProps(reduced, index), contentIn: false };
  };
}

/** Grey bars remembered while an empty list's skeleton cross-fades out. */
function LoadingBars({ count }: { count: number }) {
  const keys = Array.from({ length: count }, (_, index) => index);
  return (
    <div aria-hidden="true" className="flex flex-col gap-3 p-4">
      {keys.map((key) => (
        <span
          key={key}
          className="rounded-ggc-pill bg-ggc-subtle block h-3 w-2/5"
        />
      ))}
    </div>
  );
}

/**
 * A sheen over a list. While `active` it is only the sheen: the grey rows, if
 * any, are in the list's own flow. When the load ends, the remembered bars
 * (empty when the rows were already there) and the sheen fade out together,
 * then this unmounts. The fade does not change the list's height.
 */
export function LoadingCover({
  active,
  barCount = 0,
}: {
  active: boolean;
  /** Skeleton rows to keep on screen while the sheen fades. 0 is sheen only. */
  barCount?: number;
}) {
  const [visible, setVisible] = useState(active);
  // A number, so this compare is stable. The count is stored while the load
  // is on; the frame the load ends still has it, and the bars fade with the
  // sheen. Storing the element itself would be a new object every render.
  const [heldCount, setHeldCount] = useState(barCount);
  if (active && !visible) setVisible(true);
  if (active && heldCount !== barCount) setHeldCount(barCount);
  // Derived, so the fade class is on the same render the load ends. A second
  // state update would land a frame late, and the rows would show with no fade.
  const fading = visible && !active;
  if (!visible) return null;
  return (
    <div
      aria-hidden="true"
      data-loading-cover=""
      className={`pointer-events-none absolute inset-0 overflow-hidden ${fading ? FADE_OUT : ""}`}
      onAnimationEnd={(event: AnimationEvent<HTMLDivElement>) => {
        if (
          active ||
          event.animationName !== "ggc-fade-out" ||
          event.target !== event.currentTarget
        ) {
          return;
        }
        setVisible(false);
      }}
    >
      {fading && heldCount > 0 ? <LoadingBars count={heldCount} /> : null}
      <span
        aria-hidden="true"
        data-shimmer=""
        className={fading ? `${SHIMMER} ${FADE_OUT}` : SHIMMER}
      />
    </div>
  );
}
