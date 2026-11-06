"use client";

import { useCallback, useEffect, useRef, type Ref } from "react";

import { refusalWords } from "../ui/refusal";

/** Where one part's Try again sends focus (#5281). */
type TryAgainPlace = {
  /**
   * The part's heading (tabIndex -1), or the panel the part sits in: focus
   * waits here while the read runs, and lands here when the read brings the
   * part back or fails again.
   */
  home: () => HTMLElement | null;
  /** The part's refusal words, drawn when the read came back refused (403). */
  words: () => HTMLElement | null;
};

/**
 * Focus after a Try again in the kit's Could not load block, for every part
 * of page 44 (rule 8; #5281 follow-ups L1 to L3). The block takes the pressed
 * button away: at once when the failed read had nothing cached (TanStack puts
 * a read with no data back to pending, so the loading blocks take its place),
 * else when the read answers. So focus that falls to the page body waits on
 * the part's home while the read runs. Once the read answers, focus on the
 * body, or still waiting on the home, goes to the part's refusal words when
 * the read was refused, else to its home. Focus the admin has moved since
 * stays where it is, and a Try again still on the page keeps it.
 *
 * The press is forgotten as soon as its read answers, wherever focus is
 * then, so a later read nobody asked for takes no focus (#5281 L2).
 *
 * `fetching` is the part's read in flight (TanStack `isFetching`). Call the
 * returned function from Try again, with the part's place, before the read
 * starts.
 */
export function useTryAgainFocus(fetching: boolean) {
  // The place whose Try again was pressed, until the read it started answers.
  const pressed = useRef<TryAgainPlace | null>(null);
  // Where focus was put to wait while that read runs.
  const waiting = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const place = pressed.current;
    if (place === null) return;
    const active = document.activeElement;
    // Focus is ours to move when it fell to the body or still waits where it was put.
    const free =
      active === null || active === document.body || active === waiting.current;
    if (fetching) {
      if (!free) return;
      waiting.current = place.home();
      waiting.current?.focus();
      return;
    }
    pressed.current = null;
    waiting.current = null;
    if (free) (place.words() ?? place.home())?.focus();
  }, [fetching]);

  return useCallback((place: TryAgainPlace) => {
    pressed.current = place;
  }, []);
}

/**
 * A refused read's words, with no Try again: asking again cannot change the
 * answer. A 403 with no words reads the plain no-permission line (#5363).
 * They can take focus (tabIndex -1: no Tab stop), for when they answer a Try
 * again.
 */
export function RefusalWords({
  error,
  ref,
}: {
  error: unknown;
  ref: Ref<HTMLParagraphElement>;
}) {
  return (
    <p ref={ref} tabIndex={-1} className="text-ggc-body text-ggc-ink-muted m-0">
      {refusalWords(error)}
    </p>
  );
}
