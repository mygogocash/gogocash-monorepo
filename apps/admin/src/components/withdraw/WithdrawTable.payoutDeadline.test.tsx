// @vitest-environment happy-dom
/**
 * #3473: a request waiting on the member shows, under its status, the countdown
 * to the last day the expiry job stored and the day the member was asked. The
 * date is the job's, never the ask plus 15 days, and dates left on a request
 * that is no longer waiting are never shown.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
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

// The ask is a local time, as the admin prints it; the deadline is stored.
const askedAt = new Date(2026, 9, 13, 20, 10).toISOString();
// Due 29 Oct 00:00 Bangkok, so the member's last day is 28 Oct.
const storedDeadline = "2026-10-28T17:00:00.000Z";

const row = (
  id: string,
  username: string,
  overrides: Record<string, unknown>,
) => ({
  _id: id,
  address: "",
  account_name: "Somchai",
  bank_name: "SCB",
  account_number: "1234567890",
  amount_total: 500,
  amount_net: 480,
  percent_fee: 4,
  method: "bank_transfer",
  tx_hash: "",
  currency: "THB",
  market: "TH",
  createdAt: "2026-08-11T13:30:55.000Z",
  user_id: {
    _id: `u_${id}`,
    username,
    email: `${username}@example.com`,
    address: "",
  },
  ...overrides,
});

const handled = [
  row("w_due", "due", {
    status: "awaiting_payout_details",
    payout_correction_requested_at: askedAt,
    payout_correction_expires_at: storedDeadline,
  }),
  row("w_unstamped", "unstamped", {
    status: "awaiting_payout_details",
    payout_correction_requested_at: askedAt,
  }),
  // An admin rejected it while it waited: its dates stay on the row.
  row("w_decided", "decided", {
    status: "rejected",
    payout_correction_requested_at: askedAt,
    payout_correction_expires_at: storedDeadline,
  }),
];

const page = (data: unknown[]) => ({
  data,
  pagination: { page: 1, limit: 10, total: data.length, totalPages: 1 },
});

function setViewport(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
}

const tableRow = (username: string) =>
  screen.getByText(`User: ${username}`).closest("tr") as HTMLElement;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-14T03:00:00.000Z"));
  mocks.searchParams = new URLSearchParams();
  mocks.getWithdraws.mockImplementation((q?: { status?: string }) =>
    Promise.resolve(q?.status === "pending" ? page([]) : page(handled)),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setViewport(1024);
});

describe("withdraw list > the payout-details deadline (#3473)", () => {
  it("an awaiting request shows the stored countdown and its ask day; nothing is computed, and a decided row shows nothing", async () => {
    setViewport(1280);
    render(<WithdrawTable />);
    await screen.findByText("User: due");

    expect(
      within(tableRow("due")).getByText("Expires in 14 days"),
    ).toBeTruthy();
    expect(within(tableRow("due")).getByText("Asked 13/10/2026")).toBeTruthy();

    // No stored deadline yet: the ask day only, never 13 Oct plus 15 days.
    expect(
      within(tableRow("unstamped")).getByText("Asked 13/10/2026"),
    ).toBeTruthy();
    expect(
      within(tableRow("unstamped")).queryByText(/^Expires|Deadline passed/),
    ).toBeNull();

    // A decided request keeps its old dates on the row; the list ignores them.
    expect(
      within(tableRow("decided")).queryByText(/^Expires|^Asked/),
    ).toBeNull();
  });

  it("a pending or returned request that still carries both dates shows neither line, beside an awaiting one that does", async () => {
    mocks.getWithdraws.mockImplementation((q?: { status?: string }) =>
      Promise.resolve(
        q?.status === "pending"
          ? page([])
          : page([
              handled[0],
              // The member fixed their details: Pending again, both dates left on the row.
              row("w_fixed", "fixed", {
                status: "pending",
                payout_correction_requested_at: askedAt,
                payout_correction_expires_at: storedDeadline,
              }),
              // The bank sent the transfer back: Returned, the old dates still on the row.
              row("w_returned", "returned", {
                status: "returned",
                payout_correction_requested_at: askedAt,
                payout_correction_expires_at: storedDeadline,
              }),
            ]),
      ),
    );
    setViewport(1280);
    render(<WithdrawTable />);
    await screen.findByText("User: fixed");

    // The same dates show on the request still waiting, so only the status hides them.
    expect(
      within(tableRow("due")).getByText("Expires in 14 days"),
    ).toBeTruthy();
    for (const username of ["fixed", "returned"]) {
      expect(
        within(tableRow(username)).queryByText(
          /^Expires|^Asked|Deadline passed/,
        ),
      ).toBeNull();
    }
  });

  it("on a phone-width list each awaiting card carries the same lines as one fact", async () => {
    setViewport(800);
    render(<WithdrawTable />);

    expect(
      await screen.findByText("Expires in 14 days · Asked 13/10/2026"),
    ).toBeTruthy();
    // The card with no stored deadline.
    expect(screen.getByText("Asked 13/10/2026")).toBeTruthy();
    expect(screen.getAllByText("Bank details request")).toHaveLength(2);
  });
});
