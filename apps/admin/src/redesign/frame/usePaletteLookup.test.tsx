// @vitest-environment happy-dom
/**
 * The palette's lookup hook (#5796, slice 2b): a typed text becomes at most
 * one request after it rests, a request the admin has typed past is
 * cancelled, a late answer for old text is never drawn, and a refusal or a
 * rate limit holds the next lookups instead of repeating them.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AdminV2LookupResponse } from "@gogocash/contracts";

import { httpFailure } from "../testing/errorKit";

const api = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock("@/lib/api/adminV2SharedApi", () => ({
  lookupMembersAndRecords: api.lookup,
}));

import { PALETTE_LOOKUP_DEBOUNCE_MS } from "./paletteLookupModel";
import { usePaletteLookup } from "./usePaletteLookup";

const ANSWER_A: AdminV2LookupResponse = {
  members: [],
  membersMore: false,
  records: [],
  recordsMore: true,
  orderNumbersUnavailable: false,
};
const ANSWER_B: AdminV2LookupResponse = { ...ANSWER_A, recordsMore: false };

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type Call = {
  q: string;
  signal: AbortSignal;
  answer: Deferred<AdminV2LookupResponse>;
};
let calls: Call[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  calls = [];
  api.lookup.mockReset();
  api.lookup.mockImplementation(
    (q: string, options: { signal: AbortSignal }) => {
      const answer = deferred<AdminV2LookupResponse>();
      calls.push({ q, signal: options.signal, answer });
      return answer.promise;
    },
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function setup(typed: string, enabled = true) {
  return renderHook(
    (props: { typed: string; enabled: boolean }) =>
      usePaletteLookup(props.typed, props.enabled),
    { initialProps: { typed, enabled } },
  );
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function settle(run: () => void) {
  await act(async () => {
    run();
  });
}

describe("the lookup hook: when it asks", () => {
  it("asks for nothing below the minimum, above the maximum, with a control character, or when it may not", async () => {
    const hook = setup("so");
    expect(hook.result.current.lookup).toEqual({ status: "idle" });
    for (const typed of [
      "ab",
      "   ",
      "a".repeat(121),
      `som${String.fromCharCode(7)}chai`,
    ]) {
      hook.rerender({ typed, enabled: true });
      await advance(1000);
      expect(hook.result.current.lookup).toEqual({ status: "idle" });
    }
    hook.rerender({ typed: "somchai", enabled: false });
    await advance(1000);
    expect(hook.result.current.lookup).toEqual({ status: "idle" });
    expect(api.lookup).not.toHaveBeenCalled();
  });

  it("shows loading at once for text worth a lookup, and asks once the text has rested, with the trimmed text and a live signal", async () => {
    const hook = setup("  somchai ");
    expect(hook.result.current.lookup).toEqual({ status: "loading" });
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS - 1);
    expect(api.lookup).not.toHaveBeenCalled();
    await advance(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].q).toBe("somchai");
    expect(calls[0].signal.aborted).toBe(false);
    expect(hook.result.current.lookup).toEqual({ status: "loading" });
    await settle(() => calls[0].answer.resolve(ANSWER_A));
    expect(hook.result.current.lookup).toEqual({
      status: "ready",
      answer: ANSWER_A,
    });
  });

  it("asks once, for the final text, when the admin types on inside the wait", async () => {
    const hook = setup("som");
    await advance(100);
    hook.rerender({ typed: "somc", enabled: true });
    await advance(100);
    hook.rerender({ typed: "somch", enabled: true });
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
    expect(calls.map((call) => call.q)).toEqual(["somch"]);
  });
});

describe("the lookup hook: cancelling and stale answers", () => {
  it("cancels the request the admin has typed past, and never draws its late answer", async () => {
    const hook = setup("somc");
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
    expect(calls).toHaveLength(1);
    hook.rerender({ typed: "somch", enabled: true });
    expect(calls[0].signal.aborted).toBe(true);
    // The old answer lands while the new text is still waiting: it is not drawn.
    await settle(() => calls[0].answer.resolve(ANSWER_A));
    expect(hook.result.current.lookup).toEqual({ status: "loading" });
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
    expect(calls.map((call) => call.q)).toEqual(["somc", "somch"]);
    await settle(() => calls[1].answer.resolve(ANSWER_B));
    expect(hook.result.current.lookup).toEqual({
      status: "ready",
      answer: ANSWER_B,
    });
  });

  it("does not let an old answer that lands last replace the new one", async () => {
    const hook = setup("somc");
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
    hook.rerender({ typed: "somch", enabled: true });
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
    await settle(() => calls[1].answer.resolve(ANSWER_B));
    await settle(() => calls[0].answer.resolve(ANSWER_A));
    expect(hook.result.current.lookup).toEqual({
      status: "ready",
      answer: ANSWER_B,
    });
  });

  it("never shows the rows of earlier text for the text now typed: it is loading again at once", async () => {
    const hook = setup("somc");
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
    await settle(() => calls[0].answer.resolve(ANSWER_A));
    expect(hook.result.current.lookup.status).toBe("ready");
    // Typing on, however briefly, takes the old rows away: Enter must never
    // open a row that no longer matches what is in the box.
    hook.rerender({ typed: "somch", enabled: true });
    expect(hook.result.current.lookup).toEqual({ status: "loading" });
  });

  it("does not read its own cancel as a failure: the shared client rewrites it into a network error", async () => {
    const hook = setup("somc");
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
    hook.rerender({ typed: "somch", enabled: true });
    // Back to the cancelled text before the new wait ends, so that request's
    // q matches the box again. A check on the error text stays loading either
    // way; only the signal distinguishes this cancel from a real failure.
    hook.rerender({ typed: "somc", enabled: true });
    await settle(() =>
      calls[0].answer.reject(
        new Error(
          "Couldn't reach the server. Check your connection and try again.",
        ),
      ),
    );
    expect(hook.result.current.lookup).toEqual({ status: "loading" });
  });

  it("does not draw the failure of a request it cancelled when the text comes back to what it was", async () => {
    const hook = setup("somc");
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
    // Typed past and back before the new wait ends: the cancelled request's
    // answer would match the text in the box again, so only its own signal
    // can tell it apart.
    hook.rerender({ typed: "somch", enabled: true });
    hook.rerender({ typed: "somc", enabled: true });
    await settle(() =>
      calls[0].answer.reject(
        new Error(
          "Couldn't reach the server. Check your connection and try again.",
        ),
      ),
    );
    expect(hook.result.current.lookup).toEqual({ status: "loading" });
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
    expect(calls.map((call) => call.q)).toEqual(["somc", "somc"]);
    await settle(() => calls[1].answer.resolve(ANSWER_B));
    expect(hook.result.current.lookup).toEqual({
      status: "ready",
      answer: ANSWER_B,
    });
  });

  it("cancels the wait and the request when the palette closes", async () => {
    const early = setup("somchai");
    early.unmount();
    await advance(1000);
    expect(api.lookup).not.toHaveBeenCalled();

    const late = setup("somchai");
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
    expect(calls).toHaveLength(1);
    late.unmount();
    expect(calls[0].signal.aborted).toBe(true);
  });
});

describe("the lookup hook: failures", () => {
  it("holds the failure as the client rejected it, the same object, so the kit reads its words", async () => {
    const hook = setup("somchai");
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
    const failure = httpFailure(500, "Lookup backend unavailable");
    await settle(() => calls[0].answer.reject(failure));
    const { lookup } = hook.result.current;
    expect(lookup.status).toBe("error");
    expect(lookup.status === "error" && lookup.error).toBe(failure);
  });

  it("asks again for the same text when Try again is pressed", async () => {
    const hook = setup("somchai");
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
    await settle(() => calls[0].answer.reject(httpFailure(500, "Down")));
    expect(hook.result.current.lookup.status).toBe("error");
    act(() => hook.result.current.retry());
    expect(hook.result.current.lookup).toEqual({ status: "loading" });
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
    expect(calls.map((call) => call.q)).toEqual(["somchai", "somchai"]);
    await settle(() => calls[1].answer.resolve(ANSWER_A));
    expect(hook.result.current.lookup.status).toBe("ready");
  });

  it("asks again with no Try again when the admin types on after a failure", async () => {
    const hook = setup("somc");
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
    await settle(() => calls[0].answer.reject(httpFailure(503, "Busy")));
    hook.rerender({ typed: "somch", enabled: true });
    expect(hook.result.current.lookup).toEqual({ status: "loading" });
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
    expect(calls.map((call) => call.q)).toEqual(["somc", "somch"]);
  });

  it("stops asking for the rest of the session after a refusal: more typing repeats nothing", async () => {
    const hook = setup("somc");
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
    const refusal = httpFailure(403, "Your role cannot look this up");
    await settle(() => calls[0].answer.reject(refusal));

    hook.rerender({ typed: "somch", enabled: true });
    await advance(5 * PALETTE_LOOKUP_DEBOUNCE_MS);
    expect(calls).toHaveLength(1);
    const { lookup } = hook.result.current;
    expect(lookup.status === "error" && lookup.error).toBe(refusal);

    // Clearing the text clears the line; typing again brings the same refusal back, with no new request.
    hook.rerender({ typed: "", enabled: true });
    expect(hook.result.current.lookup).toEqual({ status: "idle" });
    hook.rerender({ typed: "somchai", enabled: true });
    await advance(5 * PALETTE_LOOKUP_DEBOUNCE_MS);
    expect(calls).toHaveLength(1);
    const again = hook.result.current.lookup;
    expect(again.status === "error" && again.error).toBe(refusal);
  });

  it("holds the next text through a rate limit, keeps the line for the kit's countdown, and asks for the text then typed when the wait is over", async () => {
    const hook = setup("somc");
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
    const limited = httpFailure(429, "Too many lookups", {
      "retry-after": "5",
    });
    await settle(() => calls[0].answer.reject(limited));

    hook.rerender({ typed: "somch", enabled: true });
    await advance(5 * PALETTE_LOOKUP_DEBOUNCE_MS);
    expect(calls).toHaveLength(1);
    // The same object stays, so the kit's wait is not started again.
    const held = hook.result.current.lookup;
    expect(held.status === "error" && held.error).toBe(limited);

    // The text is cleared inside the wait: the line stays, so its countdown can finish.
    hook.rerender({ typed: "", enabled: true });
    const cleared = hook.result.current.lookup;
    expect(cleared.status === "error" && cleared.error).toBe(limited);

    hook.rerender({ typed: "somchai", enabled: true });
    // The kit calls retry when the wait ends.
    act(() => hook.result.current.retry());
    expect(hook.result.current.lookup).toEqual({ status: "loading" });
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
    expect(calls.map((call) => call.q)).toEqual(["somc", "somchai"]);
  });
});
