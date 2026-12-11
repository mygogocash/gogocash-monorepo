// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #9005: the desktop METHOD cell picks wallet or bank lines from the stored
 * method, as the phone card does. No stored row says `web3` (only the list
 * filter uses that word), so a crypto payout must show its wallet address and
 * hash, never "Bank Name: N/A" with the member's username as the account name.
 */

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

function renderRow(overrides: Record<string, unknown>) {
  const pending = {
    data: [
      {
        _id: "withdraw-1",
        address: "",
        account_name: "Somchai Jaidee",
        bank_name: "Siam Commercial Bank",
        account_number: "9876543210",
        amount_total: 2233.94,
        amount_net: 2233.94,
        percent_fee: 0,
        status: "pending",
        method: "bank_transfer",
        tx_hash: "",
        user_id: {
          _id: "user-1",
          username: "walletuser",
          email: "a@example.com",
        },
        conversion_id: [] as number[],
        currency: "THB",
        createdAt: "2026-08-08T05:00:00.000Z",
        ...overrides,
      },
    ],
    pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
  };
  mocks.getWithdraws.mockImplementation((q?: { status?: string }) =>
    Promise.resolve(
      q?.status === "pending"
        ? pending
        : {
            data: [],
            pagination: { page: 1, limit: 10, total: 0, totalPages: 1 },
          },
    ),
  );
  render(<WithdrawTable />);
}

/** The METHOD cell's leaf lines, read from the <p> elements directly. */
async function readMethodLines(): Promise<string[]> {
  let lines: string[] = [];
  await waitFor(() => {
    lines = Array.from(document.querySelectorAll("td p"))
      .map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim())
      .filter((t) =>
        /^(Address|Transaction Hash|Bank Name|Account Number):/.test(t),
      );
    expect(lines.length).toBeGreaterThan(0);
  });
  return lines;
}

/** The METHOD cell's line for one label, so a button is bound to its line. */
function methodLine(label: string): HTMLElement {
  const line = Array.from(document.querySelectorAll("td p")).find((el) =>
    (el.textContent ?? "").trim().startsWith(`${label}:`),
  );
  if (!(line instanceof HTMLElement)) throw new Error(`no ${label} line`);
  return line;
}

function stubClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}

beforeEach(() => {
  mocks.searchParams = new URLSearchParams();
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: 1280,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("WithdrawTable METHOD cell (#9005)", () => {
  it("given a stored minipay_manual request > then the cell shows the wallet and the hash, and no bank lines", async () => {
    renderRow({
      method: "minipay_manual",
      address: "0x7a3f9b2c4d5e6f708192a3b4c5d6e7f8091a2c91",
      tx_hash: "0xfeedbeef",
      account_name: "walletuser",
      bank_name: "",
      account_number: "",
      currency: "USDC",
    });

    expect(await readMethodLines()).toEqual([
      "Address: 0x7a3f9b2c4d5e6f708192a3b4c5d6e7f8091a2c91",
      "Transaction Hash: 0xfeedbeef",
    ]);
  });

  it("given a stored bank_transfer request > then the cell shows the bank lines and no wallet", async () => {
    renderRow({});

    expect(await readMethodLines()).toEqual([
      "Bank Name: Siam Commercial Bank",
      "Account Number: 9876543210",
    ]);
  });

  // CodeRabbit on 38a8d2fea3: "N/A" is a placeholder, not a value. A wallet
  // payout has no hash until it is paid, so a copy button there would put
  // "N/A" on the clipboard and say it worked.
  it("given a stored minipay_manual request with no hash yet > then the hash reads N/A with nothing to copy, and the address copies trimmed", async () => {
    const writeText = stubClipboard();
    renderRow({
      method: "minipay_manual",
      address: "  0x7a3f9b2c4d5e6f708192a3b4c5d6e7f8091a2c91 ",
      tx_hash: "",
      account_name: "walletuser",
      bank_name: "",
      account_number: "",
      currency: "USDC",
    });

    expect(await readMethodLines()).toEqual([
      "Address: 0x7a3f9b2c4d5e6f708192a3b4c5d6e7f8091a2c91",
      "Transaction Hash: N/A",
    ]);
    expect(
      within(methodLine("Transaction Hash")).queryByRole("button"),
    ).toBeNull();

    await act(async () => {
      fireEvent.click(within(methodLine("Address")).getByRole("button"));
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(
      "0x7a3f9b2c4d5e6f708192a3b4c5d6e7f8091a2c91",
    );
  });

  it("given a wallet request whose address and hash are only spaces > then both read N/A with nothing to copy", async () => {
    renderRow({
      method: "on_chain",
      address: "   ",
      tx_hash: " \n ",
      bank_name: "",
      account_number: "",
      currency: "USDC",
    });

    expect(await readMethodLines()).toEqual([
      "Address: N/A",
      "Transaction Hash: N/A",
    ]);
    expect(within(methodLine("Address")).queryByRole("button")).toBeNull();
    expect(
      within(methodLine("Transaction Hash")).queryByRole("button"),
    ).toBeNull();
  });

  it("given a bank request with no bank name or account number > then each reads N/A with nothing to copy", async () => {
    renderRow({ bank_name: "", account_number: "  " });

    expect(await readMethodLines()).toEqual([
      "Bank Name: N/A",
      "Account Number: N/A",
    ]);
    expect(within(methodLine("Bank Name")).queryByRole("button")).toBeNull();
    expect(
      within(methodLine("Account Number")).queryByRole("button"),
    ).toBeNull();
  });

  it("given a bank request with no account name > then it reads N/A with nothing to copy", async () => {
    renderRow({ account_name: "  " });

    await readMethodLines();
    const name = methodLine("Account Name");
    expect((name.textContent ?? "").trim()).toBe("Account Name: N/A");
    expect(within(name).queryByRole("button")).toBeNull();
  });

  it("given a bank request with an account name > then the name copies", async () => {
    const writeText = stubClipboard();
    renderRow({});

    await readMethodLines();
    await act(async () => {
      fireEvent.click(
        within(methodLine("Account Name")).getByRole("button", {
          name: "Copy account name",
        }),
      );
    });
    expect(writeText).toHaveBeenCalledWith("Somchai Jaidee");
  });
});
