// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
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

function renderRow(overrides: Record<string, unknown>) {
  // The fixture row is `pending`, so only the Pending queue should receive
  // it. Answering both requests with the same row renders every amount twice
  // and the text assertions below match two nodes each.
  const pageFor = {
    data: [
      {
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
      },
    ],
    pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
  };
  mocks.getWithdraws.mockImplementation((q?: { status?: string }) =>
    Promise.resolve(
      q?.status === "pending"
        ? pageFor
        : {
            data: [],
            pagination: { page: 1, limit: 10, total: 0, totalPages: 1 },
          },
    ),
  );
  render(<WithdrawTable />);
}

/** Isolates the AMOUNT cell's leaf lines from every ancestor's textContent. */
async function readAmountLines(): Promise<string[]> {
  let lines: string[] = [];
  await waitFor(() => {
    // Read the leaf <p> lines directly: the enclosing <td> also starts with
    // "GGC:", so a text query would match both the cell and its lines.
    lines = Array.from(document.querySelectorAll("td p"))
      .map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim())
      .filter((t) => /^(GGC|MCB|Fee|Transfer):/.test(t));
    expect(lines.length).toBeGreaterThan(0);
  });
  return lines;
}

describe("WithdrawTable AMOUNT cell", () => {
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

  // The founder's real request: 2,233.94 GGC + 58.29 MCB less a 20 THB fee.
  it("given a request with an MCB companion > then shows GGC, MCB, fee and net total", async () => {
    renderRow({
      withdraw_fee_final: 20,
      mycashback_companion: { amount_total: 58.29 },
    });

    expect(await readAmountLines()).toEqual([
      "GGC: 2,233.94 THB",
      "MCB: 58.29 THB",
      "Fee: 20.00 THB",
      "Transfer: 2,272.23 THB",
    ]);
  });

  // "MCB only appear for the conversion that included MCB amount."
  it("given no MCB companion > then the MCB line is omitted entirely", async () => {
    renderRow({ withdraw_fee_final: 20 });

    expect(await readAmountLines()).toEqual([
      "GGC: 2,233.94 THB",
      "Fee: 20.00 THB",
      "Transfer: 2,213.94 THB",
    ]);
  });

  it("lets the operator copy the transfer amount without grouping commas", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    renderRow({ withdraw_fee_final: 20 });
    await readAmountLines();

    const copy = document.querySelector('button[title="Copy transfer amount"]');
    expect(copy).toBeTruthy();
    fireEvent.click(copy!);

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("2213.94");
    });
  });

  it("given a 0 THB MCB balance > then the MCB line is omitted entirely", async () => {
    renderRow({
      withdraw_fee_final: 20,
      mycashback_companion: { amount_total: 0 },
    });

    const lines = await readAmountLines();
    expect(lines.some((line) => line.startsWith("MCB:"))).toBe(false);
  });

  // percent_fee is 0 on every bank transfer, so a percentage-only render made
  // real fees invisible. The absolute fee is what leaves the account.
  it("given a crypto row priced by percentage > then the fee renders as an absolute amount", async () => {
    renderRow({
      method: "crypto",
      currency: "USD",
      amount_total: 500,
      percent_fee: 5,
      withdraw_fee_final: undefined,
    });

    expect(await readAmountLines()).toEqual([
      "GGC: 500.00 USD",
      "Fee: 25.00 USD",
      "Transfer: 475.00 USD",
    ]);
  });

  it("given a USDC row past 2 decimals > then the cell shows six decimals and copies the exact transfer (#3106 owner call 3)", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    renderRow({
      method: "crypto",
      currency: "USDC",
      amount_total: 10.5555,
      withdraw_fee_final: 0.335,
    });

    expect(await readAmountLines()).toEqual([
      "GGC: 10.5555 USDC",
      "Fee: 0.335 USDC",
      "Transfer: 10.2205 USDC",
    ]);

    const copy = document.querySelector('button[title="Copy transfer amount"]');
    expect(copy).toBeTruthy();
    fireEvent.click(copy!);

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("10.2205");
    });
  });

  it("given a USDC MCB companion past 6 decimals > then the MCB line keeps six decimals, cut (#3106 owner call 3)", async () => {
    renderRow({
      method: "crypto",
      currency: "USDC",
      amount_total: 10.5555,
      withdraw_fee_final: 0.335,
      mycashback_companion: { amount_total: 0.1234567 },
    });

    expect(await readAmountLines()).toEqual([
      "GGC: 10.5555 USDC",
      "MCB: 0.123456 USDC",
      "Fee: 0.335 USDC",
      "Transfer: 10.343956 USDC",
    ]);
  });
});
