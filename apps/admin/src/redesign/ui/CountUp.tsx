"use client";

import { QueryClientContext } from "@tanstack/react-query";
import {
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import {
  countUpDurationMs,
  formatFigure,
  minorAt,
  parseFigure,
  type Figure,
} from "./countUpModel";

const REDUCED = "(prefers-reduced-motion: reduce)";

// Page views whose figures have shown in this tab, by path and query, so each
// view of a page (Brands in one country, then another) counts once. A view
// counts its totals on the first visit only; coming back draws them at once.
const countedPages = new Set<string>();

// The visit now on screen. Whether it is a page's first visit is decided once,
// when its first frame appears, and every frame that appears during the visit
// shares it, so totals that mount once their data loads still count. A visit
// ends on another path, or once no frame has been on screen for a task (a
// remount, and React's development double run, come back in the same task).
type Visit = { path: string; first: boolean; ended: boolean };
let visit: Visit | null = null;
let framesOnScreen = 0;

/** Tests only: forget which pages have counted. */
export function resetCountUp() {
  countedPages.clear();
  visit = null;
  framesOnScreen = 0;
}

// Read in a layout effect: the router moves the URL before layout effects
// run, but after render.
function pageView(): string {
  return typeof window === "undefined"
    ? ""
    : window.location.pathname + window.location.search;
}

function currentVisit(): Visit {
  const path = pageView();
  if (visit === null || visit.ended || visit.path !== path) {
    visit = { path, first: !countedPages.has(path), ended: false };
    countedPages.add(path);
  }
  return visit;
}

function frameShown() {
  currentVisit();
  framesOnScreen += 1;
}

function frameGone() {
  framesOnScreen -= 1;
  if (framesOnScreen > 0) return;
  queueMicrotask(() => {
    if (framesOnScreen === 0 && visit) visit.ended = true;
  });
}

/**
 * A summary frame's number, counting to its value (the owner's review, 6 Dec 2026,
 * item A, `motion-extras` piece). It counts from 0 once, when the figure
 * first shows on a page's first visit in this tab, over 0.6 to 0.9 s. A
 * return visit draws it at once. A later change is drawn at once: some saves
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
  // The figure this frame counts, once. It lives here, above the numeric
  // branch, so a figure that passes through "—" (a reload) does not count
  // again. React's development double run of an effect replays the same
  // figure, which still counts; a different figure after it is drawn at once.
  const once = useRef<Once | null>(null);
  // On screen from here, "—" included, so a figure that loads later through
  // "—" still belongs to the visit.
  useLayoutEffect(() => {
    frameShown();
    return frameGone;
  }, []);
  const text =
    typeof value === "number" || typeof value === "string"
      ? String(value)
      : null;
  const figure = text === null ? null : parseFigure(text);
  if (text === null || figure === null) return <>{value}</>;
  return <CountingFigure text={text} figure={figure} once={once} />;
}

// `replay`: the figure part whose count was just cut short in this same task.
// Only React's development double run of an effect re-runs that same part, and
// only that part may start the count again; a new part (after a dash) may not.
type Once = { text: string; landed: boolean; replay: object | null };

function CountingFigure({
  text,
  figure,
  once,
}: {
  text: string;
  figure: Figure;
  once: RefObject<Once | null>;
}) {
  const client = useContext(QueryClientContext);
  // This part's own token: Strict Mode's replay keeps it, a remount does not.
  const self = useRef<object>({});
  // The moving digits, tagged with the figure they count to; digits for any
  // other figure are stale and never drawn.
  const [shown, setShown] = useState<{ text: string; digits: string } | null>(
    null,
  );
  const { minor, decimals, commas } = figure;

  // Before paint, so the first frame is already the starting figure.
  useLayoutEffect(() => {
    once.current ??= { text, landed: false, replay: null };
    const mine = once.current;
    // A child's layout effect runs before its parent's: this may start the visit.
    const first =
      currentVisit().first &&
      mine.text === text &&
      (!mine.landed || mine.replay === self.current);
    mine.replay = null;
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
      return;
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the starting digits must be on screen before paint, or the final figure flashes first
    setShown({ text, digits: formatFigure(0, like) });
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
      setShown({
        text,
        digits: formatFigure(minorAt(0, minor, elapsed, durationMs), like),
      });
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
      // A count left unfinished is over: its digits must never come back if
      // the figure returns to the one it was counting to.
      // A count that started is the one count, even cut short before its
      // first frame: the starting digits were already drawn. Only a re-run in
      // this same task by this same part (Strict Mode's mount replay) may
      // start it again.
      if (!done) {
        setShown(null);
        mine.landed = true;
        const token = self.current;
        mine.replay = token;
        queueMicrotask(() => {
          if (mine.replay === token) mine.replay = null;
        });
      }
      done = true;
      cancelAnimationFrame(frame);
      media?.removeEventListener?.("change", onMotion);
      unsubscribe?.();
    };
  }, [client, once, text, minor, decimals, commas]);

  if (shown === null || shown.text !== text) return <>{text}</>;
  return (
    <>
      <span aria-hidden="true">{shown.digits}</span>
      <span className="sr-only">{text}</span>
    </>
  );
}
