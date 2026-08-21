// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  clearError: vi.fn(),
  getWithdraws: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  searchParams: new URLSearchParams(),
}));

vi.mock("@/hooks/useApi", () => ({
  useApi: () => ({
    loading: false,
    error: null,
    getWithdraws: mocks.getWithdraws,
    clearError: mocks.clearError,
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace, push: mocks.push }),
  useSearchParams: () => mocks.searchParams,
}));

vi.mock("./ModalWithdraw", () => ({ default: () => null }));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    countrySet: "all",
    canMutateGlobal: true,
    isHq: true,
  }),
}));

import WithdrawTable from "./WithdrawTable";

const pendingRow = {
  _id: "w_p",
  address: "",
  account_name: "Somchai",
  bank_name: "SCB",
  account_number: "1234567890",
  amount_total: 500,
  amount_net: 480,
  percent_fee: 4,
  status: "pending",
  method: "bank_transfer",
  tx_hash: "",
  tx_hash_record: "",
  currency: "THB",
  market: "TH",
  createdAt: "2026-08-11T13:30:55.000Z",
  user_id: {
    _id: "u_1",
    username: "somchai",
    email: "somchai@example.com",
    address: "",
  },
};

function page(data: unknown[]) {
  return {
    data,
    pagination: { page: 1, limit: 10, total: data.length, totalPages: 1 },
  };
}

function setViewport(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
}

beforeEach(() => {
  mocks.searchParams = new URLSearchParams();
  mocks.getWithdraws.mockImplementation((q?: { status?: string }) =>
    Promise.resolve(q?.status === "pending" ? page([pendingRow]) : page([])),
  );
});

afterEach(cleanup);

describe("WithdrawTable list layout", () => {
  it("given a phone-width container > then each request is a card, not a table row", async () => {
    setViewport(800);
    render(<WithdrawTable />);
    expect(await screen.findByRole("article")).toBeInTheDocument();
    expect(screen.getByText("somchai")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given a desktop-width container > then the table is still shown", async () => {
    setViewport(1280);
    render(<WithdrawTable />);
    await waitFor(() => {
      expect(
        screen.getByRole("columnheader", { name: "User" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });
});
