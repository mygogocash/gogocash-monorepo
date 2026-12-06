"use client";

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { isAdminDesignMixOn } from "@/config/adminDesignMix";

/**
 * Summary frames rise in once (the owner's review, 6 Dec 2026, item B,
 * `motion-extras` piece): the customer app's first-load entrance
 * (apps/app/src/components/v2/useSessionEntrance.ts). The first time a page
 * shows its frames in a visit they rise 12px and fade in on `duration-glide`
 * and `ease-glide`, in a short wave; every later visit to that page in the
 * same session shows them still. The `ggc-rise-in` class in globals.css
 * draws it, and under reduced motion it draws nothing.
 */

/** The app's stagger: 60% of its 50ms step. */
export const RISE_STEP_MS = 30;
/** A wave never runs past this many frames (the app's cap), so it stays short. */
export const RISE_MAX_ITEMS = 6;
export const RISE_CLASS = "ggc-rise-in";

const played = new Set<string>();
/** How far each page's wave has run: the next frame's step on that path. */
const waves = new Map<string, number>();

/** Test hook: forget which pages played. */
export function resetRiseOnce(): void {
  played.clear();
  waves.clear();
}

/** How long the frame at `index` waits, in ms. */
export function riseDelayMs(index: number): number {
  return Math.min(Math.max(0, index), RISE_MAX_ITEMS - 1) * RISE_STEP_MS;
}

const subscribeNoop = () => () => {};

type Rise = { rise: boolean; start: number };
const STILL: Rise = { rise: false, start: 0 };

/**
 * Whether this mount plays the rise, and the step its first frame takes in
 * the page's wave: the piece is on and this page (by its path) has not played
 * it in this session. Decided once per mount, so a re-render never starts it
 * again. Groups that mount together on one page share one wave: each claims
 * `count` steps after the groups before it. Frames the server already drew
 * never rise: a frame that was on screen must not vanish to rise back in; the
 * page still counts as shown.
 * It reads the path from `window.location` rather than the router, so a frame
 * needs no router around it. It reads it in a layout effect, not in render:
 * on a client navigation the new page renders while the URL still shows the
 * last page, and Next moves the URL in an insertion effect, which runs before
 * any layout effect of the same commit. The layout effect's state update
 * draws again before paint, so the frames never show still first.
 */
export function useRiseOnce(count: number): Rise {
  // True only while hydrating: the server snapshot is read then, and never
  // on a mount after it.
  const hydrating = useSyncExternalStore(subscribeNoop, notServer, onServer);
  const [fromServer] = useState(hydrating);
  const decided = useRef<Rise | null>(null);
  const [rise, setRise] = useState<Rise>(STILL);
  useLayoutEffect(() => {
    if (decided.current === null) {
      const path = window.location.pathname;
      if (
        fromServer ||
        !isAdminDesignMixOn("motion-extras") ||
        played.has(path)
      ) {
        decided.current = STILL;
      } else {
        const start = waves.get(path) ?? 0;
        waves.set(path, start + count);
        decided.current = { rise: true, start };
      }
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the path is only current after Next's insertion effect; this draws again before paint
    setRise(decided.current);
  }, [count, fromServer]);
  useEffect(() => {
    if (isAdminDesignMixOn("motion-extras")) {
      played.add(window.location.pathname);
    }
  }, []);
  return rise;
}

const notServer = () => false;
const onServer = () => true;

/** The class and delay of the frame at `index`, or nothing when it stays still. */
export function riseProps(
  { rise, start }: Rise,
  index: number,
): { className: string; style?: { animationDelay: string } } {
  if (!rise) return { className: "" };
  return {
    className: RISE_CLASS,
    style: { animationDelay: `${riseDelayMs(start + index)}ms` },
  };
}
