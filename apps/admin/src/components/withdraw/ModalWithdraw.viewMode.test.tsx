// @vitest-environment happy-dom
/**
 * The withdraw modal has two versions:
 *
 *   Pending      — the editable form: decide, attach evidence, save.
 *   Anything else — a read-only record of the decision already made.
 *
 * The read-only half is not cosmetic. The API's transition table is
 * `approved -> approved` and `rejected -> rejected`, so an editable form on a
 * settled request is a dead end: every save it offers is refused with a 409.
 * The operator only discovers that after clicking Save.
 *
 * What each version shows differs by outcome, because the EVIDENCE differs:
 * an approval is proven by a payment slip, a rejection by its reason.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";

const mocks = vi.hoisted(() => ({
  patch: vi.fn(),
  fetchData: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/lib/axios/client", () => ({ default: { patch: mocks.patch } }));
vi.mock("react-hot-toast", () => ({
  default: { error: mocks.toastError, success: vi.fn() },
}));
vi.mock("@/hooks/useDataSession", () => ({
  useDataSession: () => ({ user: { email: "admin@gogocash.co" } }),
}));
vi.mock("./ManualWithdrawMarkPaid", () => ({
  ManualWithdrawMarkPaid: () => null,
}));
// next/image needs a loader in this environment; the slip preview only has to
// be present, not actually fetched.
vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: (props: { alt?: string }) => (
    <div data-testid="slip-image">{props.alt}</div>
  ),
}));

import ModalWithdraw from "./ModalWithdraw";
import type { WithdrawRequestForm } from "./types";

const baseRow = {
  _id: "w_1",
  method: "bank_transfer",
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
  slip_file: "",
  createdAt: "2026-08-11T13:30:55.000Z",
  user_id: {
    _id: "u_1",
    username: "somchai",
    email: "somchai@example.com",
    address: "",
  },
};

type Row = Parameters<typeof ModalWithdraw>[0]["openModal"];
const rowWith = (overrides: Record<string, unknown>) =>
  ({ ...baseRow, ...overrides }) as unknown as Row;

function Harness({ row }: { row: Row }) {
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

const saveButton = () =>
  screen.queryByRole("button", { name: /save changes/i });
const closeButton = () => screen.queryByRole("button", { name: /^close$/i });
const statusSelect = () => screen.queryByRole("combobox");
// The field's own label, anchored to the start of the text. A loose
// /Payment slip/i match also hits the dialog's description paragraph, which
// mentions the slip too — that made an earlier version of these assertions
// read the wrong element and pass regardless of the label.
const slipLabel = () =>
  [...document.querySelectorAll('[role="dialog"] p')].find((el) =>
    (el.textContent ?? "").startsWith("Payment slip"),
  ) as HTMLElement | undefined;
const body = () =>
  (document.querySelector('[role="dialog"]') as HTMLElement).innerText;

beforeEach(() => {
  mocks.patch.mockReset().mockResolvedValue({ data: {} });
  mocks.fetchData.mockReset();
  mocks.toastError.mockReset();
});

afterEach(() => cleanup());

describe("withdraw modal > version 1: pending", () => {
  it("is editable — status can be changed and saved", () => {
    render(<Harness row={rowWith({ status: "pending" })} />);

    expect(statusSelect()).toBeTruthy();
    expect(saveButton()).toBeTruthy();
    expect(closeButton()).toBeTruthy();
  });

  it("an awaiting-details request stays editable so staff can reject or undo", () => {
    render(<Harness row={rowWith({ status: "awaiting_payout_details" })} />);

    expect(statusSelect()).toBeTruthy();
    expect(saveButton()).toBeTruthy();
  });
});

describe("withdraw modal > version 2: already decided", () => {
  it("an approved request is read-only, with no way to submit a change", () => {
    render(
      <Harness row={rowWith({ status: "approved", slip_file: "s.png" })} />,
    );

    // The dead end this removes: the API refuses approved -> anything.
    expect(statusSelect()).toBeNull();
    expect(saveButton()).toBeNull();
    expect(closeButton()).toBeTruthy();
  });

  it("an approved request shows payout, slip and status — and no rejection reason", () => {
    render(
      <Harness
        row={rowWith({
          status: "approved",
          slip_file: "slip.png",
          rejection_reason: "should not appear",
        })}
      />,
    );

    expect(body()).toMatch(/Amount to transfer/);
    expect(screen.getByTestId("slip-image")).toBeInTheDocument();
    expect(body()).toMatch(/Status/);
    expect(body()).toMatch(/Approved/i);
    expect(body()).not.toMatch(/should not appear/);
  });

  it("a rejected request shows payout, status and the reason — and no slip section", () => {
    render(
      <Harness
        row={rowWith({
          status: "rejected",
          rejection_reason: "Account name does not match.",
        })}
      />,
    );

    expect(body()).toMatch(/Amount to transfer/);
    expect(body()).toMatch(/Status/);
    expect(body()).toMatch(/Rejected/i);
    expect(body()).toMatch(/Account name does not match\./);
    // A rejection has no payout evidence — offering an empty slip slot would
    // imply one was expected. Asserted on the slip SECTION, not the words
    // "payment slip": the dialog's own description mentions them, so a plain
    // text match fails while the layout is correct.
    expect(screen.queryByTestId("slip-image")).toBeNull();
    expect(body()).not.toMatch(/No payment slip attached/i);
  });

  it("an expired request reads Expired, with the one-line explanation and not the stored reason", () => {
    render(
      <Harness
        row={rowWith({
          status: "rejected",
          rejection_code: "payout_details_expired",
          rejection_reason:
            "Expired: payout details not updated within 15 days (asked 2026-11-01).",
        })}
      />,
    );

    expect(screen.getAllByText("Expired").length).toBeGreaterThan(0);
    expect(body()).toContain(
      "Ended automatically: the member did not update their bank details within 15 days. The full amount is back in their balance.",
    );
    expect(body()).not.toMatch(/Reason for rejection/);
    expect(body()).not.toMatch(/asked 2026-11-01/);
  });

  it("a rejection without the expiry code keeps its reason and never reads Expired", () => {
    render(
      <Harness
        row={rowWith({
          status: "rejected",
          rejection_reason: "Account name does not match.",
        })}
      />,
    );

    expect(body()).toMatch(/Reason for rejection/);
    expect(body()).toMatch(/Account name does not match\./);
    expect(screen.queryByText("Expired")).toBeNull();
    expect(body()).not.toMatch(/Ended automatically/);
  });

  // Paid is a settled payout proven by a transaction hash rather than a slip.
  // It renders like an approval so it reads as "done" without the data being
  // changed — merging the two statuses is a separate, money-path decision.
  it("a paid request reads like an approved one", () => {
    render(<Harness row={rowWith({ status: "paid", slip_file: "s.png" })} />);

    expect(statusSelect()).toBeNull();
    expect(saveButton()).toBeNull();
    expect(body()).toMatch(/Amount to transfer/);
    expect(body()).toMatch(/Paid/i);
  });

  it("says so when an approved request has no slip on file", () => {
    render(<Harness row={rowWith({ status: "approved", slip_file: "" })} />);

    // Absence has to be visible: "no proof was attached" and "I have not
    // scrolled to it" must not look the same on a settled payout.
    expect(body()).toMatch(/No payment slip attached/i);
  });
});

describe("withdraw modal > approving requires payout evidence", () => {
  it("blocks Save when approving a request with no slip", async () => {
    const user = userEvent.setup();
    render(<Harness row={rowWith({ status: "pending", slip_file: "" })} />);

    await user.selectOptions(statusSelect()!, "approved");

    // The API refuses this with a 409 anyway; the block only stops the operator
    // finding out after clicking Save.
    expect(saveButton()).toBeDisabled();
  });

  it("allows Save when a slip is already on file", async () => {
    const user = userEvent.setup();
    render(
      <Harness row={rowWith({ status: "pending", slip_file: "stored.png" })} />,
    );

    await user.selectOptions(statusSelect()!, "approved");

    // Evidence already attached — approval must not demand a fresh upload.
    await waitFor(() => expect(saveButton()).toBeEnabled());
  });

  // The label is the contract the operator reads before acting. It said
  // "(optional)" while the API refused approvals without evidence — the field
  // promised something the server would not honour.
  it("presents the slip as required by default, not optional", () => {
    render(<Harness row={rowWith({ status: "pending", slip_file: "" })} />);

    const slipHeading = slipLabel()!;
    expect(slipHeading.textContent).not.toMatch(/optional/i);
  });

  it("blocks Save on a pending request until a slip exists", async () => {
    render(<Harness row={rowWith({ status: "pending", slip_file: "" })} />);

    // Nothing changed yet, so Save is disabled on dirtiness alone; the point is
    // that attaching evidence is the thing that unlocks it.
    expect(saveButton()).toBeDisabled();
  });

  // A rejection sends no money, so there is no slip to attach. Requiring one
  // here would make rejecting impossible — the operator would have to upload
  // something meaningless to get past the block.
  it("marks the slip optional when rejecting", async () => {
    const user = userEvent.setup();
    render(<Harness row={rowWith({ status: "pending", slip_file: "" })} />);

    await user.selectOptions(statusSelect()!, "rejected");

    const slipHeading = slipLabel()!;
    expect(slipHeading.textContent).toMatch(/optional/i);
  });

  it("does not demand a slip for a rejection", async () => {
    const user = userEvent.setup();
    render(<Harness row={rowWith({ status: "pending", slip_file: "" })} />);

    await user.selectOptions(statusSelect()!, "rejected");
    await user.type(
      screen.getByRole("textbox", { name: /reason/i }),
      "Account closed",
    );

    await waitFor(() => expect(saveButton()).toBeEnabled());
  });
});

/*
 * #3113, founder decision Q2 (2026-10-03): a confirmed bank transfer the bank
 * sent back is recorded from the approved record with a reason (admin-only)
 * and the bank's evidence. The API restores the balance, the fee coupon or
 * GoGoPass slot, and asks the member to fix the payout method.
 */
