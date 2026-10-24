// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DataWithdrawsList } from "@/types/api";

const h = vi.hoisted(() => ({
  patch: vi.fn(),
  markWithdrawPaid: vi.fn(),
}));

vi.mock("@/lib/axios/client", () => ({ default: { patch: h.patch } }));
vi.mock("@/lib/api", () => ({
  apiClient: { markWithdrawPaid: h.markWithdrawPaid },
}));
vi.mock("@/hooks/useObjectUrl", () => ({
  useObjectUrl: (file: File | null) => (file ? "blob:slip" : null),
}));

import WithdrawPanel from "./WithdrawPanel";
import {
  approvedBank,
  awaitingBank,
  manualCrypto,
  pendingBank,
  RECIPIENT,
  rejectedBank,
} from "./withdrawFixtures";

const HASH = `0x${"9c".repeat(32)}`;

function renderPanel(
  row: DataWithdrawsList,
  { canDecide = true, canMarkPaid = true } = {},
) {
  const onDone = vi.fn();
  const onClose = vi.fn();
  render(
    <WithdrawPanel
      row={row}
      canDecide={canDecide}
      canMarkPaid={canMarkPaid}
      onClose={onClose}
      onDone={onDone}
    />,
  );
  return { onDone, onClose };
}

/** The multipart body of the n-th PATCH, files by name. */
function sent(call = 0) {
  const [url, form] = h.patch.mock.calls[call] as [string, FormData];
  return {
    url,
    fields: [...form.entries()].map(([key, value]) => [
      key,
      value instanceof File ? `file:${value.name}` : value,
    ]),
  };
}

