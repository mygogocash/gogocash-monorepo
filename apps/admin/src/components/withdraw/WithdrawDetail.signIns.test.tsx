// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * #3478: the Login Tracking tab used to list `user.userLog`, which only the
 * mock carried, so on the live API it always said "Login tracking data will
 * appear here." It must hand this member's id to the sign-in log tab.
 */
const MEMBER_ID = "68bf99fed9667685c1637607";

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "68bf99fed9667685c1637607" }),
  useSearchParams: () => new URLSearchParams("tab=login"),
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
  getTrackingLinks: vi.fn(async () => ({ data: [] })),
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

vi.mock("@/components/user/MemberSignInsTab", () => ({
  default: ({ userId }: { userId: string }) => <p>{`Sign-ins of ${userId}`}</p>,
}));
vi.mock("./WithdrawDetailLazyGrids", () => ({ default: () => null }));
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

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("WithdrawDetail Login Tracking tab (#3478)", () => {
  it("shows this member's sign-ins from the sign-in log, not a sample list", async () => {
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <WithdrawDetail />
      </QueryClientProvider>,
    );
    expect(
      await screen.findByText(`Sign-ins of ${MEMBER_ID}`),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Login tracking data will appear here."),
    ).not.toBeInTheDocument();
  });
});
