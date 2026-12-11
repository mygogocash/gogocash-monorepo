// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #4422 (from the #4420 review): the member page reads a deletion from the
 * member summary (`anonymizedAt`, `deletionScheduledFor`) and the toast reads
 * the answer's `status`. Before, the page checked a `fullName` the API never
 * sends, so the Delete form stayed active after a deletion started, and every
 * answer promised "removed in 30 days".
 *
 * Instants sit at 12:00 UTC (19:00 in Bangkok, 04:00 or 05:00 in Los
 * Angeles), the same calendar day in all three, so the dd/mm/yyyy strings
 * hold on CI, on a Thai laptop and in a Los Angeles run (CodeRabbit on #8893).
 */

const mocks = vi.hoisted(() => ({
  searchParams: new URLSearchParams("tab=deleteData"),
  detail: {} as Record<string, unknown>,
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
  deleteWithdrawUserData: vi.fn(),
  fetcherPost: vi.fn(async (args: string | [string, unknown]) => {
    const url = Array.isArray(args) ? args[0] : args;
    if (String(url).includes("list-check-admin")) {
      return mocks.detail;
    }
    return {};
  }),
  fetcher: vi.fn(async () => []),
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "u-1" }),
  useSearchParams: () => mocks.searchParams,
}));

vi.mock("@/lib/axios/client", () => ({
  fetcher: mocks.fetcher,
  fetcherPost: mocks.fetcherPost,
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getMembershipUsers: vi.fn(async () => ({ data: [] })),
  getTrackingLinks: vi.fn(async () => ({ data: [] })),
  resolveCashbackRequest: vi.fn(async () => ({})),
}));

// The real default export is a function that also carries `.success` and `.error`.
vi.mock("react-hot-toast", () => ({ default: mocks.toast }));

vi.mock("@/lib/api/withdrawUserContactApi", () => ({
  deleteWithdrawUserData: mocks.deleteWithdrawUserData,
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

// The Delete action is Super Admin only on the API (#4066).
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: "superadmin", can: () => true }),
}));

import WithdrawDetail from "./WithdrawDetail";

const SCHEDULED_TOAST =
  "Deletion scheduled: this member's personal data is removed in 30 days. Money records are kept.";

function memberDetail(user: Record<string, unknown>) {
  return {
    user: { _id: "u-1", email: "member@example.com", ...user },
    withdrawList: [],
    withdrawMethods: [],
    allConversions: [],
  };
}

function renderDetail(cached: Record<string, unknown> = mocks.detail) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  // The summary is in the cache before the first render, so the tab's state
  // is read from it, never from the moment before it loads. `cached` is a
  // summary loaded earlier; the refetch on mount answers `mocks.detail`.
  queryClient.setQueryData(["getWithdrawDetail", "u-1"], cached);
  return render(
    <QueryClientProvider client={queryClient}>
      <WithdrawDetail />
    </QueryClientProvider>,
  );
}

async function confirmDelete() {
  fireEvent.change(await screen.findByPlaceholderText("DELETE"), {
    target: { value: "DELETE" },
  });
  // The tab and the action share the label; the action comes last.
  const buttons = screen.getAllByRole("button", { name: "Delete user data" });
  fireEvent.click(buttons[buttons.length - 1]);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.searchParams = new URLSearchParams("tab=deleteData");
  mocks.detail = memberDetail({
    deletionRequestedAt: null,
    deletionScheduledFor: null,
    anonymizedAt: null,
  });
});

afterEach(() => {
  cleanup();
});

