// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #9005: the withdrawal card an admin reads on a phone (390px). The admin
 * pays from a banking app, so the card leads with the amount to send and
 * gives the amount, the account number, the account name and a crypto
 * wallet each its own one-tap copy, bound to its own row. A copy tap never
 * opens the request; a tap on the card body still does.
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

// The real modal pulls in the payout form; a dialog stand-in is enough to
// prove which taps open the request.
vi.mock("./ModalWithdraw", () => ({
  default: ({ openModal }: { openModal: unknown }) =>
    openModal ? <div role="dialog" aria-label="Withdrawal request" /> : null,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    countrySet: "all",
    canMutateGlobal: true,
    isHq: true,
  }),
}));

import WithdrawTable from "./WithdrawTable";

function row(overrides: Record<string, unknown>) {
  return {
    _id: "w_1",
    address: "",
    account_name: "Somchai Jaidee",
    bank_name: "Krungthai Bank",
    account_number: "6609840458",
    amount_total: 184.36,
    amount_net: 164.36,
    percent_fee: 0,
    withdraw_fee_final: 20,
    status: "pending",
    method: "bank_transfer",
    tx_hash: "",
    currency: "THB",
    market: "TH",
    createdAt: "2026-08-11T05:00:00.000Z",
    ...overrides,
  };
}

function member(username: string) {
  return {
    _id: `u_${username}`,
    username,
    email: `${username}@example.com`,
    address: "",
  };
}

// 184.36 GGC + 80.59 MCB - 20.00 fee = 244.95 to send.
const bankRow = row({
  _id: "w_bank",
  account_number: " 6609840458 ",
  mycashback_companion: { amount_total: 80.59 },
  user_id: member("somchai"),
});

// 2,292.23 - 20.00 = 2,272.23: grouped on screen, bare on the clipboard.
const bilingualRow = row({
  _id: "w_bilingual",
  account_name: "สมชาย ใจดี | Somchai Jaidee",
  amount_total: 2292.23,
  user_id: member("napat"),
});

const noNameRow = row({
  _id: "w_noname",
  account_name: "",
  account_number: "",
  bank_name: "",
  user_id: member("noname"),
});

const walletRow = row({
  _id: "w_wallet",
  method: "web3",
  address: "  0xAbC1230000000000000000000000000000000Def  ",
  tx_hash: "0xfeedbeef",
  account_name: "",
  account_number: "",
  bank_name: "",
  currency: "USDT",
  amount_total: 25,
  withdraw_fee_final: 1,
  user_id: member("walletuser"),
});

const noCurrencyRow = row({
  _id: "w_nocode",
  currency: "",
  mycashback_companion: { amount_total: 80.59 },
  user_id: member("nocode"),
});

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

function stubClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}

async function renderQueue(rows: unknown[]) {
  mocks.getWithdraws.mockImplementation((q?: { status?: string }) =>
    Promise.resolve(q?.status === "pending" ? page(rows) : page([])),
  );
  render(<WithdrawTable />);
  await screen.findAllByRole("article");
}

function cardOf(username: string): HTMLElement {
  const card = screen
    .getByText(username, { selector: "h3" })
    .closest("article");
  if (!card) throw new Error(`no card for ${username}`);
  return card;
}

/** The value cell of one labelled fact, so a button is bound to its row. */
function factValue(card: HTMLElement, label: string): HTMLElement {
  const value = within(card).getByText(label, {
    selector: "dt",
  }).nextElementSibling;
  if (!(value instanceof HTMLElement) || value.tagName !== "DD") {
    throw new Error(`no value for ${label}`);
  }
  return value;
}

async function tap(element: HTMLElement) {
  await act(async () => {
    fireEvent.click(element);
  });
}

