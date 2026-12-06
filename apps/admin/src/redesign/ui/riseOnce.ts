"use client";

import { useLayoutEffect, useRef, useState } from "react";

import { isAdminDesignMixOn } from "@/config/adminDesignMix";

/**
 * Summary frames rise in once (L's review, 6 Dec 2026, item B,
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

/** Test hook: forget which pages played. */
export function resetRiseOnce(): void {
  played.clear();
}

/** How long the frame at `index` waits, in ms. */
export function riseDelayMs(index: number): number {
  return Math.min(Math.max(0, index), RISE_MAX_ITEMS - 1) * RISE_STEP_MS;
}

/**
 * Whether this mount plays the rise: the piece is on and this page (by its
 * path) has not played it in this session. Decided once, after the first
 * render and before paint, so the server's markup and the first client render
 * agree, a re-render never starts it again, and nothing flashes in place
 * before it rises. It reads the path from `window.location` rather than the
 * router, so a frame needs no router around it.
 */
export function useRiseOnce(): boolean {
  const [rise, setRise] = useState(false);
  const decided = useRef(false);
  useLayoutEffect(() => {
    if (decided.current) return;
    decided.current = true;
    if (!isAdminDesignMixOn("motion-extras")) return;
    const key = window.location.pathname;
    if (played.has(key)) return;
    played.add(key);
    setRise(true);
  }, []);
  return rise;
}

/** The class and delay of the frame at `index`, or nothing when it stays still. */
export function riseProps(
  rise: boolean,
  index: number,
): { className: string; style?: { animationDelay: string } } {
  if (!rise) return { className: "" };
  return {
    className: RISE_CLASS,
    style: { animationDelay: `${riseDelayMs(index)}ms` },
  };
}
