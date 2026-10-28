// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The Tracking links section on a member's Conversions tab used to filter a
 * hard-coded sample list, so it never showed a real member's links (#2882).
 * It must ask the API for this member's links and render what comes back.
 */
const MEMBER_ID = "68bf99fed9667685c1637607";

const mocks = vi.hoisted(() => ({
  getTrackingLinks: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "68bf99fed9667685c1637607" }),
  useSearchParams: () => new URLSearchParams("tab=conversion"),
}));

vi.mock("@/lib/axios/client", () => ({
  fetcher: vi.fn(async () => []),
  fetcherPost: vi.fn(async (args: string | [string, unknown]) => {
    const url = Array.isArray(args) ? args[0] : args;
    if (String(url).includes("list-check-admin")) {
      return {
        user: { _id: "68bf99fed9667685c1637607", email: "member@example.com" },
        allConversions: [],
      };
    }
    return {};
  }),
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getMembershipUsers: vi.fn(async () => ({ data: [] })),
  getTrackingLinks: mocks.getTrackingLinks,
  resolveCashbackRequest: vi.fn(async () => ({})),
}));

vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("@/lib/api/withdrawUserContactApi", () => ({
  deleteWithdrawUserData: vi.fn(async () => undefined),
  sendWithdrawUserContactOtp: vi.fn(async () => ({})),
  updateWithdrawUserProfile: vi.fn(async () => undefined),
  verifyWithdrawUserContactOtp: vi.fn(async () => undefined),
}));

// Render grid rows as plain text so the assertions see what the grid was given.
vi.mock("./WithdrawDetailLazyGrids", () => ({
  default: ({ rows }: { rows: { _id: string; deeplink?: string }[] }) => (
    <ul>
      {rows.map((r) => (
        <li key={r._id}>{r.deeplink ?? r._id}</li>
      ))}
    </ul>
  ),
}));
vi.mock("./UserActiveBenefits", () => ({ default: () => null }));
vi.mock("./MyCashbackProfileSection", () => ({ default: () => null }));
vi.mock("./ModalWithdraw", () => ({ default: () => null }));
vi.mock("./WithdrawUserContactEditor", () => ({ default: () => null }));
vi.mock("./AdminMyCashbackLinkCard", () => ({ default: () => null }));
vi.mock("@/components/wallet/UserWalletPanel", () => ({ default: () => null }));
vi.mock("@/components/wallet/CashbackApprovalNotice", () => ({
  default: () => null,
}));

// #4359: the page reads the signed-in admin's role; this file has no session.
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: "superadmin", can: () => true }),
}));

import WithdrawDetail from "./WithdrawDetail";

function renderDetail() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <WithdrawDetail />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("WithdrawDetail tracking links (#2882)", () => {
  it("loads this member's tracking links from the API", async () => {
    mocks.getTrackingLinks.mockResolvedValue({
      data: [
        {
          id: "d1",
          userId: MEMBER_ID,
          email: "member@example.com",
          source: "involve",
          offerId: 5116,
          offerName: "Makro PRO TH - CPS",
          deeplink: "https://invol.co/real-link",
          clicks: 1,
          lastClickAt: "",
          createDate: "2026-09-28T02:41:00.000Z",
          updateDate: "2026-09-28T02:41:00.000Z",
        },
      ],
      page: 1,
      limit: 100,
      total: 1,
      totalPages: 1,
    });

    renderDetail();

    expect(
      await screen.findByText("https://invol.co/real-link"),
    ).toBeInTheDocument();
    expect(mocks.getTrackingLinks).toHaveBeenCalledWith({
      userId: MEMBER_ID,
      page: 1,
      limit: 100,
    });
  });

  it("says the member has none rather than pointing at sample data", async () => {
    mocks.getTrackingLinks.mockResolvedValue({
      data: [],
      page: 1,
      limit: 100,
      total: 0,
      totalPages: 0,
    });

    renderDetail();

    await waitFor(() =>
      expect(
        screen.getByText(/This member has no tracking links yet/),
      ).toBeInTheDocument(),
    );
    expect(screen.queryByText(/mock data/i)).not.toBeInTheDocument();
  });
});
