// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listMyCashbackUsers: vi.fn(),
  searchParams: new URLSearchParams(),
}));

vi.mock("@/lib/api/myCashbackUsersApi", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/myCashbackUsersApi")>();
  return {
    ...actual,
    listMyCashbackUsers: mocks.listMyCashbackUsers,
  };
});

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    countrySet: "all",
    can: () => true,
    isHq: true,
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => mocks.searchParams,
}));

import {
  LINKED_SEARCH_NOT_KEPT,
  LINKED_SEARCH_PARKED_MAX,
  memberListSearchHref,
  readMemberListSearch,
} from "@/lib/linkedSearchHandoff";

import MyCashbackUsersTable from "./MyCashbackUsersTable";

afterEach(cleanup);

describe("MyCashbackUsersTable URL search", () => {
  beforeEach(() => {
    mocks.searchParams = new URLSearchParams("search=mcb.member%40example.com");
    mocks.listMyCashbackUsers.mockReset().mockResolvedValue({
      data: [],
      pagination: { page: 1, limit: 12, total: 0, totalPages: 1 },
    });
  });

  it("given ?search= in the URL > then fetches that email on first load", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <MyCashbackUsersTable />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(mocks.listMyCashbackUsers).toHaveBeenCalled());
    expect(mocks.listMyCashbackUsers).toHaveBeenCalledWith(
      expect.objectContaining({
        search: "mcb.member@example.com",
        page: 1,
      }),
    );
  });

  it("given the MyCashback page is already mounted > then a later ?search= still fetches that email", async () => {
    mocks.searchParams = new URLSearchParams();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <MyCashbackUsersTable />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(mocks.listMyCashbackUsers).toHaveBeenCalled());
    expect(mocks.listMyCashbackUsers).toHaveBeenCalledWith(
      expect.objectContaining({ search: "" }),
    );

    mocks.searchParams = new URLSearchParams("search=mcb.member%40example.com");
    // A fresh element, as a navigation gives: React skips re-rendering an
    // identical one, and the test would then pass only by timing.
    rerender(
      <QueryClientProvider client={queryClient}>
        <MyCashbackUsersTable />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(mocks.listMyCashbackUsers).toHaveBeenCalledWith(
        expect.objectContaining({
          search: "mcb.member@example.com",
          page: 1,
        }),
      ),
    );
  });

  // #5862 P-L4: the top search hands a typed email over in memory (?ref=).
  it("given ?ref= from the top search > then fetches the handed-over email, and the address never held it", async () => {
    const href = memberListSearchHref("/users/mycashback", "nok.s@example.com");
    mocks.searchParams = new URL(href, "http://admin.test").searchParams;
    expect(mocks.searchParams.has("search")).toBe(false);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <MyCashbackUsersTable />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(mocks.listMyCashbackUsers).toHaveBeenCalledWith(
        expect.objectContaining({ search: "nok.s@example.com", page: 1 }),
      ),
    );
    expect(screen.queryByText(LINKED_SEARCH_NOT_KEPT)).toBeNull();
  });

  // #5862 review L2: the tab keeps only the last LINKED_SEARCH_PARKED_MAX
  // typed searches, so typing in the top search box can drop the one this
  // list opened with while the list is still on screen.
  it("given a ?ref= list on screen > when the top search drops its search from memory, then a sort change keeps the filter", async () => {
    const href = memberListSearchHref(
      "/users/mycashback",
      "mali.k@example.com",
    );
    mocks.searchParams = new URL(href, "http://admin.test").searchParams;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <MyCashbackUsersTable />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(mocks.listMyCashbackUsers).toHaveBeenCalledWith(
        expect.objectContaining({ search: "mali.k@example.com" }),
      ),
    );

    for (let n = 0; n < LINKED_SEARCH_PARKED_MAX; n += 1) {
      memberListSearchHref("/users", `typed${n}@example.com`);
    }
    expect(readMemberListSearch(mocks.searchParams).lost).toBe(true);
    mocks.listMyCashbackUsers.mockClear();

    fireEvent.change(screen.getByRole("combobox", { name: "Sort users" }), {
      target: { value: "name" },
    });

    await waitFor(() =>
      expect(mocks.listMyCashbackUsers).toHaveBeenCalledWith(
        expect.objectContaining({ sort: "name" }),
      ),
    );
    // Past the search box's debounce, so a cleared search would have fetched.
    await act(() => new Promise((resolve) => setTimeout(resolve, 350)));
    for (const [query] of mocks.listMyCashbackUsers.mock.calls) {
      expect(query).toMatchObject({ search: "mali.k@example.com" });
    }
    expect(screen.queryByText(LINKED_SEARCH_NOT_KEPT)).toBeNull();
  });

  it("given a ?ref= this tab no longer holds (a reload) > then lists every account and says the search was not kept", async () => {
    mocks.searchParams = new URLSearchParams("ref=0123456789abcdef");
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <MyCashbackUsersTable />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(mocks.listMyCashbackUsers).toHaveBeenCalledWith(
        expect.objectContaining({ search: "" }),
      ),
    );
    expect(screen.getByText(LINKED_SEARCH_NOT_KEPT)).toBeInTheDocument();
  });
});
