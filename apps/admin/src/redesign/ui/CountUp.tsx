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

const prefersReducedMotion = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia(REDUCED).matches;

/**
 * A summary frame's number, counting to its value (the owner's review, 6 Dec 2026,
 * item A, `motion-extras` piece). It counts from 0 when the frame first
 * shows and from the last value when the figure changes, over 0.6 to 0.9 s.
 * It never counts:
 * - a value that is not a plain number: that is drawn as it is;
 * - under reduced motion;
 * - while a write is running, so the re-read after a save or a money action
 *   shows its answer at once (pages await the re-read inside `mutationFn`).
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
  // The value the count last landed on, in smallest units; null before the
  // first count, which then starts from 0.
  const landed = useRef<number | null>(null);
  const { minor, decimals, commas } = figure;

  // Before paint, so the first frame is already the starting figure.
  useLayoutEffect(() => {
    const like = { minor, decimals, commas };
    const from = landed.current ?? 0;
    landed.current = minor;
    const unit = 10 ** decimals;
    const durationMs = countUpDurationMs(from / unit, minor / unit);
    if (
      durationMs === 0 ||
      prefersReducedMotion() ||
      (client?.isMutating() ?? 0) > 0
    ) {
      setShown(null);
      return;
    }
    setShown(formatFigure(from, like));
    let frame = 0;
    let started: number | null = null;
    const step = (now: number) => {
      started ??= now;
      const elapsed = now - started;
      if (elapsed >= durationMs) {
        setShown(null);
        return;
      }
      setShown(formatFigure(minorAt(from, minor, elapsed, durationMs), like));
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [client, minor, decimals, commas]);

  if (shown === null) return <>{text}</>;
  return (
    <>
      <span aria-hidden="true">{shown}</span>
      <span className="sr-only">{text}</span>
    </>
  );
}
