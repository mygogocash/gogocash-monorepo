// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  list: vi.fn(),
  approve: vi.fn(),
  cancel: vi.fn(),
}));

vi.mock("@/lib/notificationCampaignApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/notificationCampaignApi")>()),
  fetchAdminNotificationCampaigns: h.list,
  approveNotificationCampaign: h.approve,
  cancelNotificationCampaign: h.cancel,
}));

import { makeQueryClient } from "@/lib/query/queryClient";

import { useCampaignList, useCampaignWrites } from "./useCampaignsData";

const EMPTY_LIST = {
  campaigns: [],
  sendingEnabled: true,
  inboxEnabled: false,
  promoUpdatesEnabled: false,
};

function wrapperFor(client: ReturnType<typeof makeQueryClient>) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useCampaignsData (#4239)", () => {
  it("reads the list from the server on every mount, even with a copy in the cache", async () => {
    const client = makeQueryClient();
    h.list.mockResolvedValue(EMPTY_LIST);
    const first = renderHook(() => useCampaignList("TH"), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(first.result.current.isSuccess).toBe(true));
    first.unmount();
    renderHook(() => useCampaignList("TH"), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(h.list).toHaveBeenCalledTimes(2));
    expect(h.list).toHaveBeenLastCalledWith("TH");
  });

  it("runs writes one at a time: a cancel waits until the approval answers", async () => {
    const client = makeQueryClient();
    let answer!: (value: unknown) => void;
    h.approve.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    h.cancel.mockResolvedValue({
      id: "cmp-0002-bbbbbbbb",
      name: "Two",
      status: "cancelled",
    });
    const { result } = renderHook(() => useCampaignWrites("TH"), {
      wrapper: wrapperFor(client),
    });
    act(() => {
      result.current.approve.mutate({
        id: "cmp-0001-aaaaaaaa",
        shownVersion: "2026-11-01T03:00:00.000Z",
      });
      result.current.cancel.mutate("cmp-0002-bbbbbbbb");
    });
    await waitFor(() =>
      expect(h.approve).toHaveBeenCalledWith(
        "cmp-0001-aaaaaaaa",
        "2026-11-01T03:00:00.000Z",
        "TH",
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(h.cancel).not.toHaveBeenCalled();
    await act(async () => {
      answer({ id: "cmp-0001-aaaaaaaa", name: "One", status: "draft" });
    });
    await waitFor(() =>
      expect(h.cancel).toHaveBeenCalledWith("cmp-0002-bbbbbbbb", "TH"),
    );
  });
});
