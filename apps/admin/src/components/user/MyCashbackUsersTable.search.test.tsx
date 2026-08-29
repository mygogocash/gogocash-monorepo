// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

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

import MyCashbackUsersTable from "./MyCashbackUsersTable";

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
});
