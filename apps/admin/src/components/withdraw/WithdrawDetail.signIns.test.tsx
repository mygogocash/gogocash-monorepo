// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #3478: the Login Tracking tab used to list `user.userLog`, which only the
 * mock carried, so on the live API it always said "Login tracking data will
 * appear here." It hands the member's own id to the sign-in log tab once the
 * detail has answered, and only while that tab is open: every read of the
 * sign-in log writes an access-log row on the API.
 */
const MEMBER_ID = "68bf99fed9667685c1637607";
/** A linked MyCashback id: a deep link can carry it, the detail answers the member. */
const MYCASHBACK_ID = "64f0c0ffee0000000000abcd";

const h = vi.hoisted(() => ({
  routeId: "",
  search: "",
  /** Each id the sign-in log tab was given, in order (one read per id). */
  reads: [] as string[],
  detail: Promise.resolve({}) as Promise<unknown>,
  answerDetail: (() => {}) as (value: unknown) => void,
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: h.routeId }),
  useSearchParams: () => new URLSearchParams(h.search),
}));

vi.mock("@/lib/axios/client", () => ({
  fetcher: vi.fn(async () => []),
  fetcherPost: vi.fn(async (args: string | [string, unknown]) => {
    const url = Array.isArray(args) ? args[0] : args;
    return String(url).includes("list-check-admin") ? h.detail : {};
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
  default: ({ userId }: { userId: string }) => {
    if (h.reads.at(-1) !== userId) h.reads.push(userId);
    return <p>{`Sign-ins of ${userId}`}</p>;
  },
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

beforeEach(() => {
  h.reads = [];
  h.detail = new Promise((resolve) => {
    h.answerDetail = resolve;
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderDetail() {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <WithdrawDetail />
    </QueryClientProvider>,
  );
}

const MEMBER = {
  user: { _id: MEMBER_ID, email: "member@example.com" },
  allConversions: [],
};

describe("WithdrawDetail Login Tracking tab (#3478)", () => {
  it("shows this member's sign-ins from the sign-in log, not a sample list: a deep link by a MyCashback id reads once, with the member's own id, after the detail answers", async () => {
    h.routeId = MYCASHBACK_ID;
    h.search = "tab=login";
    renderDetail();
    await act(async () => {});
    expect(h.reads).toEqual([]);
    await act(async () => {
      h.answerDetail(MEMBER);
    });
    expect(
      await screen.findByText(`Sign-ins of ${MEMBER_ID}`),
    ).toBeInTheDocument();
    expect(h.reads).toEqual([MEMBER_ID]);
    expect(
      screen.queryByText("Login tracking data will appear here."),
    ).not.toBeInTheDocument();
  });

  it("another tab open > the sign-in log is not read", async () => {
    h.routeId = MEMBER_ID;
    h.search = "tab=user";
    renderDetail();
    await act(async () => {
      h.answerDetail(MEMBER);
    });
    expect(
      (await screen.findAllByText(/member@example\.com/)).length,
    ).toBeGreaterThan(0);
    expect(h.reads).toEqual([]);
    expect(screen.queryByText(`Sign-ins of ${MEMBER_ID}`)).toBeNull();
  });
});
