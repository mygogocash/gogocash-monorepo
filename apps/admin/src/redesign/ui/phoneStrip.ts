"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

/**
 * A phone strip (#5707, ux-audit item 23): below 768px a row of stat frames
 * that does not fit scrolls sideways inside its own box, as Withdraw's
 * payout method frames do. The page itself never scrolls sideways. Never
 * for the kit RangeToggle: it wraps to a second row and never scrolls
 * sideways (founder R164, 4 Nov 2026, #4274 and #4350).
 *
 * Which ends of the strip hide more of it: `end` while there is more to the
 * right, `start` once scrolled to the right end, `both` in between, `none`
 * while everything fits.
 */
export type StripEdges = "none" | "start" | "end" | "both";

/** Each fade is 20px of the strip's edge running out to transparent. */
export const STRIP_FADE_PX = 20;

/**
 * The strip's scroll box below 768px: a thin scrollbar a mouse can drag, and
 * a fade only on an end that hides more (read from `data-edges`), so a strip
 * that fits keeps its whole border and promises nothing.
 */
export const STRIP_SCROLL =
  "max-md:overflow-x-auto max-md:[scrollbar-width:thin] max-md:data-[edges=end]:[mask-image:linear-gradient(to_right,black_calc(100%-20px),transparent)] max-md:data-[edges=start]:[mask-image:linear-gradient(to_left,black_calc(100%-20px),transparent)] max-md:data-[edges=both]:[mask-image:linear-gradient(to_right,transparent,black_20px,black_calc(100%-20px),transparent)]";

/**
 * A control inside the strip draws its focus ring inside its own box below
 * 768px: a sideways scroll box also clips its content at the top and bottom,
 * so a ring 2px outside the control would be cut on three sides.
 */
export const STRIP_ITEM_FOCUS = "max-md:focus-visible:-outline-offset-2";

/** Which ends of `el` hide more of its content; 1px of rounding is "fits". */
export function stripEdges(
  el: Pick<HTMLElement, "scrollLeft" | "scrollWidth" | "clientWidth">,
): StripEdges {
  const max = el.scrollWidth - el.clientWidth;
  if (max <= 1) return "none";
  const cutStart = el.scrollLeft >= 1;
  const cutEnd = el.scrollLeft <= max - 1;
  if (cutStart && cutEnd) return "both";
  if (cutStart) return "start";
  return cutEnd ? "end" : "none";
}

/**
 * Scrolls the strip so `item` shows whole, clear of a fade on either side.
 * It sets the strip's own `scrollLeft`, never `scrollIntoView`, which would
 * also scroll the page. Nothing moves while the strip fits.
 */
export function revealInStrip(strip: HTMLElement, item: HTMLElement): void {
  const max = strip.scrollWidth - strip.clientWidth;
  if (max <= 1) return;
  const box = strip.getBoundingClientRect();
  const at = item.getBoundingClientRect();
  let left = strip.scrollLeft;
  if (at.left < box.left + STRIP_FADE_PX) {
    left -= box.left + STRIP_FADE_PX - at.left;
  } else if (at.right > box.right - STRIP_FADE_PX) {
    left += at.right - (box.right - STRIP_FADE_PX);
  } else {
    return;
  }
  strip.scrollLeft = Math.min(max, Math.max(0, left));
}

/**
 * Whether `item` took focus from the keyboard (or from a script after a key),
 * not from a press. A browser focuses a pressed button on mousedown, before
 * mouseup: a strip scrolled by that focus moves the button from under the
 * finger, mouseup lands on its neighbour, and the click picks nothing (PR
 * #5808 review round 2, M1). So a reveal on focus runs only when this says
 * yes. A browser that cannot read `:focus-visible` says no: nothing scrolls,
 * and the press still lands.
 */
export function focusedByKeyboard(item: Element): boolean {
  try {
    return item.matches(":focus-visible");
  } catch {
    return false;
  }
}

/**
 * The strip's edges, read after every render (new options, a new pick), on
 * every scroll (`measure`, for `onScroll`), and whenever the strip or one of
 * its controls is resized. The server and the first paint draw `none`, so
 * hydration matches; the browser measures before it paints. State is set
 * only when the value changes.
 */
export function useStripEdges<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [edges, setEdges] = useState<StripEdges>("none");
  const lastRef = useRef<StripEdges>("none");
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const next = stripEdges(el);
    if (next === lastRef.current) return;
    lastRef.current = next;
    setEdges(next);
  }, []);
  useLayoutEffect(() => {
    measure();
  });
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const child of Array.from(el.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [measure]);
  return { stripRef: ref, measure, edges };
}
