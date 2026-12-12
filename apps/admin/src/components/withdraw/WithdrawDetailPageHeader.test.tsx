// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The member detail page's heading names the member from the record the page
 * loads by ID, never from the address: the member lists no longer put a name
 * or an email there (UsersTable.address.test.tsx and
 * MyCashbackUsersTable.address.test.tsx). While the record loads, the heading
 * is neutral, and the header never sends a request of its own.
 */

const mocks = vi.hoisted(() => ({
  memberId: "64b0c0ffee0000000000a129",
  searchParams: new URLSearchParams("from=users"),
  /** What POST /withdraw/list-check-admin/:id answers with. */
  detail: {} as Record<string, unknown>,
  /** What GET /admin/get-mycashback-user/:id answers with. */
  myCashbackRows: [] as unknown[],
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: mocks.memberId }),
  useSearchParams: () => mocks.searchParams,
}));

vi.mock("@/lib/axios/client", () => ({
  fetcher: vi.fn(async (url: string) =>
    String(url).includes("get-mycashback-user") ? mocks.myCashbackRows : [],
  ),
  fetcherPost: vi.fn(async (args: string | [string, unknown]) => {
    const url = Array.isArray(args) ? args[0] : args;
    if (String(url).includes("list-check-admin")) return mocks.detail;
    return {};
  }),
}));

// What WithdrawDetail needs to render beside the header in the last block.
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
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: "superadmin", can: () => true }),
}));

import { fetcher, fetcherPost } from "@/lib/axios/client";

import WithdrawDetail from "./WithdrawDetail";
import WithdrawDetailPageHeader from "./WithdrawDetailPageHeader";

const MEMBER = {
  _id: mocks.memberId,
  username: "member_one",
  email: "member.one@example.com",
};

const MYCASHBACK = {
  _id: mocks.memberId,
  firstName: "Test",
  lastName: "Member",
  email: "test.member@example.com",
};

function newQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function renderWith(queryClient: QueryClient, page?: ReactNode) {
  return render(
    <QueryClientProvider client={queryClient}>
      <section aria-label="Page header">
        <WithdrawDetailPageHeader />
      </section>
      {page}
    </QueryClientProvider>,
  );
}

function heading() {
  return within(screen.getByRole("region", { name: "Page header" })).getByRole(
    "heading",
    { level: 2 },
  );
}

/** Puts a record in the cache the way the page's own query does. */
function pageLoaded(queryClient: QueryClient, key: unknown[], data: unknown) {
  act(() => {
    queryClient.setQueryData(key, data);
  });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.searchParams = new URLSearchParams("from=users");
  mocks.detail = {};
  mocks.myCashbackRows = [];
});

describe("WithdrawDetailPageHeader heading", () => {
  it("given from=users and the record not loaded yet > then the heading is the neutral User detail", () => {
    renderWith(newQueryClient());

    expect(heading()).toHaveTextContent("User detail");
    expect(
      screen.getByRole("link", { name: "GoGoCash users" }),
    ).toHaveAttribute("href", "/users");
  });

  it("given from=users > when the page's member record arrives > then the heading shows its username", async () => {
    const queryClient = newQueryClient();
    renderWith(queryClient);

    pageLoaded(queryClient, ["getWithdrawDetail", mocks.memberId], {
      user: MEMBER,
    });

    await waitFor(() => expect(heading()).toHaveTextContent("member_one"));
  });

  it("given from=users and a record with no username > then the heading shows its email", async () => {
    const queryClient = newQueryClient();
    renderWith(queryClient);

    pageLoaded(queryClient, ["getWithdrawDetail", mocks.memberId], {
      user: { ...MEMBER, username: "" },
    });

    await waitFor(() =>
      expect(heading()).toHaveTextContent("member.one@example.com"),
    );
  });

  it("given from=mycashback > when the page's MyCashback record arrives > then the heading shows its first and last name", async () => {
    mocks.searchParams = new URLSearchParams("from=mycashback");
    const queryClient = newQueryClient();
    renderWith(queryClient);
    expect(heading()).toHaveTextContent("User detail");
    expect(
      screen.getByRole("link", { name: "MyCashback users" }),
    ).toHaveAttribute("href", "/users/mycashback");

    pageLoaded(
      queryClient,
      ["mycashbackUserProfile", mocks.memberId],
      [MYCASHBACK],
    );

    await waitFor(() => expect(heading()).toHaveTextContent("Test Member"));
  });

  it("given from=mycashback and a MyCashback record with no name > then the heading shows its email", async () => {
    mocks.searchParams = new URLSearchParams("from=mycashback");
    const queryClient = newQueryClient();
    renderWith(queryClient);

    pageLoaded(
      queryClient,
      ["mycashbackUserProfile", mocks.memberId],
      [{ ...MYCASHBACK, firstName: "", lastName: "" }],
    );

    await waitFor(() =>
      expect(heading()).toHaveTextContent("test.member@example.com"),
    );
  });

  it("given an old link that still carries ?name= > then the heading never shows it", async () => {
    mocks.searchParams = new URLSearchParams(
      "from=users&name=Name%20From%20Address",
    );
    const queryClient = newQueryClient();
    renderWith(queryClient);

    expect(heading()).toHaveTextContent("User detail");
    expect(screen.queryByText("Name From Address")).toBeNull();

    pageLoaded(queryClient, ["getWithdrawDetail", mocks.memberId], {
      user: MEMBER,
    });

    await waitFor(() => expect(heading()).toHaveTextContent("member_one"));
    expect(screen.queryByText("Name From Address")).toBeNull();
  });

  it("given no from > then the heading stays Detail under Withdraw", () => {
    mocks.searchParams = new URLSearchParams();
    renderWith(newQueryClient());

    expect(heading()).toHaveTextContent(/^Detail$/);
    expect(screen.getByRole("link", { name: "Withdraw" })).toHaveAttribute(
      "href",
      "/withdraw",
    );
  });

  it("given the header alone > then it sends no request of its own", async () => {
    // The header's queries name no query function, so a client with none
    // could not show one running. This default stands in for any request:
    // a header query that ran would call it.
    const anyRequest = vi.fn(async () => null);
    for (const from of ["users", "mycashback"]) {
      mocks.searchParams = new URLSearchParams(`from=${from}`);
      renderWith(
        new QueryClient({
          defaultOptions: {
            queries: { queryFn: anyRequest, retry: false },
            mutations: { retry: false },
          },
        }),
      );
      // Past a render and a microtask turn, where a query would have started.
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      cleanup();
    }
    expect(anyRequest).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(fetcherPost).not.toHaveBeenCalled();
  });
});

describe("WithdrawDetailPageHeader beside the detail page", () => {
  it("given from=users > then the heading shows the username of the member record the page loaded", async () => {
    mocks.detail = { user: MEMBER, allConversions: [] };
    renderWith(newQueryClient(), <WithdrawDetail />);

    await waitFor(() => expect(heading()).toHaveTextContent("member_one"));
  });

  it("given from=mycashback > then the heading shows the name on the MyCashback record the page loaded", async () => {
    mocks.searchParams = new URLSearchParams("from=mycashback");
    mocks.detail = {
      user: { _id: mocks.memberId },
      myCashbackOnly: true,
      allConversions: [],
    };
    mocks.myCashbackRows = [MYCASHBACK];
    renderWith(newQueryClient(), <WithdrawDetail />);

    await waitFor(() => expect(heading()).toHaveTextContent("Test Member"));
  });
});
