// @vitest-environment happy-dom
import type { AdminV2InviteCodeJourneysResponse } from "@gogocash/contracts";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ getInviteCodeJourneys: vi.fn() }));

vi.mock("@/lib/api/adminV2BrandsMarketingApi", () => ({
  getInviteCodeJourneys: api.getInviteCodeJourneys,
}));

import { makeQueryClient } from "@/lib/query/queryClient";
import { renderWithAppQueryClient } from "@/redesign/testing/appQueryClient";

import {
  INVITE_CODE_JOURNEYS_KEY,
  useInviteCodeJourneys,
} from "./useInviteCodeJourneys";

const ANSWER: AdminV2InviteCodeJourneysResponse = {
  code: "GG7N2K",
  window_days: 90,
  since: "2026-08-03T07:20:00.000Z",
  total: 0,
  total_capped: false,
  journeys: [],
};

function Probe({ code }: { code: string | null }) {
  const query = useInviteCodeJourneys(code);
  if (query.isSuccess) return <p>{`answer ${query.data.code}`}</p>;
  if (query.isError) return <p>search failed</p>;
  return <p>waiting</p>;
}

/** `count` readers of the same code; the first keeps its place as more mount. */
function Readers({ count }: { count: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, index) => (
        <Probe key={index} code="GG7N2K" />
      ))}
    </>
  );
}

/** The app's client set to read again on focus, reconnect and every mount. */
function eagerClient() {
  const client = makeQueryClient();
  const defaults = client.getDefaultOptions();
  client.setDefaultOptions({
    ...defaults,
    queries: {
      ...defaults.queries,
      staleTime: 0,
      refetchOnWindowFocus: "always",
      refetchOnReconnect: "always",
      refetchOnMount: "always",
    },
  });
  return client;
}

/**
 * The app's own client (its retry policy, a 30-minute cache), so only the
 * hook's own options keep a member read to one request and drop it after.
 */
function renderProbe(code: string | null) {
  return renderWithAppQueryClient(<Probe code={code} />, makeQueryClient());
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
});

describe("useInviteCodeJourneys: one invite code's journeys, a logged member read (#5402)", () => {
  it("asks nothing before a code is searched", async () => {
    renderProbe(null);
    expect(screen.getByText("waiting")).toBeInTheDocument();
    await act(async () => {});
    expect(api.getInviteCodeJourneys).not.toHaveBeenCalled();
  });

  it("asks once for the searched code, as it was typed", async () => {
    api.getInviteCodeJourneys.mockResolvedValue(ANSWER);
    renderProbe("gg7-n2k");
    expect(await screen.findByText("answer GG7N2K")).toBeInTheDocument();
    expect(api.getInviteCodeJourneys).toHaveBeenCalledTimes(1);
    expect(api.getInviteCodeJourneys).toHaveBeenCalledWith({
      code: "gg7-n2k",
    });
  });

  it.each([
    ["a 500", { status: 500, data: { message: "Internal server error" } }],
    ["a 429", { status: 429, data: { message: "Too many requests" } }],
    ["no answer at all", new Error("Couldn't reach the server.")],
  ])(
    "never retries %s: each request is one more access-log entry",
    async (_what, error) => {
      api.getInviteCodeJourneys.mockRejectedValue(error);
      renderProbe("GG7N2K");
      expect(await screen.findByText("search failed")).toBeInTheDocument();
      await act(async () => {});
      expect(api.getInviteCodeJourneys).toHaveBeenCalledTimes(1);
    },
  );

  it("never reads again by itself, even on a client that refetches on focus, reconnect and mount", async () => {
    api.getInviteCodeJourneys.mockResolvedValue(ANSWER);
    const { rerender } = renderWithAppQueryClient(
      <Probe code="GG7N2K" />,
      eagerClient(),
    );
    expect(await screen.findByText("answer GG7N2K")).toBeInTheDocument();
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    rerender(<Probe code="GG7N2K" />);
    await act(async () => {});
    expect(api.getInviteCodeJourneys).toHaveBeenCalledTimes(1);
  });

  it("a second reader mounting on the same code reads nothing, even on a client that refetches on every mount", async () => {
    api.getInviteCodeJourneys.mockResolvedValue(ANSWER);
    const { rerender } = renderWithAppQueryClient(
      <Readers count={1} />,
      eagerClient(),
    );
    expect(await screen.findByText("answer GG7N2K")).toBeInTheDocument();
    rerender(<Readers count={2} />);
    expect(await screen.findAllByText("answer GG7N2K")).toHaveLength(2);
    await act(async () => {});
    expect(api.getInviteCodeJourneys).toHaveBeenCalledTimes(1);
  });

  it('a write that refreshes every referral read (["admin", "ref"], the inviter repairs) never searches again (#5416 review)', async () => {
    api.getInviteCodeJourneys.mockResolvedValue(ANSWER);
    const { client } = renderProbe("GG7N2K");
    expect(await screen.findByText("answer GG7N2K")).toBeInTheDocument();
    // InviterRepairPanel.tsx and MemberRepairInviter.tsx after a repair.
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["admin", "ref"] });
    });
    await act(async () => {
      await client.refetchQueries();
    });
    expect(screen.getByText("answer GG7N2K")).toBeInTheDocument();
    expect(api.getInviteCodeJourneys).toHaveBeenCalledTimes(1);
  });

  it("keeps nothing once the panel closes: the answer leaves the cache with its last reader", async () => {
    api.getInviteCodeJourneys.mockResolvedValue(ANSWER);
    const { client, unmount } = renderProbe("GG7N2K");
    expect(await screen.findByText("answer GG7N2K")).toBeInTheDocument();
    const cached = () =>
      client
        .getQueryCache()
        .findAll({ queryKey: [...INVITE_CODE_JOURNEYS_KEY] });
    expect(cached()).toHaveLength(1);
    unmount();
    await waitFor(() => expect(cached()).toHaveLength(0));
  });

  it("a new code drops the last code's answer from the cache", async () => {
    api.getInviteCodeJourneys.mockImplementation(
      async ({ code }: { code: string }) => ({ ...ANSWER, code }),
    );
    const { client, rerender } = renderProbe("GG7N2K");
    expect(await screen.findByText("answer GG7N2K")).toBeInTheDocument();
    rerender(<Probe code="MANY64" />);
    expect(await screen.findByText("answer MANY64")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        client
          .getQueryCache()
          .findAll({ queryKey: [...INVITE_CODE_JOURNEYS_KEY] })
          .map((query) => query.queryKey.at(-1)),
      ).toEqual(["MANY64"]),
    );
  });
});
