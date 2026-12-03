// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { ResponseQuestDate } from "@/types/quest";

import {
  noteWriteFailure,
  releaseWrite,
  settleWrites,
  useHeldWrite,
  type HeldWrite,
} from "./editQuestHeld";

const BASE = { _id: "q1" } as ResponseQuestDate;
const NO_ANSWER = new Error("timeout of 30000ms exceeded");

afterEach(() => settleWrites("q1"));

describe("editQuestHeld", () => {
  it("holds only a save that may have gone through", () => {
    const { result } = renderHook(() => useHeldWrite("q1"));
    const refused = Object.assign(new Error("No"), {
      isAxiosError: true,
      response: { status: 403, data: { message: "No" }, headers: {} },
    });
    act(() =>
      noteWriteFailure(
        "q1",
        { step: "general", base: BASE, draft: 1 },
        refused,
      ),
    );
    expect(result.current).toBeNull();
    act(() =>
      noteWriteFailure(
        "q1",
        { step: "general", base: BASE, draft: 1 },
        NO_ANSWER,
      ),
    );
    expect(result.current?.draft).toBe(1);
  });

  it("a check that began before a newer unclear save does not release it", () => {
    const { result } = renderHook(() => useHeldWrite("q1"));
    act(() =>
      noteWriteFailure(
        "q1",
        { step: "general", base: BASE, draft: 1 },
        NO_ANSWER,
      ),
    );
    const checked = result.current as HeldWrite;
    // Sent again while the check ran, and again no answer.
    act(() => noteWriteFailure("q1", checked, NO_ANSWER));
    act(() => releaseWrite("q1", checked));
    expect(result.current).not.toBeNull();
    act(() => releaseWrite("q1", result.current as HeldWrite));
    expect(result.current).toBeNull();
  });
});
