// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * #4359: the "Extra cashback" approval panel on a member's Conversions tab is
 * offered only to the roles the API admits to
 * `POST /admin/wallets/cashback-request/:id`: `@Roles('superadmin')`, with the
 * Accountant admitted by `@MoneyApproval('handler')`. Before this change every
 * role saw Approve and Reject, viewers included, and the API refused them.
 *
 * The panel mounts only on the Conversions tab (`activeTab === "conversion"`),
 * so every case renders `tab=conversion`. The member has one pending "Extra
 * cashback" request, so the panel would show if it were not gated.
 */

const mocks = vi.hoisted(() => ({
  searchParams: new URLSearchParams("tab=conversion"),
  permissions: {
    apiRole: undefined as unknown,
    can: (_permission: string): boolean => false,
  },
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
    withdrawMethods: [] as Array<Record<string, unknown>>,
    allConversions: [
      {
        conversion_id: 9001,
        offer_name: "Extra cashback",
        conversion_status: "pending",
        payout: 25,
      },
    ] as Array<Record<string, unknown>>,
  },
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "u-1" }),
  useSearchParams: () => mocks.searchParams,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => mocks.permissions,
}));

vi.mock("@/lib/axios/client", () => ({
  fetcher: vi.fn(async () => []),
  fetcherPost: mocks.fetcherPost,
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

vi.mock("./WithdrawDetailLazyGrids", () => ({ default: () => null }));
vi.mock("./UserActiveBenefits", () => ({ default: () => null }));
vi.mock("./MyCashbackProfileSection", () => ({ default: () => null }));
vi.mock("./ModalWithdraw", () => ({ default: () => null }));
vi.mock("./WithdrawUserContactEditor", () => ({ default: () => null }));
vi.mock("./AdminMyCashbackLinkCard", () => ({ default: () => null }));
vi.mock("@/components/wallet/UserWalletPanel", () => ({ default: () => null }));
vi.mock("@/components/wallet/CashbackApprovalNotice", () => ({
  default: () => <div data-testid="cashback-approval-notice" />,
}));

import WithdrawDetail from "./WithdrawDetail";

/** Signs the admin in with this API role; `can` answers the permission checks. */
function signInAs(apiRole: string, can: (permission: string) => boolean) {
  mocks.permissions.apiRole = apiRole;
  mocks.permissions.can = can;
}

/** Every `*:view` permission, plus the ones named. */
function viewPlus(...extra: string[]) {
  return (permission: string) =>
    permission.endsWith(":view") || extra.includes(permission);
}

/** Renders the member page on its Conversions tab, then waits for its detail. */
async function renderConversions() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <WithdrawDetail />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(
      queryClient.getQueryState(["getWithdrawDetail", "u-1"])?.status,
    ).toBe("success"),
  );
}

// The admin vitest setup has no global RTL cleanup, so each case unmounts its own tree.
afterEach(() => {
  cleanup();
});

describe("Extra cashback approval panel gate", () => {
  it("is not offered to a viewer (API viewer)", async () => {
    signInAs("viewer", viewPlus());
    await renderConversions();
    expect(screen.queryByTestId("cashback-approval-notice")).toBeNull();
  });

  it("is not offered to an editor (API support)", async () => {
    signInAs("support", viewPlus());
    await renderConversions();
    expect(screen.queryByTestId("cashback-approval-notice")).toBeNull();
  });

  it("is not offered to an admin (API approver) without withdraw:approve", async () => {
    signInAs("approver", viewPlus("withdraw:manage"));
    await renderConversions();
    expect(screen.queryByTestId("cashback-approval-notice")).toBeNull();
  });

  it("is offered to a super admin by rank", async () => {
    // A super admin holds every permission except withdraw:approve, so the
    // rank is the only reason the panel opens.
    signInAs("superadmin", (permission) => permission !== "withdraw:approve");
    await renderConversions();
    expect(screen.queryByTestId("cashback-approval-notice")).not.toBeNull();
  });

  it("is offered to the Accountant", async () => {
    signInAs("accountant", viewPlus("withdraw:manage", "withdraw:approve"));
    await renderConversions();
    expect(screen.queryByTestId("cashback-approval-notice")).not.toBeNull();
  });

  it("is offered to a custom role that holds withdraw:approve", async () => {
    signInAs("ops_lead", viewPlus("withdraw:approve"));
    await renderConversions();
    expect(screen.queryByTestId("cashback-approval-notice")).not.toBeNull();
  });

  it("is not offered to a custom role that holds only withdraw:manage", async () => {
    signInAs("ops_lead", viewPlus("withdraw:manage"));
    await renderConversions();
    expect(screen.queryByTestId("cashback-approval-notice")).toBeNull();
  });
});
