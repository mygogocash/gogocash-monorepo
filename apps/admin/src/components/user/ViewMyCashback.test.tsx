// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const mocks = vi.hoisted(() => ({
  fetcher: vi.fn(async () => [
    {
      _id: "mcb-1",
      phoneNumber: "+66810000000",
      buyerId: "buyer-1",
      createdAt: "2026-01-15T10:00:00.000Z",
      balance: [
        {
          _id: "bal-1",
          amount: 120.5,
          currency: "THB",
          countryCode: "TH",
          lastUpdated: "2026-02-01T12:00:00.000Z",
        },
      ],
    },
  ]),
}));

vi.mock("@/lib/axios/client", () => ({
  fetcher: mocks.fetcher,
}));

import ViewMyCashback from "./ViewMyCashback";

afterEach(() => {
  cleanup();
  mocks.fetcher.mockClear();
});

function renderModal() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ViewMyCashback id="u-1" openModal setOpenModal={() => {}} />
    </QueryClientProvider>,
  );
}

describe("ViewMyCashback", () => {
  it("given accounts with balances > then shows account table headers and balance columns", async () => {
    renderModal();

    await waitFor(() => {
      expect(screen.getByText("buyer-1")).toBeInTheDocument();
    });

    const accountsTable = screen.getByTestId("view-mycashback-accounts-table");
    expect(accountsTable).toBeInTheDocument();
    for (const header of ["Phone", "Buyer ID", "Created", "Balances"]) {
      expect(
        screen.getByRole("columnheader", { name: header }),
      ).toBeInTheDocument();
    }
    for (const header of ["Amount", "Currency", "Country", "Last updated"]) {
      expect(
        screen.getByRole("columnheader", { name: header }),
      ).toBeInTheDocument();
    }
    expect(screen.getByText("120.5")).toBeInTheDocument();
    expect(screen.getByText("THB")).toBeInTheDocument();
    expect(screen.queryByText("Balance Amount:")).not.toBeInTheDocument();
  });
});

describe("ViewMyCashback layout guard", () => {
  it("uses shared MyCashbackBalancesTable — not stacked account cards", () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(resolve(dir, "ViewMyCashback.tsx"), "utf8");
    expect(source).toContain("MyCashbackBalancesTable");
    expect(source).toContain("view-mycashback-accounts-table");
    expect(source).not.toContain("Balance Amount:");
    expect(source).not.toMatch(/myCashback\?\.map[\s\S]*border-b pb-2/);
  });
});