describe("WithdrawDetail > Delete user data reads the member summary (#4422)", () => {
  it("given a deletion is scheduled > then the tab gives its date and the Delete form is gone", async () => {
    mocks.detail = memberDetail({
      deletionRequestedAt: "2026-10-28T12:00:00.000Z",
      deletionScheduledFor: "2026-11-27T12:00:00.000Z",
      anonymizedAt: null,
    });

    renderDetail();

    expect(
      await screen.findByText(
        "Deletion scheduled: this member's personal data is removed after 27/11/2026. Money records are kept.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("DELETE")).toBeNull();
  });

  it("given the data was removed > then the tab says when and the Delete form is gone", async () => {
    mocks.detail = memberDetail({
      deletionRequestedAt: "2026-09-01T12:00:00.000Z",
      deletionScheduledFor: "2026-10-01T12:00:00.000Z",
      anonymizedAt: "2026-10-02T12:00:00.000Z",
    });

    renderDetail();

    expect(
      await screen.findByText(
        "This member's personal data was removed on 02/10/2026. Money records are kept.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("DELETE")).toBeNull();
  });

  it("given no deletion has started > then the Delete form is offered", async () => {
    renderDetail();

    expect(await screen.findByPlaceholderText("DELETE")).toBeInTheDocument();
  });

  it("given the data was removed > then Edit user is off", async () => {
    mocks.searchParams = new URLSearchParams("tab=user");
    mocks.detail = memberDetail({
      deletionRequestedAt: "2026-09-01T12:00:00.000Z",
      deletionScheduledFor: "2026-10-01T12:00:00.000Z",
      anonymizedAt: "2026-10-02T12:00:00.000Z",
    });

    renderDetail();

    expect(
      await screen.findByRole("button", { name: "Edit user" }),
    ).toBeDisabled();
  });

  it("given the data was removed and the link asks for the editor (?editUser=1) > then the editor stays closed", async () => {
    mocks.searchParams = new URLSearchParams("editUser=1");
    mocks.detail = memberDetail({
      deletionRequestedAt: "2026-09-01T12:00:00.000Z",
      deletionScheduledFor: "2026-10-01T12:00:00.000Z",
      anonymizedAt: "2026-10-02T12:00:00.000Z",
    });

    renderDetail();

    expect(
      await screen.findByRole("heading", { name: "User Info" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    expect(screen.getByRole("button", { name: "Edit user" })).toBeDisabled();
  });

  it("given only a deletion is scheduled and the link asks for the editor > then the editor opens", async () => {
    mocks.searchParams = new URLSearchParams("editUser=1");
    mocks.detail = memberDetail({
      deletionRequestedAt: "2026-10-28T12:00:00.000Z",
      deletionScheduledFor: "2026-11-27T12:00:00.000Z",
      anonymizedAt: null,
    });

    renderDetail();

    expect(
      await screen.findByRole("button", { name: "Save changes" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit user" })).toBeNull();
  });

  it("given a summary cached before the purge opened the editor (?editUser=1) > then the refetch that reports the erasure closes it", async () => {
    mocks.searchParams = new URLSearchParams("editUser=1");
    const cachedBeforePurge = memberDetail({
      deletionRequestedAt: "2026-09-01T12:00:00.000Z",
      deletionScheduledFor: "2026-10-01T12:00:00.000Z",
      anonymizedAt: null,
    });
    // The refetch on mount answers after the purge.
    mocks.detail = memberDetail({
      deletionRequestedAt: "2026-09-01T12:00:00.000Z",
      deletionScheduledFor: "2026-10-01T12:00:00.000Z",
      anonymizedAt: "2026-10-02T12:00:00.000Z",
    });

    renderDetail(cachedBeforePurge);

    // The cached summary opens the editor before the refetch lands.
    expect(
      screen.getByRole("button", { name: "Save changes" }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "Edit user" })).toBeDisabled();
  });
});

/**
 * The tab used to say "(mock)" and "When wired to a real backend", and listed
 * conversion and withdrawal rows as removed, while the button already started
 * a real deletion that keeps money records. The words below follow what the
 * API does: the 30-day schedule (account-deletion-schedule.ts), the nightly
 * purge in UserService.purgeDueAccountDeletions, no closure payout on the
 * admin path, merged accounts following the kept one, and a cancel that only
 * the member's own app session can make (POST /user/account-deletion/cancel).
 * A closed (merged) account has no session of its own: signing in opens the
 * account it was merged into, so its own deletion can't be cancelled at all
 * (CodeRabbit on #8893; the page can't tell a closed account apart, so the
 * words cover both).
 */
describe("WithdrawDetail > Delete user data says what the deletion does", () => {
  // CodeRabbit on #8893: the nightly purge erases at its first run after the
  // date, not at the request's hour 30 days on.
  const INTRO =
    "Starts the same 30-day account deletion as the app does: this member's personal data is removed after the 30 days end.";
  const WHAT_HAPPENS = [
    "Removed after 30 days: their login, profile and contact details, saved bank accounts, and activity such as check-ins, saved items and support messages.",
    // Review r1 on #8893: the purge leaves withdrawal rows as they are, bank
    // fields included (UserService, "none of it is touched here"). CodeRabbit
    // on #8893: a withdrawal stores them when it is asked for, so unpaid ones
    // keep them too.
    "Kept: money records (cashback and withdrawals). Each withdrawal, paid or not, keeps the account details recorded on it, such as the bank account number and name.",
    "Not paid out: any balance left in their wallet. Ask them to withdraw it first.",
    "Accounts merged into this one are deleted with it.",
    "You can't cancel this here. Until the 30 days end, only the member can, by signing in to the app and tapping Keep my account. If this account was merged into another one, no one can: signing in opens the other account.",
  ];
  // A closed account whose deletion only follows the kept account's can still
  // be cancelled there, so the hint names a deletion started on this account.
  const CANCEL_HINT =
    "To cancel, the member signs in to the app and taps Keep my account before then. It can't be cancelled here. If this account was merged into another one, a deletion started on this account can't be cancelled at all: signing in opens the other account.";

  it("given no deletion has started > then the tab describes the real deletion, with no mock wording", async () => {
    renderDetail();

    await screen.findByPlaceholderText("DELETE");
    expect(screen.getByText(INTRO)).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "What this deletion does" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(WHAT_HAPPENS);
    expect(document.body.textContent).not.toMatch(/mock|real backend/i);
  });

  it("given a deletion is scheduled > then the tab says only the member can cancel, in the app", async () => {
    mocks.detail = memberDetail({
      deletionRequestedAt: "2026-10-28T12:00:00.000Z",
      deletionScheduledFor: "2026-11-27T12:00:00.000Z",
      anonymizedAt: null,
    });

    renderDetail();

    expect(await screen.findByText(CANCEL_HINT)).toBeInTheDocument();
    expect(screen.getByText(INTRO)).toBeInTheDocument();
  });

  it("given the data was removed > then there is nothing left to cancel", async () => {
    mocks.detail = memberDetail({
      deletionRequestedAt: "2026-09-01T12:00:00.000Z",
      deletionScheduledFor: "2026-10-01T12:00:00.000Z",
      anonymizedAt: "2026-10-02T12:00:00.000Z",
    });

    renderDetail();

    expect(
      await screen.findByText(
        "This member's personal data was removed on 02/10/2026. Money records are kept.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(CANCEL_HINT)).toBeNull();
  });
});

describe("WithdrawDetail > the Delete toast follows the answer's status (#4422)", () => {
  it("given the answer is scheduled > then the success toast says 30 days", async () => {
    mocks.deleteWithdrawUserData.mockResolvedValueOnce({
      status: "scheduled",
      deletionScheduledFor: "2026-11-29T12:00:00.000Z",
      anonymizedAt: null,
    });

    renderDetail();
    await confirmDelete();

    await waitFor(() =>
      expect(mocks.toast.success).toHaveBeenCalledWith(SCHEDULED_TOAST),
    );
    expect(mocks.deleteWithdrawUserData).toHaveBeenCalledWith({
      userId: "u-1",
    });
  });

  it("given a deletion was already scheduled sooner > then the toast gives that date, not 30 days", async () => {
    mocks.deleteWithdrawUserData.mockResolvedValueOnce({
      status: "already_scheduled",
      deletionScheduledFor: "2026-11-03T12:00:00.000Z",
      anonymizedAt: null,
    });

    renderDetail();
    await confirmDelete();

    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith(
        "Deletion already scheduled: this member's personal data is removed after 03/11/2026. Money records are kept.",
      ),
    );
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it("given the data is already gone > then the toast says when it was removed", async () => {
    mocks.deleteWithdrawUserData.mockResolvedValueOnce({
      status: "already_deleted",
      deletionScheduledFor: "2026-10-01T12:00:00.000Z",
      anonymizedAt: "2026-10-02T12:00:00.000Z",
    });

    renderDetail();
    await confirmDelete();

    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith(
        "Already deleted: this member's personal data was removed on 02/10/2026. Money records are kept.",
      ),
    );
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it("given an answer with no known status > then the toast promises nothing", async () => {
    // The classic admin mock still answers this shape (#4379 aligns it).
    mocks.deleteWithdrawUserData.mockResolvedValueOnce({
      success: true,
      message: "User data deleted",
    });

    renderDetail();
    await confirmDelete();

    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith("Deletion requested."),
    );
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it("given already_scheduled with no date > then the fallback toast, not success", async () => {
    mocks.deleteWithdrawUserData.mockResolvedValueOnce({
      status: "already_scheduled",
      deletionScheduledFor: null,
      anonymizedAt: null,
    });

    renderDetail();
    await confirmDelete();

    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith(
        "Deletion already scheduled for this member. Money records are kept.",
      ),
    );
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it("given already_deleted with no date > then the fallback toast, not success", async () => {
    mocks.deleteWithdrawUserData.mockResolvedValueOnce({
      status: "already_deleted",
      deletionScheduledFor: null,
      anonymizedAt: null,
    });

    renderDetail();
    await confirmDelete();

    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith(
        "Already deleted: this member's personal data was removed. Money records are kept.",
      ),
    );
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it("given the answer is scheduled and the refetch reports the date > then the Delete form is gone", async () => {
    mocks.deleteWithdrawUserData.mockImplementation(async () => {
      mocks.detail = memberDetail({
        deletionRequestedAt: "2026-10-28T12:00:00.000Z",
        deletionScheduledFor: "2026-11-27T12:00:00.000Z",
        anonymizedAt: null,
      });
      return {
        status: "scheduled",
        deletionScheduledFor: "2026-11-27T12:00:00.000Z",
        anonymizedAt: null,
      };
    });

    renderDetail();
    expect(await screen.findByPlaceholderText("DELETE")).toBeInTheDocument();
    await confirmDelete();

    await waitFor(() =>
      expect(screen.queryByPlaceholderText("DELETE")).toBeNull(),
    );
    expect(
      screen.getByText(
        "Deletion scheduled: this member's personal data is removed after 27/11/2026. Money records are kept.",
      ),
    ).toBeInTheDocument();
    expect(mocks.toast.success).toHaveBeenCalledWith(SCHEDULED_TOAST);
  });
});