beforeEach(() => {
  mocks.searchParams = new URLSearchParams();
  setViewport(390);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("WithdrawTable > the phone card (#9005)", () => {
  it("given a bank request with a MyCashback leg > then Transfer is drawn large, with each leg in its own currency", async () => {
    await renderQueue([bankRow]);

    const transfer = factValue(cardOf("somchai"), "Transfer");
    expect(transfer).toHaveClass("text-head-md", "font-semibold");
    expect(transfer).toHaveTextContent("244.95 THB");
    expect(transfer).toHaveTextContent("GGC 184.36 THB");
    expect(transfer).toHaveTextContent("MCB 80.59 THB");
    expect(transfer).toHaveTextContent("Fee 20.00 THB");
  });

  it("given a tap on Transfer's copy > then the bare amount goes on the clipboard and the request stays closed", async () => {
    const writeText = stubClipboard();
    await renderQueue([bilingualRow]);

    const transfer = factValue(cardOf("napat"), "Transfer");
    expect(transfer).toHaveTextContent("2,272.23 THB");
    await tap(
      within(transfer).getByRole("button", { name: "Copy transfer amount" }),
    );

    expect(writeText).toHaveBeenCalledWith("2272.23");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("given a bank request > then the account number copies trimmed, and the bank name has no copy", async () => {
    const writeText = stubClipboard();
    await renderQueue([bankRow]);
    const card = cardOf("somchai");

    expect(factValue(card, "Bank")).toHaveTextContent("Krungthai Bank");
    expect(
      within(factValue(card, "Bank")).queryByRole("button"),
    ).not.toBeInTheDocument();

    const account = factValue(card, "Account no.");
    expect(account).toHaveTextContent("6609840458");
    await tap(
      within(account).getByRole("button", { name: "Copy account number" }),
    );
    expect(writeText).toHaveBeenCalledWith("6609840458");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("given one account name > then it copies as written", async () => {
    const writeText = stubClipboard();
    await renderQueue([bankRow]);

    const name = factValue(cardOf("somchai"), "Account Name");
    expect(name).toHaveTextContent("Somchai Jaidee");
    await tap(within(name).getByRole("button", { name: "Copy account name" }));
    expect(writeText).toHaveBeenCalledWith("Somchai Jaidee");
  });

  it("given a Thai and English name > then each has its own row and copies only its own half", async () => {
    const writeText = stubClipboard();
    await renderQueue([bilingualRow]);
    const card = cardOf("napat");

    await tap(
      within(factValue(card, "Thai Name")).getByRole("button", {
        name: "Copy Thai name",
      }),
    );
    expect(writeText).toHaveBeenLastCalledWith("สมชาย ใจดี");

    await tap(
      within(factValue(card, "English Name")).getByRole("button", {
        name: "Copy English name",
      }),
    );
    expect(writeText).toHaveBeenLastCalledWith("Somchai Jaidee");
  });

  it("given no name, account number or bank > then each reads N/A with nothing to copy", async () => {
    await renderQueue([noNameRow]);
    const card = cardOf("noname");

    for (const label of ["Bank", "Account no.", "Account Name"]) {
      const value = factValue(card, label);
      expect(value).toHaveTextContent("N/A");
      expect(within(value).queryByRole("button")).not.toBeInTheDocument();
    }
  });

  it("given a crypto request > then the wallet copies trimmed and the transaction hash copies, with no bank rows", async () => {
    const writeText = stubClipboard();
    await renderQueue([walletRow]);
    const card = cardOf("walletuser");

    await tap(
      within(factValue(card, "Wallet")).getByRole("button", {
        name: "Copy wallet address",
      }),
    );
    expect(writeText).toHaveBeenLastCalledWith(
      "0xAbC1230000000000000000000000000000000Def",
    );

    await tap(
      within(factValue(card, "Tx hash")).getByRole("button", {
        name: "Copy transaction hash",
      }),
    );
    expect(writeText).toHaveBeenLastCalledWith("0xfeedbeef");

    expect(
      within(card).queryByText("Account no.", { selector: "dt" }),
    ).not.toBeInTheDocument();
  });

  it("given a crypto request with no hash yet > then there is no hash row", async () => {
    await renderQueue([{ ...walletRow, tx_hash: "  " }]);

    expect(
      within(cardOf("walletuser")).queryByText("Tx hash", { selector: "dt" }),
    ).not.toBeInTheDocument();
  });

  it("given a request with no currency > then the amounts print with no code, never THB", async () => {
    const writeText = stubClipboard();
    await renderQueue([noCurrencyRow]);

    const transfer = factValue(cardOf("nocode"), "Transfer");
    expect(transfer).toHaveTextContent("244.95");
    expect(transfer).toHaveTextContent("GGC 184.36 · MCB 80.59 · Fee 20.00");
    expect(transfer).not.toHaveTextContent("THB");
    await tap(
      within(transfer).getByRole("button", { name: "Copy transfer amount" }),
    );
    expect(writeText).toHaveBeenCalledWith("244.95");
  });

  it("given a tap on the card body > then the request opens", async () => {
    await renderQueue([bankRow]);

    await tap(screen.getByText("somchai", { selector: "h3" }));

    expect(
      screen.getByRole("dialog", { name: "Withdrawal request" }),
    ).toBeInTheDocument();
  });
});