describe("withdraw modal > transfer returned", () => {
  const returnButton = () =>
    screen.queryByRole("button", { name: /^transfer returned$/i });
  const confirmButton = () =>
    screen.queryByRole("button", { name: /^record returned transfer$/i });

  it("offers Transfer returned on an approved bank transfer", () => {
    render(
      <Harness row={rowWith({ status: "approved", slip_file: "s.png" })} />,
    );

    expect(returnButton()).toBeTruthy();
  });

  it.each([
    ["paid", { status: "paid", slip_file: "s.png" }],
    ["rejected", { status: "rejected", rejection_reason: "x" }],
    ["pending", { status: "pending" }],
    [
      "approved crypto",
      { status: "approved", slip_file: "s.png", method: "minipay_manual" },
    ],
    // The MyCashback half comes back only with its main withdrawal; the API
    // refuses it on its own.
    [
      "MyCashback half",
      { status: "approved", slip_file: "s.png", parent_withdraw_id: "w_0" },
    ],
  ])("does not offer it on a %s request", (_label, overrides) => {
    render(<Harness row={rowWith(overrides)} />);

    expect(returnButton()).toBeNull();
  });

  it("requires a reason and the bank's evidence before it can be recorded", async () => {
    const user = userEvent.setup();
    render(
      <Harness row={rowWith({ status: "approved", slip_file: "s.png" })} />,
    );

    await user.click(returnButton()!);
    expect(confirmButton()).toBeDisabled();

    await user.type(
      screen.getByLabelText(/reason the transfer was returned/i),
      "KBank: account closed.",
    );
    expect(confirmButton()).toBeDisabled();

    await user.upload(
      screen.getByLabelText(/bank evidence of the return/i),
      new File(["x"], "return.png", { type: "image/png" }),
    );
    expect(confirmButton()).toBeEnabled();
  });

  it("sends status returned with the reason, evidence and the fields the member must fix", async () => {
    const user = userEvent.setup();
    render(
      <Harness row={rowWith({ status: "approved", slip_file: "s.png" })} />,
    );

    await user.click(returnButton()!);
    await user.type(
      screen.getByLabelText(/reason the transfer was returned/i),
      "  KBank: account closed.  ",
    );
    await user.upload(
      screen.getByLabelText(/bank evidence of the return/i),
      new File(["x"], "return.png", { type: "image/png" }),
    );
    await user.click(confirmButton()!);

    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    const [url, body] = mocks.patch.mock.calls[0];
    expect(url).toBe("/admin/update-request-withdraw");
    const form = body as FormData;
    expect(form.get("id")).toBe("w_1");
    expect(form.get("status")).toBe("returned");
    expect(form.get("return_reason")).toBe("KBank: account closed.");
    expect(form.get("payout_correction_fields")).toBe("account_number");
    expect((form.get("file") as File).name).toBe("return.png");
    expect(mocks.fetchData).toHaveBeenCalled();
  });

  it("shows a returned record with its reason and evidence, and no further action", () => {
    render(
      <Harness
        row={rowWith({
          status: "returned",
          slip_file: "s.png",
          return_reason: "KBank: account closed.",
          return_evidence_file: "return.png",
        })}
      />,
    );

    expect(body()).toMatch(/Returned/i);
    expect(body()).toMatch(/KBank: account closed\./);
    expect(screen.getByText(/Bank evidence of the return/i)).toBeTruthy();
    expect(returnButton()).toBeNull();
    expect(saveButton()).toBeNull();
  });
});

