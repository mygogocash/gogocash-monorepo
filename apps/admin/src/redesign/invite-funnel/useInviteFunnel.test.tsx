// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ getReferralFunnel: vi.fn() }));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getReferralFunnel: api.getReferralFunnel,
}));

import { boardFunnel } from "./inviteFunnelFixtures";
import { useInviteFunnel } from "./useInviteFunnel";

function Probe({ range }: { range: "7d" | "30d" | "90d" }) {
  const query = useInviteFunnel(range);
  if (query.isSuccess) return <p>{`steps ${query.data.steps.length}`}</p>;
  if (query.isError) return <p>read failed</p>;
  return <p>waiting</p>;
}

function renderProbe(range: "7d" | "30d" | "90d") {
  // No retry default on this client, so the hook's own setting is what runs.
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <Probe range={range} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useInviteFunnel (#4235)", () => {
  it("reads the funnel for the period it is given, through the classic page's client", async () => {
    api.getReferralFunnel.mockResolvedValue(boardFunnel());
    renderProbe("7d");
    expect(await screen.findByText("steps 10")).toBeInTheDocument();
    expect(api.getReferralFunnel).toHaveBeenCalledTimes(1);
    expect(api.getReferralFunnel).toHaveBeenCalledWith({ range: "7d" });
  });

  it("does not retry a failed read, so Could not load shows at once", async () => {
    api.getReferralFunnel.mockRejectedValue(new Error("down"));
    renderProbe("30d");
    expect(await screen.findByText("read failed")).toBeInTheDocument();
    expect(api.getReferralFunnel).toHaveBeenCalledTimes(1);
  });
});
