"use client";

import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

/**
 * The classic Users table's sideways scroller inside the redesigned frame
 * (#5707 stopgap). Same rule as the kit DataTable: while the table is wider
 * than its frame, the frame is a tab stop, a region named for the list that
 * the arrow keys scroll. The first paint draws a table that fits, so the
 * server and the browser agree; the browser measures straight after.
 */
export default function UsersScrollRegion({
  label,
  className,
  children,
}: {
  label: string;
  className: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [scrolls, setScrolls] = useState(false);

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setScrolls(el.scrollWidth - el.clientWidth > 1);
  }, []);

  useLayoutEffect(() => {
    measure();
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, [measure]);

  return (
    <div
      ref={ref}
      role={scrolls ? "region" : undefined}
      aria-label={scrolls ? `${label}, scrolls sideways` : undefined}
      tabIndex={scrolls ? 0 : undefined}
      onKeyDown={(event) => {
        const el = event.currentTarget;
        if (
          event.target !== el ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey
        ) {
          return;
        }
        const max = el.scrollWidth - el.clientWidth;
        if (max <= 1) return;
        let left: number;
        switch (event.key) {
          case "ArrowLeft":
            left = el.scrollLeft - 40;
            break;
          case "ArrowRight":
            left = el.scrollLeft + 40;
            break;
          case "Home":
            left = 0;
            break;
          case "End":
            left = max;
            break;
          default:
            return;
        }
        event.preventDefault();
        el.scrollLeft = Math.min(max, Math.max(0, left));
      }}
      className={className}
    >
      {children}
    </div>
  );
}
