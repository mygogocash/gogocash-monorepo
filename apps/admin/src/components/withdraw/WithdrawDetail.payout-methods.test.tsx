// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #1222 — Withdrawal Methods panel must read SAVED payout methods
 * (`withdrawMethods` from withdrawMethodModel), not past withdraw REQUESTS
 * (`withdrawList` / account_number). A member who saved a bank method but
 * never completed a withdrawal has an empty withdrawList; support still needs
 * the account number to verify payouts.
 */

const mocks = vi.hoisted(() => ({
  searchParams: new URLSearchParams("tab=withdraw"),
  fetcherPost: vi.fn(async (args: string | [string, unknown]) => {
    const url = Array.isArray(args) ? args[0] : args;
    if (String(url).includes("list-check-admin")) {
      return mocks.detail;
    }
    return {};
  }),
  detail: {
    user: {
      _id: "u-1",
      firstName: "Alice",
      lastName: "Smith",
      email: "alice@example.com",
      mobile: "+66810000000",
    },
    withdrawList: [] as Array<Record<string, unknown>>,
    withdrawMethods: [
      {
        _id: "wm1",
        account_no: "1234567890",
        account_name: "Alice Smith",
        bank_name: "Kasikorn Bank",
        bank_code: "004",
        is_default: true,
        method: "bank_transfer",
      },
      {
        _id: "wm2",
        account_no: 9876543210,
        account_name: "Alice Smith",
        bank_name: "Bangkok Bank",
        bank_code: "002",
        is_default: false,
        method: "bank_transfer",
      },
    ] as Array<Record<string, unknown>>,
    allConversions: [] as unknown[],
  },
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "u-1" }),
  useSearchParams: () => mocks.searchParams,
}));

vi.mock("@/lib/axios/client", () => ({
  fetcher: vi.fn(async () => []),
  fetcherPost: mocks.fetcherPost,
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getMembershipUsers: vi.fn(async () => ({ data: [] })),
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

vi.mock("./UserActiveBenefits", () => ({ default: () => null }));
vi.mock("./MyCashbackProfileSection", () => ({ default: () => null }));
vi.mock("./ModalWithdraw", () => ({ default: () => null }));
vi.mock("./WithdrawDetailLazyGrids", () => ({ default: () => null }));
vi.mock("./WithdrawUserContactEditor", () => ({ default: () => null }));
vi.mock("./AdminMyCashbackLinkCard", () => ({ default: () => null }));
vi.mock("@/components/wallet/UserWalletPanel", () => ({ default: () => null }));
vi.mock("@/components/wallet/CashbackApprovalNotice", () => ({
  default: () => null,
}));

import WithdrawDetail from "./WithdrawDetail";

function renderDetail() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <WithdrawDetail />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.searchParams = new URLSearchParams("tab=withdraw");
  mocks.fetcherPost.mockClear();
  mocks.detail.withdrawList = [];
  mocks.detail.withdrawMethods = [
    {
      _id: "wm1",
      account_no: "1234567890",
      account_name: "Alice Smith",
      bank_name: "Kasikorn Bank",
      bank_code: "004",
      is_default: true,
      method: "bank_transfer",
    },
    {
      _id: "wm2",
      account_no: 9876543210,
      account_name: "Alice Smith",
      bank_name: "Bangkok Bank",
      bank_code: "002",
      is_default: false,
      method: "bank_transfer",
    },
  ];
});

afterEach(() => {
  cleanup();
});

describe("WithdrawDetail > Withdrawal Methods panel (#1222)", () => {
  it("given saved payout methods and empty withdraw history > then shows account_no and default badge", async () => {
    renderDetail();

    // Heading mounts with the tab; wait for query-backed account_no instead.
    await waitFor(() => {
      expect(screen.getByText("1234567890")).toBeInTheDocument();
    });

    expect(screen.getByText("9876543210")).toBeInTheDocument();
    expect(screen.getByText("Kasikorn Bank")).toBeInTheDocument();
    expect(screen.getByText("Bangkok Bank")).toBeInTheDocument();
    expect(screen.getByTitle("Default withdrawal method")).toHaveTextContent(
      "Default",
    );
    expect(screen.queryByText("No bank accounts")).not.toBeInTheDocument();
  });

  it("given only past withdraw requests (legacy withdrawList) > then does not treat them as saved methods", async () => {
    mocks.detail.withdrawMethods = [];
    mocks.detail.withdrawList = [
      {
        _id: "wd-old",
        account_number: "1111222233",
        account_name: "Legacy Row",
        bank_name: "Should Not Appear",
        status: "approved",
      },
    ];

    renderDetail();

    // Empty methods also renders "No bank accounts" before the query lands, so
    // wait for the list-check-admin fetch before asserting the empty state.
    await waitFor(() => {
      expect(mocks.fetcherPost).toHaveBeenCalled();
    });
    expect(
      mocks.fetcherPost.mock.calls.some((call) =>
        String(Array.isArray(call[0]) ? call[0][0] : call[0]).includes(
          "list-check-admin",
        ),
      ),
    ).toBe(true);

    await waitFor(() => {
      expect(screen.getByText("No bank accounts")).toBeInTheDocument();
    });
    expect(screen.queryByText("1111222233")).not.toBeInTheDocument();
    expect(screen.queryByText("Should Not Appear")).not.toBeInTheDocument();
  });
});
