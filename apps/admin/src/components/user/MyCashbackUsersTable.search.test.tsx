// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
  memberListSearchHref,
} from "@/lib/linkedSearchHandoff";

import MyCashbackUsersTable from "./MyCashbackUsersTable";

afterEach(cleanup);

describe("MyCashbackUsersTable URL search", () => {
  beforeEach(() => {
    mocks.searchParams = new URLSearchParams("search=prajuabmon%40gmail.com");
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
        search: "prajuabmon@gmail.com",
        page: 1,
      }),
    );
  });

  it("given the MyCashback page is already mounted > then a later ?search= still fetches that email", async () => {
    mocks.searchParams = new URLSearchParams();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const ui = (
      <QueryClientProvider client={queryClient}>
        <MyCashbackUsersTable />
      </QueryClientProvider>
    );
    const { rerender } = render(ui);

    await waitFor(() => expect(mocks.listMyCashbackUsers).toHaveBeenCalled());
    expect(mocks.listMyCashbackUsers).toHaveBeenCalledWith(
      expect.objectContaining({ search: "" }),
    );

    mocks.searchParams = new URLSearchParams("search=prajuabmon%40gmail.com");
    rerender(ui);

    await waitFor(() =>
      expect(mocks.listMyCashbackUsers).toHaveBeenCalledWith(
        expect.objectContaining({
          search: "prajuabmon@gmail.com",
          page: 1,
        }),
      ),
    );
  });

  // #5862 P-L4: the top search hands a typed email over in memory (?ref=).
  it("given ?ref= from the top search > then fetches the handed-over email, and the address never held it", async () => {
    const href = memberListSearchHref(
      "/users/mycashback",
      "prajuabmon@gmail.com",
    );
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
        expect.objectContaining({ search: "prajuabmon@gmail.com", page: 1 }),
      ),
    );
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