const slipFile = () =>
  new File(["slip"], "transfer-slip.jpg", { type: "image/jpeg" });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("WithdrawPanel: a pending bank transfer", () => {
  it("shows the receipt amount box and one Pay to frame with every line copyable", () => {
    renderPanel(pendingBank);
    expect(screen.getByText("2,000.00 THB")).toBeTruthy();
    expect(screen.getByText("− 20.00 THB").className).toContain(
      "text-ggc-danger",
    );
    expect(screen.getByText("30.00 fee − 10.00 coupon WDFEE10")).toBeTruthy();
    expect(screen.getByText("1,980.00 THB")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Copy amount to send" }),
    ).toBeTruthy();
    for (const label of [
      "Copy bank name",
      "Copy account number",
      "Copy account name (TH)",
      "Copy account name (EN)",
    ]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    expect(
      screen.getByRole("link", { name: "View user profile" }),
    ).toHaveAttribute(
      "href",
      "/withdraw/66f1c2a9e4b07d3a1c5e8f20?from=withdraw&tab=user",
    );
  });

  it("approve: the slip unlocks it, the footer confirms with no second box, then it sends status and slip", async () => {
    h.patch.mockResolvedValue({ data: {} });
    const { onDone } = renderPanel(pendingBank);
    const approve = screen.getByRole("button", { name: "Approve withdrawal" });
    expect(approve).toBeDisabled();
    expect(
      screen.getByText("Attach the payment slip to approve."),
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Payment slip"), {
      target: { files: [slipFile()] },
    });
    expect(approve).toBeEnabled();
    fireEvent.click(approve);

    expect(
      screen.getByText("Approve 1,980.00 THB to Kasikorn Bank · 0123456789?"),
    ).toBeTruthy();
    expect(screen.queryAllByRole("dialog")).toHaveLength(1);
    expect(h.patch).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Yes, approve" }));
    });
    expect(sent()).toEqual({
      url: "/admin/update-request-withdraw",
      fields: [
        ["id", "w-pending"],
        ["status", "approved"],
        ["file", "file:transfer-slip.jpg"],
      ],
    });
    expect(onDone).toHaveBeenCalledWith("Approved 1,980.00 THB to somchai.p.");
  });

  it("approve: Back returns to the form and sends nothing", () => {
    renderPanel(pendingBank);
    fireEvent.change(screen.getByLabelText("Payment slip"), {
      target: { files: [slipFile()] },
    });
    fireEvent.click(screen.getByRole("button", { name: "Approve withdrawal" }));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("button", { name: "Approve withdrawal" }));
    expect(h.patch).not.toHaveBeenCalled();
  });

  it("approve: if a refresh turns the row into Awaiting details, the confirm step is gone", () => {
    const props = {
      canDecide: true,
      canMarkPaid: true,
      onClose: vi.fn(),
      onDone: vi.fn(),
    };
    const { rerender } = render(<WithdrawPanel row={pendingBank} {...props} />);
    fireEvent.change(screen.getByLabelText("Payment slip"), {
      target: { files: [slipFile()] },
    });
    fireEvent.click(screen.getByRole("button", { name: "Approve withdrawal" }));
    expect(screen.getByRole("button", { name: "Yes, approve" }));
    rerender(
      <WithdrawPanel
        row={{ ...pendingBank, status: "awaiting_payout_details" }}
        {...props}
      />,
    );
    expect(screen.queryByRole("button", { name: "Yes, approve" })).toBeNull();
    expect(h.patch).not.toHaveBeenCalled();
  });

  it("approve: a slip already on the request counts, and no new file is sent", async () => {
    h.patch.mockResolvedValue({ data: {} });
    renderPanel({ ...pendingBank, slip_file: "slips/old.jpg" });
    fireEvent.click(screen.getByRole("button", { name: "Approve withdrawal" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Yes, approve" }));
    });
    expect(sent().fields).toEqual([
      ["id", "w-pending"],
      ["status", "approved"],
    ]);
  });

  it("reject: needs a reason, then sends it trimmed", async () => {
    h.patch.mockResolvedValue({ data: {} });
    const { onDone } = renderPanel(pendingBank);
    fireEvent.click(screen.getByRole("radio", { name: /^Reject/ }));
    const reject = screen.getByRole("button", { name: "Reject withdrawal" });
    expect(reject).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Reason for rejection"), {
      target: { value: "  Account name does not match.  " },
    });
    await act(async () => {
      fireEvent.click(reject);
    });
    expect(sent().fields).toEqual([
      ["id", "w-pending"],
      ["status", "rejected"],
      ["rejection_reason", "Account name does not match."],
    ]);
    expect(onDone).toHaveBeenCalledWith("Rejected the request from somchai.p.");
  });

  it("ask: one of the two reasons, then the fields and the note", async () => {
    h.patch.mockResolvedValue({ data: {} });
    renderPanel(pendingBank);
    fireEvent.click(
      screen.getByRole("radio", { name: /^Ask member to update details/ }),
    );
    const ask = screen.getByRole("button", { name: "Ask member to update" });
    expect(ask).toBeDisabled();
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Wrong bank or account no." }),
    );
    fireEvent.change(screen.getByLabelText("Note to member (optional)"), {
      target: { value: "The bank finds no such account." },
    });
    await act(async () => {
      fireEvent.click(ask);
    });
    expect(sent().fields).toEqual([
      ["id", "w-pending"],
      ["status", "awaiting_payout_details"],
      ["payout_correction_fields", "bank_name,account_number"],
      ["payout_correction_note", "The bank finds no such account."],
    ]);
  });

  it("a refusal shows the API's words and keeps the panel open", async () => {
    h.patch.mockRejectedValue({
      response: {
        data: {
          message:
            "Only admins with the Accountant role can approve withdrawals and money grants.",
        },
      },
    });
    const { onDone } = renderPanel(pendingBank);
    fireEvent.change(screen.getByLabelText("Payment slip"), {
      target: { files: [slipFile()] },
    });
    fireEvent.click(screen.getByRole("button", { name: "Approve withdrawal" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Yes, approve" }));
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "Only admins with the Accountant role can approve withdrawals and money grants.",
    );
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Approve withdrawal" }));
  });

  it("without the permission: no decision at all", () => {
    renderPanel(pendingBank, { canDecide: false });
    expect(screen.queryByRole("radio")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Approve withdrawal" }),
    ).toBeNull();
    expect(screen.queryByLabelText("Payment slip")).toBeNull();
    expect(
      screen.getByText("Your role can view this request but not decide it."),
    ).toBeTruthy();
  });
});

describe("WithdrawPanel: awaiting details", () => {
  it("Approve is locked, there is no Move back to Pending, and Update what to fix waits for a change", async () => {
    h.patch.mockResolvedValue({ data: {} });
    const { onDone } = renderPanel(awaitingBank);
    expect(screen.getByRole("radio", { name: /^Approve/ })).toBeDisabled();
    expect(screen.queryByText(/Move back to Pending/)).toBeNull();
    const ask = screen
      .getByRole("heading", { name: "What the member must fix" })
      .closest("section") as HTMLElement;
    expect(within(ask).getByText("Account name")).toBeTruthy();
    expect(within(ask).getByText("The bank shows another name.")).toBeTruthy();

    const update = screen.getByRole("button", { name: "Update what to fix" });
    expect(update).toBeDisabled();
    // The stored ask is ticked as it stands.
    expect(
      screen.getByRole("checkbox", { name: "Account name does not match" }),
    ).toBeChecked();
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Wrong bank or account no." }),
    );
    expect(update).toBeEnabled();
    await act(async () => {
      fireEvent.click(update);
    });
    expect(sent().fields).toEqual([
      ["id", "w-awaiting"],
      ["status", "awaiting_payout_details"],
      ["payout_correction_fields", "account_name,bank_name,account_number"],
      ["payout_correction_note", "The bank shows another name."],
    ]);
    expect(onDone).toHaveBeenCalledWith("Updated what nicha.w must fix.");
  });
});

