// @vitest-environment happy-dom
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { makeQueryClient } from "@/lib/query/queryClient";
import { questListQueryKey } from "@/lib/query/questQueries";
import type { ResponseQuestDate } from "@/types/quest";

import {
  noteUnread,
  noteWriteFailure,
  releaseWrite,
  settleWrites,
  useHeldWrite,
  useNeedsRead,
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

  it("a read after the list query was dropped and made again ends the unread lock", async () => {
    const client = makeQueryClient();
    let rows: ResponseQuestDate[] = [BASE];
    const read = () =>
      client.fetchQuery({
        queryKey: questListQueryKey,
        queryFn: async () => rows,
        staleTime: 0,
      });
    await read();
    await read();
    const { result } = renderHook(() => useNeedsRead("q1"), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    act(() => noteUnread(client, "q1"));
    expect(result.current).toBe(true);
    // The cache drops the list; the new query starts its count again.
    act(() => client.removeQueries({ queryKey: questListQueryKey }));
    expect(result.current).toBe(true);
    rows = [{ ...BASE }];
    await act(async () => {
      await read();
    });
    expect(result.current).toBe(false);
  });
});
