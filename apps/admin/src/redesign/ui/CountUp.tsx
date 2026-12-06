"use client";

import { QueryClientContext } from "@tanstack/react-query";
import {
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  countUpDurationMs,
  formatFigure,
  minorAt,
  parseFigure,
  type Figure,
} from "./countUp";

const REDUCED = "(prefers-reduced-motion: reduce)";

/**
 * A summary frame's number, counting to its value (the owner's review, 6 Dec 2026,
 * item A, `motion-extras` piece). It counts from 0 once, when the figure
 * first shows, over 0.6 to 0.9 s. A later change is drawn at once: some saves
 * (Fee structure) write without a Query mutation, and no motion may delay the
 * answer to a save or a money action.
 * It never counts:
 * - a value that is not a plain number: that is drawn as it is;
 * - under reduced motion, and a count stops if that turns on mid-way;
 * - while a write is running, and a count stops if one starts mid-way.
 * A screen reader hears only the final figure; the moving digits are hidden
 * from it, and once the count lands the frame holds just the page's text.
 */
export default function CountUp({ value }: { value: ReactNode }) {
  const text =
    typeof value === "number" || typeof value === "string"
      ? String(value)
      : null;
  const figure = text === null ? null : parseFigure(text);
  if (text === null || figure === null) return <>{value}</>;
  return <CountingFigure text={text} figure={figure} />;
}

function CountingFigure({ text, figure }: { text: string; figure: Figure }) {
  const client = useContext(QueryClientContext);
  const [shown, setShown] = useState<string | null>(null);
  // The figure this part counts, once. React's development double run of an
  // effect replays the same figure, which still counts; a different figure
  // after it is drawn at once.
  const once = useRef<{ text: string; landed: boolean } | null>(null);
  const { minor, decimals, commas } = figure;

  // Before paint, so the first frame is already the starting figure.
  useLayoutEffect(() => {
    once.current ??= { text, landed: false };
    const mine = once.current;
    const first = mine.text === text && !mine.landed;
    const like = { minor, decimals, commas };
    const unit = 10 ** decimals;
    const durationMs = countUpDurationMs(0, minor / unit);
    const media =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia(REDUCED)
        : null;
    const writing = () => (client?.isMutating() ?? 0) > 0;
    if (!first || durationMs === 0 || media?.matches || writing()) {
      mine.landed = true;
      setShown(null);
      return;
    }
    setShown(formatFigure(0, like));
    let frame = 0;
    let started: number | null = null;
    let done = false;
    const land = () => {
      if (done) return;
      done = true;
      mine.landed = true;
      cancelAnimationFrame(frame);
      setShown(null);
    };
    const step = (now: number) => {
      if (done) return;
      started ??= now;
      const elapsed = now - started;
      if (elapsed >= durationMs) {
        land();
        return;
      }
      setShown(formatFigure(minorAt(0, minor, elapsed, durationMs), like));
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    const onMotion = (event: MediaQueryListEvent) => {
      if (event.matches) land();
    };
    media?.addEventListener?.("change", onMotion);
    const unsubscribe = client?.getMutationCache().subscribe(() => {
      if (writing()) land();
    });
    return () => {
      done = true;
      cancelAnimationFrame(frame);
      media?.removeEventListener?.("change", onMotion);
      unsubscribe?.();
    };
  }, [client, text, minor, decimals, commas]);

  if (shown === null) return <>{text}</>;
  return (
    <>
      <span aria-hidden="true">{shown}</span>
      <span className="sr-only">{text}</span>
    </>
  );
}
