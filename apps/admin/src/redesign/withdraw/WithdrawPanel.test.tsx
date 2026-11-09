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

import { personalValuesOnPage } from "@/lib/diagnostics/redact";
import { contrastRatio, drawnColour } from "@/redesign/testing/themeColours";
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

import { EMPTY_VALUE } from "../format";

import WithdrawPanel from "./WithdrawPanel";
import { PayToList } from "./WithdrawPanelParts";
import {
  approvedBank,
  awaitingBank,
  expiredBank,
  manualCrypto,
  PAID_TX,
  paidCrypto,
  pendingBank,
  RECIPIENT,
  rejectedBank,
  returnedBank,
} from "./withdrawFixtures";

const HASH = `0x${"9c".repeat(32)}`;

function renderPanel(
  row: DataWithdrawsList & { payout_correction_expires_at?: string | null },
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

// The notes print the day in the viewer's zone (dateFormat reads local time),
// and admins work in Bangkok, so every test here runs as a Bangkok viewer.
beforeEach(() => {
  vi.stubEnv("TZ", "Asia/Bangkok");
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

const classesOf = (el: Element | null | undefined) =>
  (el?.className ?? "").split(/\s+/);

describe("WithdrawPanel: the frame as the panel board draws it (Panel.dc.html, 2B)", () => {
  it("is the board's roomy 440px panel from 768px (below it, the kit's full-screen sheet, #5707 S10)", () => {
    renderPanel(pendingBank);
    expect(classesOf(screen.getByRole("dialog"))).toContain("md:w-[440px]");
  });

  it("the header holds the title, the dotted pill, the member and their two links; no Filed line", () => {
    renderPanel(pendingBank);
    const header = screen
      .getByRole("heading", { name: "Review withdrawal" })
      .closest(".border-b") as HTMLElement;
    const pill = within(header).getByText("Pending");
    expect(pill.querySelector("[aria-hidden='true']")).not.toBeNull();
    expect(
      within(header).getByText("somchai.p · somchai@example.com").className,
    ).toContain("text-ggc-ink-muted");
    for (const name of ["View user profile", "User withdrawal history"]) {
      expect(classesOf(within(header).getByRole("link", { name }))).toEqual(
        expect.arrayContaining(["text-ggc-accent", "font-medium", "underline"]),
      );
    }
    expect(within(header).queryByText(/^Filed /)).toBeNull();
  });

  it("the header says the request's market, which the list hides below 1440px (review round 1, L4)", () => {
    renderPanel({ ...pendingBank, market: "TH" });
    const header = screen
      .getByRole("heading", { name: "Review withdrawal" })
      .closest(".border-b") as HTMLElement;
    expect(within(header).getByText("Market: TH")).toBeTruthy();
    cleanup();
    // No market stored: the list's own dash, never a guessed TH.
    renderPanel({ ...pendingBank, market: undefined });
    const bare = screen
      .getByRole("heading", { name: "Review withdrawal" })
      .closest(".border-b") as HTMLElement;
    expect(within(bare).getByText("Market: \u2014")).toBeTruthy();
  });

  it("the amount box: deducted and fee in ink with their working lines, no rule, then Send to member and a boxed Copy", () => {
    renderPanel(pendingBank);
    expect(classesOf(screen.getByText("Wallet deducted"))).toContain(
      "text-ggc-ink",
    );
    expect(classesOf(screen.getByText("2,000.00 THB"))).toContain(
      "font-medium",
    );
    expect(classesOf(screen.getByText("GGC 1,500.00 + MCB 500.00"))).toEqual(
      expect.arrayContaining(["text-ggc-caption", "text-ggc-ink-faint"]),
    );
    const box = screen
      .getByText("Wallet deducted")
      .closest(".bg-ggc-subtle") as HTMLElement;
    expect(classesOf(box)).toEqual(
      expect.arrayContaining(["rounded-ggc-xl", "p-4", "gap-3"]),
    );
    expect(box.querySelector(".h-px")).toBeNull();
    expect(classesOf(screen.getByText("Send to member"))).toEqual(
      expect.arrayContaining(["text-ggc-caption", "font-bold"]),
    );
    const copy = screen.getByRole("button", { name: "Copy amount to send" });
    expect(copy.textContent).toBe("Copy");
    expect(classesOf(copy)).toEqual(
      expect.arrayContaining(["h-8", "border", "text-ggc-control-sm"]),
    );
  });

  it("Pay to: a card title over one bordered list, 140px labels, the account number in mono", () => {
    renderPanel(pendingBank);
    const title = screen.getByRole("heading", { name: "Pay to" });
    expect(classesOf(title)).toContain("text-ggc-card-title");
    const list = title.nextElementSibling as HTMLElement;
    expect(classesOf(list)).toEqual(
      expect.arrayContaining(["rounded-ggc-lg", "border", "pl-3.5", "py-2"]),
    );
    expect(classesOf(within(list).getByText("0123456789"))).toContain(
      "font-ggc-mono",
    );
    expect(
      classesOf(within(list).getByText("Bank name").parentElement),
    ).toContain("grid-cols-[140px_minmax(0,1fr)_auto]");
  });

  it("Pay to: a row with no value to copy keeps a spacer as wide as the copy button, 28px from 768px and 44px below, so the values line up (#5789 review r1, L1)", () => {
    render(
      <PayToList
        lines={[
          {
            label: "Bank name",
            value: "Kasikorn Bank",
            copyLabel: "Copy bank name",
          },
          {
            label: "Account name (EN)",
            value: EMPTY_VALUE,
            copyLabel: "Copy account name (EN)",
          },
        ]}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Copy account name (EN)" }),
    ).toBeNull();
    const copy = screen.getByRole("button", { name: "Copy bank name" });
    expect(classesOf(copy)).toEqual(
      expect.arrayContaining(["h-7", "w-7", "max-md:min-w-11"]),
    );
    const empty = screen.getByText("Account name (EN)")
      .parentElement as HTMLElement;
    const spacer = empty.lastElementChild;
    expect(spacer?.getAttribute("aria-hidden")).toBe("true");
    expect(classesOf(spacer)).toEqual(
      expect.arrayContaining(["w-7", "max-md:w-11"]),
    );
  });

  it("the footer: Close beside the decision's own button", () => {
    const { onClose } = renderPanel(pendingBank);
    const close = screen.getByRole("button", { name: "Close" });
    expect(
      close.parentElement?.contains(
        screen.getByRole("button", { name: "Approve withdrawal" }),
      ),
    ).toBe(true);
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalled();
  });
});

describe("WithdrawPanel: a pending bank transfer", () => {
  it("shows the receipt amount box and one Pay to frame with every line copyable", () => {
    renderPanel(pendingBank);
    expect(screen.getByText("2,000.00 THB")).toBeTruthy();
    expect(screen.getByText("− 20.00 THB").className).toContain(
      "text-ggc-danger",
    );
    // One line on screen; the coupon code sits in its own marked span (#5862).
    expect(
      screen.getByText(
        (_, node) =>
          node?.textContent === "30.00 fee − 10.00 coupon WDFEE10" &&
          node.tagName === "SPAN",
      ),
    ).toBeTruthy();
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

  it("a member without a username: the confirmation names the user ID, never an empty name or the email (#5014 review F1)", async () => {
    h.patch.mockResolvedValue({ data: {} });
    const { onDone } = renderPanel({
      ...pendingBank,
      user_id: { ...pendingBank.user_id, username: "" },
    });
    fireEvent.change(screen.getByLabelText("Payment slip"), {
      target: { files: [slipFile()] },
    });
    fireEvent.click(screen.getByRole("button", { name: "Approve withdrawal" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Yes, approve" }));
    });
    expect(onDone).toHaveBeenCalledWith(
      "Approved 1,980.00 THB to 66f1c2a9e4b07d3a1c5e8f20.",
    );
    expect(String(onDone.mock.calls[0]?.[0])).not.toContain("@");
  });

  it("a request whose member is gone: the reject confirmation says 'the member' (#5014 review F1)", async () => {
    h.patch.mockResolvedValue({ data: {} });
    const { onDone } = renderPanel({
      ...pendingBank,
      user_id: null as unknown as DataWithdrawsList["user_id"],
    });
    fireEvent.click(screen.getByRole("radio", { name: /^Reject/ }));
    fireEvent.change(screen.getByLabelText("Reason for rejection"), {
      target: { value: "The account was closed." },
    });
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Reject withdrawal" }),
      );
    });
    expect(onDone).toHaveBeenCalledWith(
      "Rejected the request from the member.",
    );
  });

  it("ask: tick what is wrong, then it sends those fields and the note", async () => {
    h.patch.mockResolvedValue({ data: {} });
    renderPanel(pendingBank);
    fireEvent.click(
      screen.getByRole("radio", { name: /^Ask member to update details/ }),
    );
    const ask = screen.getByRole("button", { name: "Ask member to update" });
    expect(ask).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Bank name" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Account number" }));
    fireEvent.change(screen.getByLabelText("Note to member"), {
      target: { value: "The bank finds no such account." },
    });
    await act(async () => {
      fireEvent.click(ask);
    });
    expect(sent().fields).toEqual([
      ["id", "w-pending"],
      ["status", "awaiting_payout_details"],
      ["payout_correction_fields", "account_number,bank_name"],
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

describe("WithdrawPanel: awaiting details (2F)", () => {
  afterEach(() => vi.useRealTimers());

  it("Approve is locked, there is no Move back to Pending, and Update what to fix waits for a change", async () => {
    h.patch.mockResolvedValue({ data: {} });
    const { onDone } = renderPanel(awaitingBank);
    expect(screen.getByRole("radio", { name: /^Approve/ })).toBeDisabled();
    expect(screen.queryByText(/Move back to Pending/)).toBeNull();

    const update = screen.getByRole("button", { name: "Update what to fix" });
    expect(update).toBeDisabled();
    expect(
      screen.getByText(
        "Already waiting for the member. Change what to fix, or pick another status.",
      ),
    ).toBeTruthy();
    // The stored ask is ticked as it stands, its note filled in.
    expect(
      screen.getByRole("checkbox", { name: "Account name" }),
    ).toBeChecked();
    expect(screen.getByLabelText("Note to member")).toHaveValue(
      "The bank shows another name.",
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Account number" }));
    expect(update).toBeEnabled();
    await act(async () => {
      fireEvent.click(update);
    });
    expect(sent().fields).toEqual([
      ["id", "w-awaiting"],
      ["status", "awaiting_payout_details"],
      ["payout_correction_fields", "account_number,account_name"],
      ["payout_correction_note", "The bank shows another name."],
    ]);
    expect(onDone).toHaveBeenCalledWith("Updated what nicha.w must fix.");
  });

  // 20:10 in Bangkok, with its offset: this runs when the file loads, before the
  // beforeEach pin, so a local-time constructor would follow the machine's zone.
  const askedAt = new Date("2026-10-13T20:10:00+07:00");
  // #3473: what the daily job stores for that ask. Its first run after the ask
  // is 06:10 on 14/10, 15 days on is 29/10, moved to the end of that Bangkok
  // day: midnight starting 30/10, 17:00Z. The ask plus 15 days is a day early.
  const storedDeadline = "2026-10-29T17:00:00.000Z";
  const awaitingStamped = {
    ...awaitingBank,
    payout_correction_requested_at: askedAt,
    payout_correction_expires_at: storedDeadline,
  };

  it("the blue expiry box counts down to the stored deadline's last day, not 15 days from the ask, in place of a fields list (#4356)", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-14T10:00:00+07:00"));
    renderPanel(awaitingStamped);

    const title = screen.getByText("Expires in 15 days");
    expect(classesOf(title)).toEqual(
      expect.arrayContaining(["font-bold", "text-ggc-info"]),
    );
    expect(
      screen.getByText(
        "Asked the member on 13/10/2026 20:10. Last day to update: 29/10/2026.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/28\/10\/2026/)).toBeNull();
    expect(classesOf(title.closest(".rounded-ggc-lg"))).toContain(
      "bg-[#EAF0FB]",
    );
    expect(
      screen.queryByRole("heading", { name: "What the member must fix" }),
    ).toBeNull();
  });

  it.each([
    [
      "the day before the last day",
      "2026-10-28T10:00:00+07:00",
      "Expires in 1 day",
    ],
    ["the last day", "2026-10-29T23:30:00+07:00", "Expires today"],
    [
      "the day after the last day",
      "2026-10-30T00:30:00+07:00",
      "Deadline passed",
    ],
  ])(
    "the expiry box on %s reads %s, counted in Bangkok days (#4356)",
    (_, now, countdown) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(now));
      renderPanel(awaitingStamped);
      expect(screen.getByText(countdown)).toBeTruthy();
      expect(
        screen.getByText(
          "Asked the member on 13/10/2026 20:10. Last day to update: 29/10/2026.",
        ),
      ).toBeTruthy();
    },
  );

  it("an admin east of Bangkok reads the day the member was told, not their own next day (#4356)", () => {
    vi.stubEnv("TZ", "Asia/Tokyo");
    // The check that the pin took: in Tokyo the stored instant is already 30/10.
    expect(new Date(storedDeadline).getDate()).toBe(30);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-29T23:30:00+07:00"));
    renderPanel(awaitingStamped);
    expect(screen.getByText("Expires today")).toBeTruthy();
    expect(
      screen.getByText(/Last day to update: 29\/10\/2026\.$/),
    ).toBeTruthy();
  });

  it("with no stored deadline the box says when the member was asked, with no countdown and no date (#4356)", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-14T10:00:00+07:00"));
    renderPanel({
      ...awaitingBank,
      payout_correction_requested_at: askedAt,
      payout_correction_expires_at: null,
    });
    expect(
      screen.getByText("Asked the member on 13/10/2026 20:10."),
    ).toBeTruthy();
    expect(screen.queryByText(/Expires|Deadline passed|Last day/)).toBeNull();
    expect(screen.queryByText(/28\/10\/2026/)).toBeNull();
  });

  it("a request the member already fixed keeps both dates but shows no expiry box (#4356)", () => {
    renderPanel({ ...awaitingStamped, status: "pending" });
    expect(screen.queryByText(/Asked the member on/)).toBeNull();
    expect(screen.queryByText(/Expires|Deadline passed|Last day/)).toBeNull();
  });
});

describe("WithdrawPanel: the decision as the panel board draws it (2B to 2E)", () => {
  it("Status: a card-title legend, the help in muted body, bold choices, the picked one in the accent", () => {
    renderPanel(pendingBank);
    const group = screen.getByRole("group", { name: "Status" });
    const legend = within(group).getByText("Status");
    expect(classesOf(legend)).toEqual(
      expect.arrayContaining(["text-ggc-card-title", "font-bold"]),
    );
    expect(
      classesOf(
        within(group).getByText(
          "Approve once the money is sent, reject to decline, or ask the member to fix their bank details.",
        ),
      ),
    ).toEqual(expect.arrayContaining(["text-ggc-body", "text-ggc-ink-muted"]));
    const approve = within(group).getByText("Approve");
    expect(classesOf(approve)).toContain("font-bold");
    expect(
      classesOf(
        within(group).getByText(
          "The money has been sent. Attach the payment slip.",
        ),
      ),
    ).toContain("text-ggc-body");
    expect(classesOf(approve.closest("label"))).toEqual(
      expect.arrayContaining(["border-ggc-accent", "bg-[#F3FAF7]"]),
    );
  });

  it("approve: a starred Payment slip, the dashed Attach box, then the slip's row with Remove", () => {
    renderPanel(pendingBank);
    expect(screen.getByText("*").className).toContain("text-ggc-danger");
    const attach = screen.getByRole("button", { name: /Attach payment slip/ });
    expect(attach.textContent).toContain("Image of the bank transfer");
    expect(classesOf(attach)).toEqual(
      expect.arrayContaining(["border-dashed", "border-ggc-line-strong"]),
    );
    expect(
      screen.getByText("Required — attach proof that the payout was sent."),
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Payment slip"), {
      target: { files: [slipFile()] },
    });
    expect(
      screen.queryByRole("button", { name: /Attach payment slip/ }),
    ).toBeNull();
    expect(
      screen.getByRole("img", { name: "Payment slip preview" }),
    ).toBeTruthy();
    expect(screen.getByText("transfer-slip.jpg")).toBeTruthy();
    expect(
      screen.getByText(
        "Slip attached. You will confirm the amount and account next.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.getByRole("button", { name: /Attach payment slip/ }));
  });

  it("reject: a starred label over the box and the board's help line", () => {
    renderPanel(pendingBank);
    fireEvent.click(screen.getByRole("radio", { name: /^Reject/ }));
    const box = screen.getByLabelText("Reason for rejection");
    expect(box).toHaveAttribute(
      "placeholder",
      "e.g. Account name does not match the member's verified name.",
    );
    expect(
      screen.getByText(
        "Required. Recorded against this request so the team can see why it was refused.",
      ),
    ).toBeTruthy();
  });

  it("ask: What is wrong, the board's three boxes and its note line", () => {
    renderPanel(pendingBank);
    fireEvent.click(
      screen.getByRole("radio", { name: /^Ask member to update details/ }),
    );
    const group = screen.getByRole("group", { name: /What is wrong/ });
    expect(
      within(group)
        .getAllByRole("checkbox")
        .map((box) => box.closest("label")?.textContent),
    ).toEqual(["Account number", "Account name", "Bank name"]);
    expect(
      within(group).getByText(
        "The member will correct these fields. You never type their account number.",
      ),
    ).toBeTruthy();
    expect(screen.getByLabelText("Note to member")).toHaveAttribute(
      "placeholder",
      "e.g. Account number must be digits, not a name.",
    );
  });

  it("the footer: Close in regular weight, the decision's button bold, quiet until it can go", () => {
    renderPanel(pendingBank);
    expect(classesOf(screen.getByRole("button", { name: "Close" }))).toContain(
      "font-normal",
    );
    const approve = screen.getByRole("button", { name: "Approve withdrawal" });
    expect(classesOf(approve)).toEqual(
      expect.arrayContaining([
        "font-bold",
        "disabled:bg-ggc-line",
        "disabled:text-ggc-ink-faint",
      ]),
    );
  });

  it("approve's confirm sits in the footer in the warning fill", () => {
    renderPanel(pendingBank);
    fireEvent.change(screen.getByLabelText("Payment slip"), {
      target: { files: [slipFile()] },
    });
    fireEvent.click(screen.getByRole("button", { name: "Approve withdrawal" }));
    const alert = screen.getByRole("alert");
    expect(classesOf(alert)).toEqual(
      expect.arrayContaining(["bg-ggc-warning-soft", "rounded-ggc-lg"]),
    );
    expect(
      within(alert).getByText(/^Approve 1,980.00 THB/).className,
    ).toContain("font-bold");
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
      name: `I verified the exact tuple: CELO · 45.00 USDC · ${RECIPIENT}.`,
    });
    fireEvent.click(tick);
    // Ticked without a valid hash, Confirm paid stays shut.
    expect(confirm).toBeDisabled();
    fireEvent.click(tick);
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

describe("WithdrawPanel: the crypto payout as the board draws it (2G)", () => {
  it("no Pay to: one bordered box with the Manual payout and token chips, the network line, wallet and amount", () => {
    renderPanel(manualCrypto);
    expect(screen.queryByRole("heading", { name: "Pay to" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Manual payout" })).toBeNull();
    const chip = screen.getByText("Manual payout");
    expect(classesOf(chip)).toEqual(
      expect.arrayContaining([
        "rounded-ggc-pill",
        "border",
        "text-ggc-caption",
      ]),
    );
    const box = chip.closest(".rounded-ggc-xl") as HTMLElement;
    expect(classesOf(box)).toEqual(expect.arrayContaining(["border", "p-4"]));
    expect(within(box).getByText("USDC")).toBeTruthy();
    expect(
      within(box).getByText(
        "CELO · send externally then record the tx hash here",
      ),
    ).toBeTruthy();
    expect(classesOf(within(box).getByText(RECIPIENT))).toContain(
      "font-ggc-mono",
    );
    expect(classesOf(within(box).getByText("45.00 USDC"))).toContain(
      "font-bold",
    );
    expect(
      screen.getByText(
        "Approve, reject and ask-for-details are for bank transfers only.",
      ),
    ).toBeTruthy();
  });

  it("Mark as paid is the bold action; the tuple tick names the amount as drawn, and Cancel sits beside Confirm paid", () => {
    renderPanel(manualCrypto);
    const mark = screen.getByRole("button", { name: "Mark as paid" });
    expect(classesOf(mark)).toEqual(
      expect.arrayContaining(["font-bold", "self-start"]),
    );
    fireEvent.click(mark);
    expect(
      screen.getByRole("checkbox", {
        name: `I verified the exact tuple: CELO · 45.00 USDC · ${RECIPIENT}.`,
      }),
    ).toBeTruthy();
    const confirm = screen.getByRole("button", { name: "Confirm paid" });
    expect(
      confirm.parentElement?.contains(
        screen.getByRole("button", { name: "Cancel" }),
      ),
    ).toBe(true);
  });

  it("the footer: Close only", () => {
    renderPanel(manualCrypto);
    const close = screen.getByRole("button", { name: "Close" });
    expect(close.parentElement?.children).toHaveLength(1);
  });
});

describe("WithdrawPanel: records as the board draws them (2H to 2L)", () => {
  it("every record closes from its footer", () => {
    for (const row of [
      approvedBank,
      rejectedBank,
      paidCrypto,
      returnedBank,
      expiredBank,
    ]) {
      const { onClose } = renderPanel(row);
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      expect(onClose).toHaveBeenCalled();
      cleanup();
    }
  });

  it("approved (2H): Payment slip in bold over the 220px slip, then Transfer returned in the danger outline", () => {
    renderPanel(approvedBank);
    expect(classesOf(screen.getByText("Payment slip"))).toContain("font-bold");
    const slip = screen.getByRole("img", { name: "Payment slip" });
    expect(classesOf(slip)).toEqual(
      expect.arrayContaining(["w-[220px]", "rounded-ggc-lg", "border"]),
    );
    const returned = screen.getByRole("button", { name: "Transfer returned" });
    expect(classesOf(returned)).toEqual(
      expect.arrayContaining([
        "font-bold",
        "text-ggc-danger",
        "border-[#F3C2AE]",
      ]),
    );
    expect(
      screen.getByText(
        "Use only when the bank sent this payout back. The full amount, fee included, goes back to the member's balance.",
      ),
    ).toBeTruthy();
  });

  it("approved (2H): Transfer returned keeps #F3C2AE in light; in dark its outline is at least 3:1 on the button yet quieter than its word, which reads 4.5:1 (#5705)", () => {
    renderPanel(approvedBank);
    const returned = screen.getByRole("button", { name: "Transfer returned" });
    expect(drawnColour(returned, "border", "light")).toBe("#f3c2ae");
    const fill = drawnColour(returned, "bg", "dark");
    const line = contrastRatio(drawnColour(returned, "border", "dark"), fill);
    const word = contrastRatio(drawnColour(returned, "text", "dark"), fill);
    expect(word).toBeGreaterThanOrEqual(4.5);
    expect(line).toBeGreaterThanOrEqual(3);
    expect(line).toBeLessThan(word);
  });

  it("paid crypto (2I): no Pay to, the transaction hash in mono", () => {
    renderPanel(paidCrypto);
    expect(screen.queryByRole("heading", { name: "Pay to" })).toBeNull();
    expect(classesOf(screen.getByText("Transaction hash"))).toContain(
      "font-bold",
    );
    expect(classesOf(screen.getByText(PAID_TX))).toContain("font-ggc-mono");
  });

  it("rejected (2J): the reason in the board's rejected fill", () => {
    renderPanel(rejectedBank);
    expect(classesOf(screen.getByText("Reason for rejection"))).toContain(
      "font-bold",
    );
    expect(
      classesOf(
        screen.getByText("Account name does not match the member's name."),
      ),
    ).toContain("bg-[#FDEDE6]");
  });

  it("returned (2K): the balance line, the admin-only reason, the evidence and the member's bank details", () => {
    renderPanel(returnedBank);
    expect(
      classesOf(
        screen.getByText(
          "Returned by the bank. The full amount, fee included, is back in the member's balance.",
        ),
      ),
    ).toContain("bg-ggc-subtle");
    expect(
      screen.getByText("Reason for the return (admin only)").className,
    ).toContain("font-bold");
    expect(
      classesOf(screen.getByText("Bank reported the account as closed.")),
    ).toContain("border");
    expect(screen.getByText("Return evidence")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Return evidence" })).toBeTruthy();
    expect(screen.getByText("Member bank details")).toBeTruthy();
    expect(
      screen.getByText("Waiting for the member to update their bank details."),
    ).toBeTruthy();
  });

  it("expired (2L): when it expired, why, and what the member was asked to fix", () => {
    renderPanel({
      ...expiredBank,
      payout_correction_requested_at: new Date(2026, 8, 29, 11, 20),
    });
    expect(
      screen.getByText(
        "Expired on 14/10/2026. The member didn't update their bank details within 15 days, so the full amount, fee included, went back to their balance.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText("What the member was asked to fix").className,
    ).toContain("font-bold");
    expect(
      screen.getByText("Account name · asked on 29/09/2026 11:20"),
    ).toBeTruthy();
    const pill = within(
      screen.getByRole("heading", { name: "Withdrawal record" })
        .parentElement as HTMLElement,
    ).getByText("Expired");
    expect(classesOf(pill)).toContain("bg-[#EEF1EF]");
  });

  it("expired as the API stores it (rejected + payout_details_expired, #3473) > then Expired on the stored day, never the computed one or a rejection (#4356)", () => {
    renderPanel({
      ...expiredBank,
      rejection_reason: "Payout details not updated in time",
      payout_correction_requested_at: new Date(2026, 8, 29, 11, 20),
      payout_correction_expires_at: "2026-10-21T17:00:00.000Z",
    });
    expect(
      screen.getByText(
        "Expired on 21/10/2026. The member didn't update their bank details within 15 days, so the full amount, fee included, went back to their balance.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/14\/10\/2026/)).toBeNull();
    expect(screen.queryByText("Reason for rejection")).toBeNull();
    const pill = within(
      screen.getByRole("heading", { name: "Withdrawal record" })
        .parentElement as HTMLElement,
    ).getByText("Expired");
    expect(classesOf(pill)).toContain("bg-[#EEF1EF]");
  });

  it("expired with no stored deadline > then Expired alone, with no date, not the computed one (#4356)", () => {
    renderPanel({
      ...expiredBank,
      payout_correction_requested_at: new Date(2026, 8, 29, 11, 20),
      payout_correction_expires_at: undefined,
    });
    expect(
      screen.getByText(
        "Expired. The member didn't update their bank details within 15 days, so the full amount, fee included, went back to their balance.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Expired on/)).toBeNull();
    expect(screen.queryByText(/14\/10\/2026/)).toBeNull();
  });

  it("expired with the API's stored shape (17:00Z, midnight of the next Bangkok day) > then Expired on the day the member was told (#4356)", () => {
    // The check that the pin took: under Bangkok, 17:00Z is already the 15th.
    expect(new Date("2026-10-14T17:00:00.000Z").getDate()).toBe(15);
    renderPanel({
      ...expiredBank,
      payout_correction_expires_at: "2026-10-14T17:00:00.000Z",
    });
    expect(
      screen.getByText(
        "Expired on 14/10/2026. The member didn't update their bank details within 15 days, so the full amount, fee included, went back to their balance.",
      ),
    ).toBeTruthy();
  });

  it.each([
    ["Asia/Tokyo", 15],
    ["America/Los_Angeles", 14],
    ["UTC", 14],
  ])(
    "expired, read by an admin in %s > then Expired on the Bangkok day the member was told, whatever the viewer's zone (#4356)",
    (zone, localDay) => {
      vi.stubEnv("TZ", zone);
      // The check that the pin took: the stored instant's own local day.
      expect(new Date("2026-10-14T17:00:00.000Z").getDate()).toBe(localDay);
      renderPanel({
        ...expiredBank,
        payout_correction_expires_at: "2026-10-14T17:00:00.000Z",
      });
      expect(
        screen.getByText(/^Expired on 14\/10\/2026\. The member didn't/),
      ).toBeTruthy();
    },
  );
});

describe("WithdrawPanel: records", () => {
  it("an approved transfer shows its slip and can be recorded as returned", async () => {
    h.patch.mockResolvedValue({ data: {} });
    const { onDone } = renderPanel(approvedBank);
    expect(
      screen.getByRole("dialog", { name: "Withdrawal record" }),
    ).toBeTruthy();
    expect(screen.getByRole("img", { name: "Payment slip" })).toBeTruthy();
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
      ["payout_correction_fields", "account_number,bank_name"],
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

/**
 * #5862 P-L5: "Copy for AI" removes what the page marks with
 * `data-personal`. The panel marks the member's name and email, the account
 * names and number, the recipient wallet and the coupon code; the bank's
 * name, the network and the token are not personal and stay readable.
 */
describe("WithdrawPanel marks personal values for Copy for AI (#5862 P-L5)", () => {
  it("given a bank request > then the member, account names, account number and coupon are marked", () => {
    renderPanel(pendingBank);
    const marked = personalValuesOnPage(document);
    for (const value of [
      "somchai.p",
      "somchai@example.com",
      "Somchai Jaidee",
      "สมชาย ใจดี",
      "0123456789",
      "WDFEE10",
    ]) {
      expect([value, marked.includes(value)]).toEqual([value, true]);
    }
    expect(marked).not.toContain("Kasikorn Bank");
    // The coupon line still reads whole on screen.
    expect(
      screen.getByText(
        (_, node) =>
          node?.textContent === "30.00 fee − 10.00 coupon WDFEE10" &&
          node.tagName === "SPAN",
      ),
    ).toBeInTheDocument();
  });

  it("given a bank request whose name is one piece > then the single Account name is marked (#5862 round 3 M-1)", () => {
    renderPanel(awaitingBank);
    const marked = personalValuesOnPage(document);
    expect(marked).toContain("Nicha Wongsa");
    expect(marked).not.toContain("SCB");
  });

  it("given a crypto request > then the recipient wallet is marked, the network and token are not", () => {
    renderPanel(manualCrypto);
    const marked = personalValuesOnPage(document);
    expect(marked).toContain(RECIPIENT);
    expect(marked).not.toContain("CELO");
    expect(marked).not.toContain("USDC");
  });
});
