// @vitest-environment happy-dom
/**
 * The classic Commission Management tab (Offers management): "Run
 * optimization now" asks Get best rate (`POST
 * /admin/commission-management/fetch-best`) and shows its answer.
 *
 * #5491 review round 2 (L4): Get best rate answers 0 when no partner rate is
 * a plain percent (#5125), for rows such as "Up to 12%" too. That is not "the
 * partner pays 0%": the tab shows no rate and asks for a check by hand, with
 * no success toast, as the redesign Commission page does.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const http = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
}));
vi.mock("@/lib/axios/client", () => ({ default: http }));

// Callable as well: the 0 answer calls `toast(message, { icon })`.
const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
);
vi.mock("react-hot-toast", () => ({ default: toast }));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) => permission === "brands:manage",
  }),
}));
// The catalogue panel has its own queries and tests.
vi.mock("@/components/commission/AffiliateCatalogPanel", () => ({
  default: () => null,
}));

import CommissionManagementClient from "./CommissionManagementClient";

const NETWORKS = [
  {
    id: "involve_asia",
    name: "Involve Asia",
    connected: true,
    shortDescription: "Offers",
  },
];

const PROGRAM = {
  id: "o1",
  name: "Shopee TH",
  merchantId: 101,
  currency: "THB",
  partnerRates: ["Up to 12%"],
  adminCommission: 3.5,
  maxCap: 500,
  partnerMaxCap: null,
  trackingLink: "https://partner.example/track",
  appDeeplink: "https://gogocash.app/go/shopee",
  affiliateNetworkId: "involve_asia",
  affiliateNetworkName: "Involve Asia",
};

const BEST = {
  bestRatePercent: 4.2857,
  currency: "THB",
  suggestedDeeplink: "https://gogocash.app/go/shopee-best",
  trackingModel: "CPS",
  partnerRates: ["4.2857%", "Up to 12%"],
  offerName: "Shopee TH",
  affiliateNetworkId: "involve_asia",
  affiliateNetworkName: "Involve Asia",
  partnerMaxCap: null,
  adminMaxCap: null,
};

const NO_PLAIN_PERCENT =
  "No partner rate is a plain percent. Check the partner terms by hand.";

function renderTab() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CommissionManagementClient embedded />
    </QueryClientProvider>,
  );
}

async function runOptimization() {
  const user = userEvent.setup();
  const run = await screen.findByRole("button", {
    name: "Run optimization now",
  });
  await waitFor(() => expect(run).toBeEnabled());
  await user.click(run);
  return screen.findByText(/Latest optimization/);
}

/** The "Best cashback" card of the latest run. */
function bestCashbackCard(): HTMLElement {
  return screen.getByText("Best cashback").parentElement!;
}

describe("CommissionManagementClient: Get best rate's answer", () => {
  beforeEach(() => {
    http.get.mockImplementation((path: string) =>
      Promise.resolve({
        data: {
          data: path.endsWith("/networks") ? NETWORKS : [PROGRAM],
        },
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows the partner rate exactly as answered, with a success toast", async () => {
    http.post.mockResolvedValue({ data: BEST });
    renderTab();

    await runOptimization();

    expect(http.post).toHaveBeenCalledWith(
      "/admin/commission-management/fetch-best",
      { offerId: "o1", affiliateNetworkId: "involve_asia" },
    );
    expect(toast.success).toHaveBeenCalledWith(
      "Best cashback 4.2857% (THB) via Involve Asia",
    );
    expect(bestCashbackCard().textContent).toBe("Best cashback4.2857%THB");
    expect(screen.queryByText(NO_PLAIN_PERCENT)).toBeNull();
  });

  it("when no partner rate is a plain percent, nothing says 0%, there is no success toast, and the admin is told to check by hand (#5491 review round 2)", async () => {
    http.post.mockResolvedValue({
      data: { ...BEST, bestRatePercent: 0, partnerRates: ["Up to 12%"] },
    });
    renderTab();

    await runOptimization();

    expect(toast.success).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(NO_PLAIN_PERCENT, { icon: "⚠️" });
    expect(bestCashbackCard().textContent).toBe("Best cashback—");
    expect(screen.getByText(NO_PLAIN_PERCENT)).toBeTruthy();
    expect(screen.queryByText(/\b0%/)).toBeNull();
  });
});
