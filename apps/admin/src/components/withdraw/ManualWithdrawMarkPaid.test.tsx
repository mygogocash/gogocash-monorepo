// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "@/lib/api";
import { Status, type WithdrawList } from "@/types/withdraw";
import { ManualWithdrawMarkPaid } from "./ManualWithdrawMarkPaid";

vi.mock("@/lib/api", () => ({
  apiClient: { markWithdrawPaid: vi.fn() },
}));

const markPaidMock = vi.mocked(apiClient.markWithdrawPaid);
const TX_HASH = `0x${"b".repeat(64)}`;
const RECIPIENT = `0x${"a".repeat(40)}`;

function withdrawal(patch: Partial<WithdrawList> = {}): WithdrawList {
  return {
    _id: "withdraw-1",
    address: RECIPIENT,
    amount_net: 50,
    amount_total: 50,
    chain: "CELO",
    currency: "CUSD",
    status: Status.Pending,
    withdraw_mode: "manual",
    ...patch,
  } as WithdrawList;
}

beforeEach(() => {
  markPaidMock.mockReset();
  markPaidMock.mockResolvedValue({ success: true, data: {} });
});

afterEach(cleanup);

describe("ManualWithdrawMarkPaid", () => {
  it("fails closed instead of defaulting a missing currency to USDT", () => {
    render(<ManualWithdrawMarkPaid withdraw={withdrawal({ currency: "" })} />);

    expect(
      screen.getByText(
        /missing a valid chain, currency, amount, or recipient/i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /mark as paid/i }),
    ).not.toBeInTheDocument();
  });

  it("requires acknowledgement and submits the exact normalized payout tuple once", async () => {
    render(<ManualWithdrawMarkPaid withdraw={withdrawal()} />);

    expect(screen.getByText(/50 cUSD/i)).toBeInTheDocument();
    expect(screen.getByText(RECIPIENT)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /mark as paid/i }));
    fireEvent.change(screen.getByPlaceholderText("0x…"), {
      target: { value: TX_HASH },
    });

    const confirm = screen.getByRole("button", { name: /confirm paid/i });
    expect(confirm).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(markPaidMock).toHaveBeenCalledWith("withdraw-1", {
        txHash: TX_HASH,
        chain: "CELO",
        currency: "cUSD",
        amount: 50,
        recipient: RECIPIENT,
      }),
    );
    expect(markPaidMock).toHaveBeenCalledTimes(1);
  });
});
