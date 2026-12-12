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
  useRouter: () => ({
    replace: mocks.replace,
    push: mocks.push,
  }),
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

function withdrawRow(overrides: Record<string, unknown>) {
  return {
    _id: "withdraw-1",
    address: "",
    account_name: "Pholchavate",
    bank_name: "Siam Commercial Bank",
    account_number: "4370161027",
    amount_total: 2233.94,
    amount_net: 2233.94,
    percent_fee: 0,
    status: "pending",
    method: "bank_transfer",
    tx_hash: "",
    tx_hash_record: "",
    user_id: {
      _id: "user-1",
      username: "Jobjob 3",
      email: "member3@example.com",
    },
    conversion_id: [] as number[],
    currency: "THB",
    mycashback_id: [] as string[],
    createdAt: new Date("2026-08-08T10:37:46.000Z"),
    updatedAt: new Date("2026-08-08T10:37:46.000Z"),
    __v: 0,
    slip_file: "",
    ...overrides,
  };
}

function renderRow(overrides: Record<string, unknown>) {
  // The screen makes two requests — the Pending queue and the handled table.
  // Answering both with the same fixture renders it twice, so every label
  // assertion below would match two nodes.
  //
  // This suite is about the ORDER (wallet) label, which the Pending queue
  // deliberately omits — that queue is scanned to decide a payout, not to
  // reconcile one. So the row is served as `approved` to the handled table,
  // which is the only place ORDER is rendered and therefore the only place this
  // behaviour can be observed at all.
  mocks.getWithdraws.mockImplementation((q?: { status?: string }) =>
    Promise.resolve(
      q?.status === "pending"
        ? {
            data: [],
            pagination: { page: 1, limit: 10, total: 0, totalPages: 1 },
          }
        : {
            data: [withdrawRow({ status: "approved", ...overrides })],
            pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
          },
    ),
  );
  render(<WithdrawTable />);
}

/**
 * The ORDER line is a single element with only text nodes inside
 * (`ORDER: {label}`), so filtering to childless elements isolates it from
 * every ancestor whose textContent also happens to contain it.
 */
async function readOrderLabel(): Promise<string> {
  const el = await waitFor(() =>
    screen.getByText(
      (_content, element) =>
        element?.children.length === 0 &&
        (element?.textContent?.trim() ?? "").startsWith("ORDER:"),
    ),
  );
  return (el.textContent ?? "").replace(/\s+/g, " ").trim();
}

describe("WithdrawTable wallet (ORDER) label", () => {
  beforeEach(() => {
    mocks.clearError.mockReset();
    mocks.replace.mockReset();
    mocks.push.mockReset();
    mocks.getWithdraws.mockReset();
    mocks.searchParams = new URLSearchParams();
  });

  afterEach(() => {
    cleanup();
  });

  // The label used to infer the wallet from `conversion_id`, so a GoGoCash row
  // that carried no conversion ids was printed as "MCB". On a GGC+MCB pair that
  // made BOTH rows read "MCB", which is what an operator sees immediately
  // before releasing a payout — the pair looks like a duplicate MyCashback
  // request. Only `mycashback_id` is written by the MyCashback companion
  // builder, so it is the authoritative marker.
  it("given a GoGoCash row with no conversion ids > then still labels it GGC", async () => {
    renderRow({ conversion_id: [], mycashback_id: [] });

    expect(await readOrderLabel()).toBe("ORDER: GGC");
  });

  it("given a MyCashback companion row > then labels it MCB", async () => {
    renderRow({ conversion_id: [], mycashback_id: ["mcb-account-1"] });

    expect(await readOrderLabel()).toBe("ORDER: MCB");
  });

  it("given a GoGoCash row with conversion ids > then still labels it GGC", async () => {
    renderRow({ conversion_id: [771514825], mycashback_id: [] });

    expect(await readOrderLabel()).toBe("ORDER: GGC");
  });
});
