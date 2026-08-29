// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listMyCashbackUsers: vi.fn(),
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

function setViewport(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
}

beforeEach(() => {
  mocks.listMyCashbackUsers.mockReset().mockResolvedValue({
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

afterEach(() => {
  setViewport(1280);
  cleanup();
});

describe("MyCashbackUsersTable list layout", () => {
  it("given a phone-width container > then each user is a card, not a table row", async () => {
    setViewport(800);
    renderTable();
    expect(await screen.findByRole("article")).toBeInTheDocument();
    expect(screen.getByText("Somchai Jai")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given a desktop-width container > then the table is still shown", async () => {
    setViewport(1280);
    renderTable();
    await waitFor(() => {
      expect(
        screen.getByRole("columnheader", { name: "User" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });
});
