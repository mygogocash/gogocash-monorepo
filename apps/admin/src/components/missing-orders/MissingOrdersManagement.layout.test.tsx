// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider, createTheme } from "@mui/material/styles";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MissingOrdersManagement from "./MissingOrdersManagement";
import type { Offer } from "@/types/api";

const api = vi.hoisted(() => ({
  getMissingOrderDetail: vi.fn(),
  getMissingOrders: vi.fn(),
  getMissingOrderStats: vi.fn(),
  postMissingOrderNote: vi.fn(),
}));

const fetchOffersListMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/adminModulesApi", () => api);
const featureStatus = vi.hoisted(() => ({ evidenceEnabled: true }));
vi.mock("@/lib/api/featureStatusApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/featureStatusApi")>()),
  useFeatureStatus: () => ({
    data: [
      {
        key: "missing_order_evidence",
        label: "Customer proof on missing-order claims",
        enabled: featureStatus.evidenceEnabled,
        whenOff: "Customers cannot attach proof yet.",
      },
    ],
  }),
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    countrySet: "all",
    can: () => true,
    isHq: true,
  }),
}));
vi.mock("@/lib/query/offersQueries", () => ({
  fetchOffersList: fetchOffersListMock,
  offersListQueryKey: () => ["offers", "list"],
}));
vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

const claim = {
  id: "claim-1",
  userId: "user-1",
  userName: "Claim Seeker",
  merchantName: "Example Store",
  orderId: "ORDER-9",
  orderAmount: 100,
  currency: "THB",
  purchaseDate: "2026-07-01T00:00:00.000Z",
  status: "pending" as const,
};

function renderManagement() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <ThemeProvider theme={createTheme()}>
      <QueryClientProvider client={queryClient}>
        <MissingOrdersManagement />
      </QueryClientProvider>
    </ThemeProvider>,
  );
}

function setViewport(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
}

beforeEach(() => {
  api.getMissingOrderStats.mockResolvedValue({
    pendingReview: 1,
    approvedWeek: 0,
    rejectedWeek: 0,
    avgResolutionHours: 6.5,
  });
  api.getMissingOrders.mockResolvedValue({
    data: [claim],
    page: 1,
    limit: 10,
    total: 1,
    totalPages: 1,
  });
  fetchOffersListMock.mockResolvedValue({
    data: [{ _id: "o1", offer_name: "Shopee" } as Offer],
    total: 1,
  });
});

afterEach(cleanup);

describe("MissingOrdersManagement list layout", () => {
  it("given a phone-width container > then each claim is a card, not a table row", async () => {
    setViewport(800);
    renderManagement();
    expect(await screen.findByRole("article")).toBeInTheDocument();
    expect(screen.getByText("Claim Seeker")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  // #3503: nobody is assigned a claim, on the card list either.
  it("given a phone-width container > then a card's Actions menu offers Open only", async () => {
    setViewport(800);
    renderManagement();
    await screen.findByRole("article");

    fireEvent.click(screen.getByRole("button", { name: /actions/i }));

    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent?.trim()),
    ).toEqual(["Open"]);
  });

  // D3 (#3667): the API sends an empty name for a claimant with no username.
  it("given a phone-width container and a claimant with no username (D3, #3667) > then the card's title is empty over the user ID, never a placeholder or the email", async () => {
    api.getMissingOrders.mockResolvedValue({
      data: [{ ...claim, userName: "", email: "nameless@example.com" }],
      page: 1,
      limit: 10,
      total: 1,
      totalPages: 1,
    });
    setViewport(800);
    renderManagement();
    const card = await screen.findByRole("article");
    expect(within(card).getByRole("heading").textContent).toBe("");
    expect(within(card).getByText("user-1")).toBeInTheDocument();
    expect(screen.queryByText(/nameless@example\.com/)).not.toBeInTheDocument();
  });

  it("given a desktop-width container > then the table is still shown", async () => {
    setViewport(1280);
    renderManagement();
    await waitFor(() => {
      expect(
        screen.getByRole("columnheader", { name: "User" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });
});
