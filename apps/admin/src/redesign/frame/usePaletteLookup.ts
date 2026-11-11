"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import type { AdminV2LookupResponse } from "@gogocash/contracts";

import { lookupMembersAndRecords } from "@/lib/api/adminV2SharedApi";

import { describeError } from "../ui/errorCases";
import { isRefusal } from "../ui/refusal";
import { PALETTE_LOOKUP_DEBOUNCE_MS, lookupQuery } from "./paletteLookupModel";

/** What the palette draws for its lookup. `error` is the caught value, never copied. */
export type PaletteLookup =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; answer: AdminV2LookupResponse }
  | { status: "error"; error: unknown };

type Settled =
  { ok: true; answer: AdminV2LookupResponse } | { ok: false; error: unknown };

/** One settled lookup, with the text and the attempt it answered. */
type Result = { q: string; attempt: number; settled: Settled };

/**
 * What a failure does to the lookups that follow it. A refusal (403) cannot
 * change by typing or by trying again, so no more lookups go out while the
 * palette is open. A rate limit (429) holds them until the error kit's own
 * wait ends and calls `retry`; the line stays up, even when the text is
 * cleared, so that countdown can finish.
 */
type Hold = "refused" | "waiting" | null;

function holdOf(result: Result | null, attempt: number): Hold {
  if (result === null || result.settled.ok || result.attempt !== attempt) {
    return null;
  }
  const { error } = result.settled;
  if (isRefusal(error)) return "refused";
  return describeError(error, { op: "read" }).kind === "rateLimited"
    ? "waiting"
    : null;
}

/**
 * The palette's member and record lookup (#5796, slice 2b).
 *
 * - The typed text is asked for only when the server would accept it
 *   (`lookupQuery`), only when the admin's menu may (`enabled`), and only after
 *   it has rested for `PALETTE_LOOKUP_DEBOUNCE_MS`. `loading` shows from the
 *   first typed character, so "nothing found" is never drawn for text that has
 *   not been asked for yet.
 * - Typing on cancels the request in flight (`AbortController`), and an answer
 *   is drawn only for the text and attempt it was asked for, so a late answer
 *   for old text is never shown, whether or not the server heard the cancel.
 * - The shared client rewrites a cancel into a generic "couldn't reach the
 *   server" error. A cancel is therefore judged by this hook's own signal,
 *   never by the error it rejected with.
 * - Nothing is kept: no cache, no storage. The text and the answer live in
 *   this component's state and go when the palette closes.
 */
export function usePaletteLookup(
  typed: string,
  enabled: boolean,
): { lookup: PaletteLookup; retry: () => void } {
  const q = enabled ? lookupQuery(typed) : null;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const hold = useMemo(() => holdOf(result, attempt), [result, attempt]);

  useEffect(() => {
    if (q === null || hold !== null) return;
    const controller = new AbortController();
    const run = async () => {
      try {
        const answer = await lookupMembersAndRecords(q, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setResult({ q, attempt, settled: { ok: true, answer } });
      } catch (error) {
        if (controller.signal.aborted) return;
        setResult({ q, attempt, settled: { ok: false, error } });
      }
    };
    const timer = setTimeout(() => void run(), PALETTE_LOOKUP_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [q, attempt, hold]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const lookup = useMemo((): PaletteLookup => {
    const failure =
      result !== null && !result.settled.ok ? result.settled : null;
    // A rate limit's line stays up with no text, for the kit's countdown.
    if (hold === "waiting" && failure) {
      return { status: "error", error: failure.error };
    }
    if (q === null) return { status: "idle" };
    if (hold === "refused" && failure) {
      return { status: "error", error: failure.error };
    }
    if (result !== null && result.q === q && result.attempt === attempt) {
      return result.settled.ok
        ? { status: "ready", answer: result.settled.answer }
        : { status: "error", error: result.settled.error };
    }
    return { status: "loading" };
  }, [q, attempt, hold, result]);

  return { lookup, retry };
}
