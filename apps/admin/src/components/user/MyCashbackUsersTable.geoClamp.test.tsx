// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listMyCashbackUsers: vi.fn(),
  countrySet: "all" as "all" | readonly string[],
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
    countrySet: mocks.countrySet,
    can: () => true,
    isHq: mocks.countrySet === "all",
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

import MyCashbackUsersTable from "./MyCashbackUsersTable";

function renderTable() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MyCashbackUsersTable />
    </QueryClientProvider>,
  );
}

describe("MyCashbackUsersTable geo clamp", () => {
  beforeEach(() => {
    mocks.listMyCashbackUsers.mockReset();
    mocks.countrySet = "all";
    mocks.listMyCashbackUsers.mockResolvedValue({
      data: [
        {
          _id: "u1",
          firstName: "Somchai",
          lastName: "Jai",
          email: "somchai@example.com",
        },
      ],
      pagination: { page: 1, limit: 12, total: 1, totalPages: 1 },
    });
  });

  // vitest.config does not enable `globals`, so RTL auto-cleanup never
  // registers. Without this, the first test's table stays mounted and the
  // country-assignment case finds two "Somchai Jai" nodes (Depot CI).
  afterEach(() => {
    cleanup();
  });

  it("loads the list without inventing a market filter", async () => {
    renderTable();
    await waitFor(() =>
      expect(mocks.listMyCashbackUsers).toHaveBeenCalledWith({
        page: 1,
        limit: 12,
        search: "",
        sort: "newest",
        status: "",
        banned: "",
      }),
    );
    expect(await screen.findByText("Somchai Jai")).toBeInTheDocument();
    expect(mocks.listMyCashbackUsers.mock.calls[0]?.[0]).not.toHaveProperty(
      "market",
    );
  });

  it("does not fetch when the country assignment is empty", async () => {
    mocks.countrySet = [];
    renderTable();
    expect(
      await screen.findByText(/no mycashback users match your search/i),
    ).toBeInTheDocument();
    expect(mocks.listMyCashbackUsers).not.toHaveBeenCalled();
  });

  it("still fetches for a country assignment and does not send market", async () => {
    mocks.countrySet = ["TH"];
    renderTable();
    await waitFor(() => expect(mocks.listMyCashbackUsers).toHaveBeenCalled());
    expect(await screen.findByText("Somchai Jai")).toBeInTheDocument();
    for (const call of mocks.listMyCashbackUsers.mock.calls) {
      expect(call[0]).not.toHaveProperty("market");
    }
  });
});