/*
 * #3106 owner call 3: a USDC payout is worked at six decimals, and the operator
 * pastes the copied figure into the wallet, so the copy must match the line.
 */
describe("withdraw modal > a six-decimal token payout (#3106 owner call 3)", () => {
  it("shows the transfer at six decimals and copies that exact amount", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    render(
      <Harness
        row={rowWith({
          status: "pending",
          method: "crypto",
          currency: "USDC",
          amount_total: 10.5555,
          withdraw_fee_final: 0.335,
        })}
      />,
    );

    const transferBlock = screen.getByText("Amount to transfer")
      .parentElement as HTMLElement;
    expect(within(transferBlock).getByText("10.2205 USDC")).toBeInTheDocument();

    fireEvent.click(within(transferBlock).getByTitle("Copy transfer amount"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("10.2205"));
  });

  it("states a couponed token fee at six decimals: base, coupon discount, then the fee (#3106 owner call 3)", () => {
    render(
      <Harness
        row={rowWith({
          status: "pending",
          method: "crypto",
          currency: "USDC",
          amount_total: 10.5555,
          withdraw_fee_base: 0.5555,
          withdraw_fee_discount: 0.2205,
          withdraw_fee_final: 0.335,
          coupon_code: "SAVE",
        })}
      />,
    );

    expect(body()).toContain("Withdraw fee: 0.5555 − 0.2205 coupon → 0.335");
  });

  it("states a percentage-only token fee at six decimals when no fee is stored (#3106 owner call 3)", () => {
    render(
      <Harness
        row={rowWith({
          status: "pending",
          method: "crypto",
          currency: "USDC",
          amount_total: 10.5555,
          percent_fee: 5,
        })}
      />,
    );

    expect(body()).toContain("Withdraw fee: 0.527775 USDC");
  });
});