describe("WithdrawPanel: a manual crypto payout", () => {
  it("Mark as paid: a valid hash and the tuple tick unlock Confirm paid, which acknowledges the tuple", async () => {
    h.markWithdrawPaid.mockResolvedValue({ success: true });
    const { onDone } = renderPanel(manualCrypto);
    expect(screen.queryByRole("radio")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Mark as paid" }));

    const confirm = screen.getByRole("button", { name: "Confirm paid" });
    const tick = screen.getByRole("checkbox", {
      name: `I verified the exact tuple: CELO · 45 USDC · ${RECIPIENT}.`,
    });
    expect(tick).toBeDisabled();
    fireEvent.change(
      screen.getByLabelText("Tx hash of the USDC payout on CELO"),
      {
        target: { value: "0x123" },
      },
    );
    expect(screen.getByText("0x followed by 64 hex characters")).toBeTruthy();
    fireEvent.change(
      screen.getByLabelText("Tx hash of the USDC payout on CELO"),
      {
        target: { value: HASH },
      },
    );
    expect(confirm).toBeDisabled();
    fireEvent.click(tick);
    expect(confirm).toBeEnabled();
    // The tick only unlocks: it can be unticked until Confirm paid is pressed.
    fireEvent.click(tick);
    expect(confirm).toBeDisabled();
    fireEvent.click(tick);
    await act(async () => {
      fireEvent.click(confirm);
    });
    expect(h.markWithdrawPaid).toHaveBeenCalledWith("w-crypto", {
      txHash: HASH,
      chain: "CELO",
      currency: "USDC",
      amount: 45,
      recipient: RECIPIENT,
    });
    expect(onDone).toHaveBeenCalledWith("Marked 45 USDC to arthit.k as paid.");
  });

  it("a refused confirm shows the line and unticks, so a retry is ticked again", async () => {
    h.markWithdrawPaid.mockRejectedValue({ status: 500, message: "boom" });
    renderPanel(manualCrypto);
    fireEvent.click(screen.getByRole("button", { name: "Mark as paid" }));
    fireEvent.change(
      screen.getByLabelText("Tx hash of the USDC payout on CELO"),
      {
        target: { value: HASH },
      },
    );
    fireEvent.click(screen.getByRole("checkbox", { name: /exact tuple/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm paid" }));
    });
    expect(screen.getByRole("alert").textContent).toMatch(
      /^Couldn't mark this withdrawal as paid/,
    );
    expect(
      screen.getByRole("checkbox", { name: /exact tuple/ }),
    ).not.toBeChecked();
  });

  it("without withdraw:approve: no Mark as paid", () => {
    renderPanel(manualCrypto, { canMarkPaid: false });
    expect(screen.queryByRole("button", { name: "Mark as paid" })).toBeNull();
    expect(
      screen.getByText("Your role can view this payout but not mark it paid."),
    ).toBeTruthy();
  });

  it("a payout with no valid tuple cannot be marked paid", () => {
    renderPanel({ ...manualCrypto, chain: "ETH" });
    expect(screen.queryByRole("button", { name: "Mark as paid" })).toBeNull();
    expect(screen.getByText(/missing a valid chain/)).toBeTruthy();
  });
});

describe("WithdrawPanel: records", () => {
  it("an approved transfer shows its slip and can be recorded as returned", async () => {
    h.patch.mockResolvedValue({ data: {} });
    const { onDone } = renderPanel(approvedBank);
    expect(
      screen.getByRole("dialog", { name: "Withdrawal record" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "View payment slip photo" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Transfer returned" }));
    const record = screen.getByRole("button", {
      name: "Record returned transfer",
    });
    expect(record).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Reason for the return"), {
      target: { value: "KBank returned it: account closed." },
    });
    fireEvent.change(screen.getByLabelText("Bank evidence"), {
      target: { files: [slipFile()] },
    });
    expect(record).toBeEnabled();
    await act(async () => {
      fireEvent.click(record);
    });
    expect(sent().fields).toEqual([
      ["id", "w-approved"],
      ["status", "returned"],
      ["return_reason", "KBank returned it: account closed."],
      ["payout_correction_fields", "bank_name,account_number"],
      ["file", "file:transfer-slip.jpg"],
    ]);
    expect(onDone).toHaveBeenCalledWith(
      "Recorded the returned transfer. The member's balance is restored.",
    );
  });

  it("without the permission: no Transfer returned", () => {
    renderPanel(approvedBank, { canDecide: false });
    expect(
      screen.queryByRole("button", { name: "Transfer returned" }),
    ).toBeNull();
  });

  it("a rejected request shows its reason and no action", () => {
    renderPanel(rejectedBank);
    const panel = screen.getByRole("dialog", { name: "Withdrawal record" });
    expect(
      within(panel).getByText("Account name does not match the member's name."),
    ).toBeTruthy();
    expect(within(panel).queryByRole("radio")).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Transfer returned" }),
    ).toBeNull();
  });
});
