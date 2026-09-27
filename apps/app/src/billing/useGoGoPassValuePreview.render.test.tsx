import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The paywall's personal value card (brief section 3, slice A5): the member's
 * own trailing history from GET /customer-billing/gogopass/value-preview,
 * read only for a signed-in member who can buy, parsed by the shared
 * contract. Nothing real to show, a malformed body or a failed request all
 * mean "no card". `settled` tells the paywall when the answer is in, so its
 * view event reports value_card_shown truthfully.
 */

const harness = vi.hoisted(() => ({
  env: { accountDataSource: "backend", apiUrl: "https://api.example.test" },
  get: vi.fn(),
  session: { _id: "account-a", access_token: "account-a-token" } as
    | { _id: string; access_token: string }
    | null,
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: vi.fn(async () => ({ get: harness.get, post: vi.fn() })),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => harness.session,
}));
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => harness.env,
}));

import { useGoGoPassValuePreview } from "./useGoGoPassValuePreview";

const PREVIEW = {
  currency: "THB",
  questAwardCount: 3,
  questBonusPoints: 340,
  windowDays: 90,
  windowEndAt: "2026-09-27T00:00:00.000Z",
  windowStartAt: "2026-06-29T00:00:00.000Z",
  withdrawFeeSavingsSatang: 6_000,
  withdrawFeeWaiverCount: 3,
};

function renderPreview(enabled: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return renderHook(({ on }) => useGoGoPassValuePreview(on), {
    initialProps: { on: enabled },
    wrapper,
  });
}

beforeEach(() => {
  harness.get.mockReset();
  harness.env = { accountDataSource: "backend", apiUrl: "https://api.example.test" };
  harness.session = { _id: "account-a", access_token: "account-a-token" };
});

describe("useGoGoPassValuePreview", () => {
  it("reads nothing until the member can buy, and has nothing to wait for", async () => {
    const hook = renderPreview(false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(harness.get).not.toHaveBeenCalled();
    expect(hook.result.current).toEqual({ preview: null, settled: true });
  });

  it("is unsettled while the request is in flight", async () => {
    let answer!: (body: unknown) => void;
    harness.get.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const hook = renderPreview(true);
    await waitFor(() => expect(harness.get).toHaveBeenCalledTimes(1));
    expect(hook.result.current).toEqual({ preview: null, settled: false });

    answer({ preview: PREVIEW });
    await waitFor(() => expect(hook.result.current).toEqual({ preview: PREVIEW, settled: true }));
  });

  it("reads the member's own preview, bound to the session, and returns the contract's parsed copy", async () => {
    harness.get.mockResolvedValue({ preview: { ...PREVIEW, untrusted: "dropped" } });
    const hook = renderPreview(true);

    await waitFor(() => expect(hook.result.current).toEqual({ preview: PREVIEW, settled: true }));
    expect(harness.get).toHaveBeenCalledWith("/customer-billing/gogopass/value-preview", {
      expectedSessionIdentity: { accessToken: "account-a-token", accountId: "account-a" },
    });
  });

  it.each([
    ["no history", { preview: null }],
    ["a malformed body", { preview: { currency: "USD", windowDays: 90 } }],
    ["a body without preview", { unexpected: true }],
  ])("returns no preview for %s", async (_label, body) => {
    harness.get.mockResolvedValue(body);
    const hook = renderPreview(true);
    await waitFor(() => expect(hook.result.current).toEqual({ preview: null, settled: true }));
    expect(harness.get).toHaveBeenCalledTimes(1);
  });

  it("returns no preview when the request fails (rate limit, offline)", async () => {
    harness.get.mockRejectedValue(new Error("429"));
    const hook = renderPreview(true);
    await waitFor(() => expect(hook.result.current).toEqual({ preview: null, settled: true }));
    expect(harness.get).toHaveBeenCalledTimes(1);
  });

  it("never reads without a signed-in session or outside backend mode", async () => {
    harness.session = null;
    renderPreview(true);
    harness.session = { _id: "account-a", access_token: "account-a-token" };
    harness.env = { accountDataSource: "fixtures", apiUrl: "https://api.example.test" };
    renderPreview(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(harness.get).not.toHaveBeenCalled();
  });
});
