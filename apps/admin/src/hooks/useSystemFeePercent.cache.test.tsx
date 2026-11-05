// @vitest-environment happy-dom
import { createElement, type ReactNode } from "react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type { ResponseFee } from "@/types/api";

/*
 * #5538: the fee on the app's own query client. `makeQueryClient()` never
 * refetches on mount and keeps an entry for 30 minutes, so a fee changed in
 * Fee Structure was not read again: the next program page showed the old fee
 * and its Cashback draft saved rates with it. Every screen now reads the fee
 * again when it mounts, and counts as pending until that read answers.
 */

const api = vi.hoisted(() => ({ getFee: vi.fn() }));

vi.mock("@/lib/api", () => ({
  apiClient: { getFee: api.getFee },
}));

import { useSystemFeePercent } from "./useSystemFeePercent";

function feeAnswer(system: number): ResponseFee[] {
  return [{ system } as ResponseFee];
}

/** Fee Structure's answer, held until the test lands it. */
function feeOnItsWay() {
  let land: (system: number) => void = () => {};
  let fail: () => void = () => {};
  api.getFee.mockImplementationOnce(
    () =>
      new Promise<ResponseFee[]>((resolve, reject) => {
        land = (system) => resolve(feeAnswer(system));
        fail = () => reject(new Error("fee structure is down"));
      }),
  );
  return { land: (system: number) => land(system), fail: () => fail() };
}

function mountOn(client: QueryClient) {
  return renderHook(() => useSystemFeePercent(), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children),
  });
}

/** A first screen that read the fee and closed, leaving it in the cache. */
async function visitedEarlier(client: QueryClient, system: number) {
  api.getFee.mockResolvedValueOnce(feeAnswer(system));
  const first = mountOn(client);
  await waitFor(() =>
    expect(first.result.current).toEqual({
      feePercent: system,
      isFallback: false,
      isPending: false,
      readFailed: false,
      readAgain: expect.any(Function),
    }),
  );
  first.unmount();
}

describe("useSystemFeePercent on the app's query client (#5538)", () => {
  beforeEach(() => {
    api.getFee.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("given a fee cached by an earlier screen and changed in Fee Structure since > then the next screen reads it again and is pending until the answer", async () => {
    const client = makeTestQueryClient();
    await visitedEarlier(client, 30);

    const fee = feeOnItsWay();
    const next = mountOn(client);
    // Not the cached 30 as if it were still the configured fee.
    expect(next.result.current.isPending).toBe(true);
    expect(api.getFee).toHaveBeenCalledTimes(2);

    fee.land(5);
    await waitFor(() =>
      expect(next.result.current).toEqual({
        feePercent: 5,
        isFallback: false,
        isPending: false,
        readFailed: false,
        readAgain: expect.any(Function),
      }),
    );
  });

  it("given a fee cached by an earlier screen and the read again fails > then the next screen keeps the fee read last and never switches to the 30% fallback", async () => {
    const client = makeTestQueryClient();
    await visitedEarlier(client, 5);

    const fee = feeOnItsWay();
    const seen: number[] = [];
    const next = renderHook(
      () => {
        const answer = useSystemFeePercent();
        seen.push(answer.feePercent);
        return answer;
      },
      {
        wrapper: ({ children }: { children: ReactNode }) =>
          createElement(QueryClientProvider, { client }, children),
      },
    );
    expect(next.result.current.isPending).toBe(true);

    fee.fail();
    await waitFor(() => expect(next.result.current.isPending).toBe(false));
    // #5525: an earlier answer stands in, so this is no failed read: a
    // screen that needs the fee is not held back by it.
    expect(next.result.current).toEqual({
      feePercent: 5,
      isFallback: false,
      isPending: false,
      readFailed: false,
      readAgain: expect.any(Function),
    });
    // The classic editor reconciles its rates on every fee change: a switch
    // to 30 would have recomputed a partner rate the admin had typed.
    expect(seen).not.toContain(30);
  });

  it("given Fee Structure never answered > then the fee is the named 30% fallback", async () => {
    const client = makeTestQueryClient();
    const fee = feeOnItsWay();
    const first = mountOn(client);
    expect(first.result.current.isPending).toBe(true);

    fee.fail();
    await waitFor(() =>
      expect(first.result.current).toEqual({
        feePercent: 30,
        isFallback: true,
        isPending: false,
        readFailed: true,
        readAgain: expect.any(Function),
      }),
    );
  });

  // #5525: a failed read with no answer behind it says so (`readFailed`), so
  // the program page holds Cashback's Edit and offers Try again, which reads
  // Fee Structure again (`readAgain`).
  it("given Fee Structure never answered > then readAgain reads it again: pending while it reads, then the fee it answers and no failed read", async () => {
    const client = makeTestQueryClient();
    const fee = feeOnItsWay();
    const first = mountOn(client);
    fee.fail();
    await waitFor(() => expect(first.result.current.readFailed).toBe(true));

    const again = feeOnItsWay();
    const answered = first.result.current.readAgain();
    await waitFor(() => expect(first.result.current.isPending).toBe(true));
    expect(first.result.current.readFailed).toBe(false);
    expect(api.getFee).toHaveBeenCalledTimes(2);

    again.land(5);
    // #5525 review, L3: it says whether Fee Structure answered.
    await expect(answered).resolves.toBe(true);
    await waitFor(() =>
      expect(first.result.current).toEqual({
        feePercent: 5,
        isFallback: false,
        isPending: false,
        readFailed: false,
        readAgain: expect.any(Function),
      }),
    );
  });

  it("given Fee Structure never answered and readAgain fails too > then it resolves false and the read is still failed", async () => {
    const client = makeTestQueryClient();
    const fee = feeOnItsWay();
    const first = mountOn(client);
    fee.fail();
    await waitFor(() => expect(first.result.current.readFailed).toBe(true));

    const again = feeOnItsWay();
    const answered = first.result.current.readAgain();
    again.fail();

    await expect(answered).resolves.toBe(false);
    await waitFor(() => expect(first.result.current.readFailed).toBe(true));
  });

  it("given a Fee Structure answer with no usable fee > then the fee is the named 30% fallback, but no failed read", async () => {
    const client = makeTestQueryClient();
    api.getFee.mockResolvedValueOnce(feeAnswer(140));
    const first = mountOn(client);

    await waitFor(() =>
      expect(first.result.current).toEqual({
        feePercent: 30,
        isFallback: true,
        isPending: false,
        readFailed: false,
        readAgain: expect.any(Function),
      }),
    );
  });

  it("given two screens open together > then they share one read", async () => {
    const client = makeTestQueryClient();
    api.getFee.mockResolvedValue(feeAnswer(5));

    const one = mountOn(client);
    const two = mountOn(client);
    await waitFor(() => expect(one.result.current.feePercent).toBe(5));
    await waitFor(() => expect(two.result.current.feePercent).toBe(5));
    expect(api.getFee).toHaveBeenCalledTimes(1);
  });
});
