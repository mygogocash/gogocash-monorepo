// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import CashbackApprovalNotice from "./CashbackApprovalNotice";

// `globals` is off in vitest.config, so register RTL cleanup explicitly.
afterEach(cleanup);

const req = {
  conversion_id: 5551,
  offer_name: "Extra cashback",
  conversion_status: "pending",
  payout: 75,
  affiliate_remarks: "Giveaway",
};

describe("CashbackApprovalNotice", () => {
  it("given no requests > then renders nothing", () => {
    const { container } = render(
      <CashbackApprovalNotice
        requests={[]}
        resolvingId={null}
        onResolve={() => {}}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("given a pending request > then shows its amount and reason in a table", () => {
    render(
      <CashbackApprovalNotice
        requests={[req]}
        resolvingId={null}
        onResolve={() => {}}
      />,
    );
    expect(screen.getByText("75.00 THB")).toBeInTheDocument();
    expect(screen.getByText("Giveaway")).toBeInTheDocument();
    expect(
      screen.getByTestId("cashback-approval-requests-table"),
    ).toBeInTheDocument();
    for (const header of [
      "#",
      "Amount",
      "Reason",
      "Conversion ID",
      "Actions",
    ]) {
      expect(
        screen.getByRole("columnheader", { name: header }),
      ).toBeInTheDocument();
    }
  });

  it("given Approve clicked > then calls onResolve with the id and 'approve'", () => {
    const onResolve = vi.fn();
    render(
      <CashbackApprovalNotice
        requests={[req]}
        resolvingId={null}
        onResolve={onResolve}
      />,
    );
    fireEvent.click(screen.getByText("Approve"));
    expect(onResolve).toHaveBeenCalledWith(5551, "approve");
  });

  it("given Reject clicked > then opens the reason field inline without resolving yet", () => {
    const onResolve = vi.fn();
    render(
      <CashbackApprovalNotice
        requests={[req]}
        resolvingId={null}
        onResolve={onResolve}
      />,
    );
    fireEvent.click(screen.getByText("Reject"));
    expect(onResolve).not.toHaveBeenCalled();
    expect(
      screen.getByPlaceholderText("Rejection reason (optional)"),
    ).toBeInTheDocument();
  });

  it("given a reason is entered and Confirm clicked > then resolves reject with the reason", () => {
    const onResolve = vi.fn();
    render(
      <CashbackApprovalNotice
        requests={[req]}
        resolvingId={null}
        onResolve={onResolve}
      />,
    );
    fireEvent.click(screen.getByText("Reject"));
    fireEvent.change(
      screen.getByPlaceholderText("Rejection reason (optional)"),
      { target: { value: "Suspected fraud" } },
    );
    fireEvent.click(screen.getByText("Confirm"));
    expect(onResolve).toHaveBeenCalledWith(5551, "reject", "Suspected fraud");
  });

  it("given Confirm clicked with no reason > then resolves reject with undefined", () => {
    const onResolve = vi.fn();
    render(
      <CashbackApprovalNotice
        requests={[req]}
        resolvingId={null}
        onResolve={onResolve}
      />,
    );
    fireEvent.click(screen.getByText("Reject"));
    fireEvent.click(screen.getByText("Confirm"));
    expect(onResolve).toHaveBeenCalledWith(5551, "reject", undefined);
  });

  it("given Cancel clicked in the reject expand > then closes without resolving", () => {
    const onResolve = vi.fn();
    render(
      <CashbackApprovalNotice
        requests={[req]}
        resolvingId={null}
        onResolve={onResolve}
      />,
    );
    fireEvent.click(screen.getByText("Reject"));
    fireEvent.click(screen.getByText("Cancel"));
    expect(onResolve).not.toHaveBeenCalled();
    expect(
      screen.queryByPlaceholderText("Rejection reason (optional)"),
    ).not.toBeInTheDocument();
  });

  it("given a request is resolving > then both buttons are disabled", () => {
    render(
      <CashbackApprovalNotice
        requests={[req]}
        resolvingId={5551}
        onResolve={() => {}}
      />,
    );
    expect(screen.getByText("Approve")).toBeDisabled();
    expect(screen.getByText("Reject")).toBeDisabled();
  });
});

describe("CashbackApprovalNotice layout guard", () => {
  it("renders request list as a table — not stacked card <li> markup", () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(
      resolve(dir, "CashbackApprovalNotice.tsx"),
      "utf8",
    );
    expect(source).toContain("cashback-approval-requests-table");
    expect(source).toContain("<table");
    expect(source).not.toMatch(/requests\.map[\s\S]*<li/);
    expect(source).not.toContain(
      "rounded-lg border border-amber-200 bg-white p-3",
    );
  });
});
