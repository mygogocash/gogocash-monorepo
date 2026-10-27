// @vitest-environment happy-dom
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getTransactions: vi.fn(),
  getTransactionDetail: vi.fn(),
  getTransactionExport: vi.fn(),
  putTransactionFlag: vi.fn(),
}));

vi.mock("@/lib/api/adminModulesApi", () => api);
vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

import TransactionsManagement from "./TransactionsManagement";

function renderTable() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(TransactionsManagement),
    ),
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
  api.getTransactions.mockReset().mockResolvedValue({
    data: [
      {
        id: "tx-1",
        userName: "Somchai",
        merchantName: "Shop A",
        amount: 120,
        cashbackEarned: 5,
        type: "purchase",
        status: "completed",
      },
    ],
    page: 1,
    totalPages: 1,
    total: 1,
    limit: 12,
  });
});

afterEach(() => {
  setViewport(1280);
  cleanup();
});

describe("TransactionsManagement list layout", () => {
  it("given a phone-width container > then each transaction is a card, not a table row", async () => {
    setViewport(800);
    renderTable();
    expect(await screen.findByRole("article")).toBeInTheDocument();
    expect(screen.getByText("Somchai")).toBeInTheDocument();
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

describe("TransactionsManagement withdrawal status (#3473)", () => {
  it("given an ended withdrawal > then it reads Expired, and another rejection still reads rejected", async () => {
    setViewport(1280);
    api.getTransactions.mockResolvedValue({
      data: [
        {
          id: "w-expired",
          userName: "Somchai",
          merchantName: "",
          amount: 500,
          cashbackEarned: 0,
          type: "withdrawal",
          status: "rejected",
          rejection_code: "payout_details_expired",
        },
        {
          id: "w-rejected",
          userName: "Nok",
          merchantName: "",
          amount: 500,
          cashbackEarned: 0,
          type: "withdrawal",
          status: "rejected",
        },
      ],
      page: 1,
      totalPages: 1,
      total: 2,
      limit: 12,
    });
    renderTable();

    await waitFor(() => {
      expect(screen.getAllByText("Expired").length).toBeGreaterThan(0);
    });
    expect(screen.getAllByText("rejected").length).toBeGreaterThan(0);
  });
});
