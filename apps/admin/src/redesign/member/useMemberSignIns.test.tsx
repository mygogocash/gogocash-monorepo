// @vitest-environment happy-dom
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeQueryClient } from "@/lib/query/queryClient";

import { useMemberSignIns } from "./useMemberSignIns";

const h = vi.hoisted(() => ({ getMemberSignIns: vi.fn() }));

vi.mock("@/lib/api/adminV2MembersQuestApi", () => ({
  getMemberSignIns: h.getMemberSignIns,
}));

/** The newest sign-in, as the sign-in read sends it (#3478). */
const PAGE = {
  data: [
    {
      at: "2026-10-28T02:15:00.000Z",
      action: "sign_in",
      authMethod: "line",
      ip: "203.0.113.24",
      ipTrusted: true,
      platform: null,
      appVersion: null,
    },
  ],
  meta: { total: 1, page: 1, limit: 7, totalPages: 1 },
};

beforeEach(() => {
  h.getMemberSignIns.mockResolvedValue(PAGE);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** One visit to the hub: the hook mounted under the app's query client. */
function visit(client: QueryClient = makeQueryClient()) {
  // Retries come at once here, so a retry the hook allowed would show in the call count.
  client.setDefaultOptions({
    queries: { ...client.getDefaultOptions().queries, retryDelay: 0 },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useMemberSignIns("u1"), { wrapper });
}

describe("the hub's sign-in read (#3478)", () => {
  it("reads the newest 7 for this member once per visit, and a later visit starts with nothing cached", async () => {
    const client = makeQueryClient();
    const first = visit(client);
    await waitFor(() =>
      expect(first.result.current).toEqual({ state: "ready", rows: PAGE.data }),
    );
    expect(h.getMemberSignIns).toHaveBeenCalledWith("u1", {
      page: 1,
      limit: 7,
    });
    first.unmount();
    // The admin comes back later: the last visit's read has let go by then.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = visit(client);
    expect(second.result.current).toEqual({ state: "loading" });
    await waitFor(() => expect(second.result.current.state).toBe("ready"));
    expect(h.getMemberSignIns).toHaveBeenCalledTimes(2);
  });

  it("a visit that starts while the last one's read is still cached reads again", async () => {
    const client = makeQueryClient();
    const first = visit(client);
    await waitFor(() => expect(first.result.current.state).toBe("ready"));
    first.unmount();
    visit(client);
    await waitFor(() => expect(h.getMemberSignIns).toHaveBeenCalledTimes(2));
  });

  it("a failed read is not retried behind the admin's back", async () => {
    h.getMemberSignIns.mockRejectedValue({
      status: 500,
      data: { statusCode: 500, message: "Internal server error" },
    });
    const hub = visit();
    await waitFor(() => expect(hub.result.current).toEqual({ state: "error" }));
    expect(h.getMemberSignIns).toHaveBeenCalledTimes(1);
  });
});
