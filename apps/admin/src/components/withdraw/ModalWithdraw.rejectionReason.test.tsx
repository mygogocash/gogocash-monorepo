// @vitest-environment happy-dom
/**
 * Rejecting a withdrawal ends a member's request with no money. Until now the
 * only record of WHY was the status itself, so support answering "why was mine
 * refused?" had nothing to read.
 *
 * The reason box appears only for Reject, and Save is blocked until it is filled.
 * The block is a courtesy, not the guarantee — the API refuses a reasonless
 * rejection independently (see admin.service.spec.ts). This suite covers the
 * half an operator actually sees.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  patch: vi.fn(),
  fetchData: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/lib/axios/client", () => ({
  default: { patch: mocks.patch },
}));

vi.mock("react-hot-toast", () => ({
  default: { error: mocks.toastError, success: vi.fn() },
}));

vi.mock("@/hooks/useDataSession", () => ({
  useDataSession: () => ({ user: { email: "admin@gogocash.co" } }),
}));

vi.mock("./ManualWithdrawMarkPaid", () => ({
  ManualWithdrawMarkPaid: () => null,
}));

import ModalWithdraw from "./ModalWithdraw";
import type { WithdrawRequestForm } from "./types";

const ROW = {
  _id: "w_1",
  method: "bank_transfer",
  status: "pending",
  amount_total: 500,
  amount_net: 480,
  percent_fee: 4,
  currency: "THB",
  account_name: "Somchai",
  account_number: "1234567890",
  bank_name: "SCB",
  address: "",
  tx_hash: "",
  tx_hash_record: "",
  // Payout evidence already attached. Approving without a slip is refused by
  // the API and now blocked in the form, so a slip-less fixture would make the
  // approve cases in this suite fail for a reason that has nothing to do with
  // rejection reasons.
  slip_file: "stored-evidence.png",
  createdAt: "2026-08-11T13:30:55.000Z",
  user_id: {
    _id: "u_1",
    username: "somchai",
    email: "somchai@example.com",
    address: "",
  },
} as unknown as Parameters<typeof ModalWithdraw>[0]["openModal"];

/** Renders the modal with real form state, the way the table wires it. */
function Harness({ row = ROW }: { row?: typeof ROW }) {
  const [form, setForm] = React.useState<WithdrawRequestForm>({
    id: "w_1",
    file: null,
    status: (row as { status: string }).status,
    rejection_reason: "",
  });
  return (
    <ModalWithdraw
      openModal={row}
      setOpenModal={() => {}}
      form={form}
      setForm={setForm}
      fetchData={mocks.fetchData}
    />
  );
}

import React from "react";

// The Status field captions itself with a <p>, not a <label for>, so there is
// nothing for getByLabelText to bind to. Query the control by role instead of
// adding a label purely to satisfy a test.
const statusSelect = () => screen.getByRole("combobox");
const saveButton = () => screen.getByRole("button", { name: /save changes/i });
// The reason box DOES carry an accessible name — it is a new control, and an
// operator using a screen reader should hear what it is asking for.
const reasonBox = () =>
  screen.queryByRole("textbox", { name: /reason/i }) as HTMLElement | null;

beforeEach(() => {
  mocks.patch.mockReset().mockResolvedValue({ data: {} });
  mocks.fetchData.mockReset();
  mocks.toastError.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("withdraw modal > rejection reason", () => {
  it("asks for no reason until Reject is chosen", async () => {
    render(<Harness />);
    expect(reasonBox()).toBeNull();
  });

  it("shows the reason box when Reject is chosen", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.selectOptions(statusSelect(), "rejected");

    expect(reasonBox()).toBeTruthy();
  });

  it("keeps Save blocked while the reason is empty, even though the status changed", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.selectOptions(statusSelect(), "rejected");

    // The status edit alone would normally enable Save — this is the case the
    // requirement exists for.
    expect(saveButton()).toBeDisabled();
  });

  it("enables Save once a reason is typed, and sends it", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.selectOptions(statusSelect(), "rejected");
    await user.type(reasonBox()!, "Account name does not match");

    await waitFor(() => expect(saveButton()).toBeEnabled());
    await user.click(saveButton());

    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());
    const body = mocks.patch.mock.calls[0][1] as FormData;
    expect(body.get("status")).toBe("rejected");
    expect(body.get("rejection_reason")).toBe("Account name does not match");
  });

  it("treats a whitespace-only reason as empty", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.selectOptions(statusSelect(), "rejected");
    await user.type(reasonBox()!, "   ");

    expect(saveButton()).toBeDisabled();
    expect(mocks.patch).not.toHaveBeenCalled();
  });

  // Approving must not inherit the block, or the ordinary path stops working.
  it("does not block Approve, and sends no reason with it", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.selectOptions(statusSelect(), "approved");

    expect(reasonBox()).toBeNull();
    await waitFor(() => expect(saveButton()).toBeEnabled());
    await user.click(saveButton());

    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());
    const body = mocks.patch.mock.calls[0][1] as FormData;
    expect(body.get("status")).toBe("approved");
    expect(body.get("rejection_reason")).toBeNull();
  });

  // Switching away from Reject must not strand the block on a status that does
  // not need a reason.
  it("releases the block when the operator switches back off Reject", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.selectOptions(statusSelect(), "rejected");
    expect(saveButton()).toBeDisabled();

    await user.selectOptions(statusSelect(), "approved");

    expect(reasonBox()).toBeNull();
    await waitFor(() => expect(saveButton()).toBeEnabled());
  });

  // The box starts empty on a pending request even if the record carries older
  // text, so a previous decision's wording is never re-submitted as this one's.
  //
  // This used to assert the same thing on a REJECTED row. That case no longer
  // exists: a rejected request renders the read-only version, which has no form
  // at all — see ModalWithdraw.viewMode.test.tsx for what it shows instead.
  it("starts the reason box empty rather than seeding it from the record", async () => {
    const user = userEvent.setup();
    // Through `unknown`: ROW is already a cast of a partial fixture, so TS will
    // not accept a direct re-cast of the spread.
    const staleRow = {
      ...(ROW as object),
      status: "pending",
      rejection_reason: "Account closed by the bank",
    } as unknown as typeof ROW;

    render(<Harness row={staleRow} />);
    await user.selectOptions(statusSelect(), "rejected");

    expect(reasonBox()).toBeTruthy();
    expect((reasonBox() as HTMLTextAreaElement).value).toBe("");
    expect(screen.queryByText(/Account closed by the bank/)).toBeNull();
  });
});