/*
 * #3473: the modal states when the member was asked and the last day the
 * expiry job stored, while the request waits on the member and on a request the
 * job ended. It never computes the ask plus 15 days, and dates left on a
 * decided request are not shown.
 */
describe("withdraw modal > the bank details deadline (#3473)", () => {
  // The ask is a local time, as the modal prints it; the deadline is stored.
  const askedAt = new Date(2026, 9, 13, 20, 10);
  // Due 29 Oct 00:00 Bangkok, so the member's last day is 28 Oct.
  const storedDeadline = "2026-10-28T17:00:00.000Z";

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-14T03:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("an awaiting request shows the ask and the stored last day, counted down", () => {
    render(
      <Harness
        row={rowWith({
          status: "awaiting_payout_details",
          payout_correction_requested_at: askedAt,
          payout_correction_expires_at: storedDeadline,
        })}
      />,
    );

    expect(body()).toContain("Bank details request");
    expect(body()).toContain("Asked the member on 13/10/2026 20:10.");
    expect(body()).toContain(
      "Last day to update: 28/10/2026. Expires in 14 days.",
    );
  });

  it("before the job stores a deadline, it shows the ask and no date, never the ask plus 15 days", () => {
    render(
      <Harness
        row={rowWith({
          status: "awaiting_payout_details",
          payout_correction_requested_at: askedAt,
        })}
      />,
    );

    expect(body()).toContain("Asked the member on 13/10/2026 20:10.");
    expect(body()).not.toMatch(/Last day to update/);
    // 13 Oct plus 15 days.
    expect(body()).not.toContain("28/10/2026");
  });

  it("a request the job ended keeps its ask and the last day it had", () => {
    vi.setSystemTime(new Date("2026-10-15T03:00:00.000Z"));
    render(
      <Harness
        row={rowWith({
          status: "rejected",
          rejection_code: "payout_details_expired",
          payout_correction_requested_at: new Date(2026, 8, 29, 11, 20),
          // Due 15 Oct 00:00 Bangkok, so the last day was 14 Oct.
          payout_correction_expires_at: "2026-10-14T17:00:00.000Z",
        })}
      />,
    );

    expect(screen.getAllByText("Expired").length).toBeGreaterThan(0);
    expect(body()).toContain("Asked the member on 29/09/2026 11:20.");
    expect(body()).toContain(
      "Last day to update: 14/10/2026. Deadline passed.",
    );
  });

  it("a decided request never shows the dates left on its row", () => {
    render(
      <Harness
        row={rowWith({
          status: "approved",
          slip_file: "s.png",
          payout_correction_requested_at: askedAt,
          payout_correction_expires_at: storedDeadline,
        })}
      />,
    );

    expect(body()).not.toMatch(/Bank details request/);
    expect(body()).not.toMatch(/Last day to update/);
  });

  it.each([
    // The member fixed their details: Pending again, both dates left on the row.
    ["a pending request the member fixed", { status: "pending" }],
    // The bank sent the transfer back: the old dates are still on the row.
    [
      "a returned request",
      {
        status: "returned",
        slip_file: "s.png",
        return_reason: "KBank: account closed.",
        return_evidence_file: "return.png",
      },
    ],
    // An admin rejected it while it waited: not the expiry job, so not Expired.
    [
      "a request an admin rejected",
      { status: "rejected", rejection_reason: "Duplicate request." },
    ],
  ])(
    "%s, with both dates still on the row, never shows them",
    (_label, overrides) => {
      render(
        <Harness
          row={rowWith({
            ...overrides,
            payout_correction_requested_at: askedAt,
            payout_correction_expires_at: storedDeadline,
          })}
        />,
      );

      expect(body()).not.toMatch(/Bank details request/);
      expect(body()).not.toMatch(/Asked the member on/);
      expect(body()).not.toMatch(/Last day to update/);
    },
  );
});
