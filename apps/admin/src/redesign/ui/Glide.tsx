"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";

import { GLIDE } from "./interactiveMotion";

/** Where a group's highlight last sat, measured from the group's corner. */
type Place = { left: number; top: number; width: number };

/** One per group of tabs or options; it remembers where the highlight sat. */
export type GlideMemory = RefObject<Place | null>;

export function useGlideMemory(): GlideMemory {
  return useRef<Place | null>(null);
}

/**
 * The selected option's highlight (owner's pick, 14 Nov 2026, "Like the
 * app"). Each pick draws a new one inside the picked option; it starts where
 * the last one sat and glides into place on `GLIDE` (duration-glide,
 * ease-glide), like the customer app's bottom menu. Plain CSS, so the motion
 * library stays off a page's first load; under reduced motion
 * `transition-ggc` drops the movement and the highlight simply moves.
 */
export default function Glide({
  memory,
  className,
}: {
  memory: GlideMemory;
  className: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const mounted = useRef(false);

  // Every render: keep the place current (counts that load change widths),
  // and on its first one glide in from the last place.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = placeOf(el);
    const last = memory.current;
    memory.current = place;
    const isNew = !mounted.current;
    mounted.current = true;
    if (!isNew || !last || place.width === 0) return;
    const dx = last.left - place.left;
    const dy = last.top - place.top;
    if (dx === 0 && dy === 0 && last.width === place.width) return;
    el.style.transitionProperty = "none";
    el.style.transform = `translate(${dx}px, ${dy}px) scaleX(${last.width / place.width})`;
    el.getBoundingClientRect(); // lay the start down before letting go
    el.style.transitionProperty = "";
    el.style.transform = "";
  });

  return (
    <span
      ref={ref}
      aria-hidden="true"
      data-ggc-glide=""
      className={`pointer-events-none absolute ${GLIDE} ${className}`}
    />
  );
}

function placeOf(el: HTMLElement): Place {
  const box = el.getBoundingClientRect();
  const group = el.closest("[data-ggc-glide-group]")?.getBoundingClientRect();
  return {
    left: box.left - (group?.left ?? 0),
    top: box.top - (group?.top ?? 0),
    width: box.width,
  };
}
