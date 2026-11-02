// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { HeldConversionRow } from "@/lib/api/moneyOperationsApi";

import { formatDateTimeLine } from "../format";
import HeldPanel from "./HeldPanel";
import { BOARD_ROWS, heldRow } from "./heldFixtures";

const CHECK = "Check the order with the partner before releasing.";

function board(id: string): HeldConversionRow {
  const row = BOARD_ROWS.find((candidate) => candidate.conversion_id === id);
  if (!row) throw new Error(`no board row ${id}`);
  return row;
}

/** The text of the KeyValueList row whose label is `label`. */
function factLine(panel: HTMLElement, label: string): string {
  return within(panel).getByText(label).closest("div")?.textContent ?? "";
}

afterEach(() => {
  cleanup();
});

describe("Held conversions side panel, board 1B facts (#4202)", () => {
  it("names the row in its title and lists conversion, shop, member, payout and why held", () => {
    render(<HeldPanel row={board("90411")} onClose={vi.fn()} />);
    const panel = screen.getByRole("dialog", {
      name: "Shopee TH · 128.40 THB",
    });
    expect(factLine(panel, "Conversion ID")).toContain("90411");
    expect(factLine(panel, "Shop")).toContain("Shopee TH");
    expect(factLine(panel, "Member")).toContain("...4f2a91");
    expect(factLine(panel, "Payout")).toContain("128.40 THB");
    expect(factLine(panel, "Why held")).toContain(
      "No recorded click for the member",
    );
    expect(
      within(panel).getByRole("button", { name: "Copy conversion ID 90411" }),
    ).toBeInTheDocument();
    expect(
      within(panel).getByText(
        `Held since ${formatDateTimeLine("2026-10-20T03:15:00.000Z")}`,
      ),
    ).toBeInTheDocument();
  });

  it("greys the drawn parts the server does not send yet with Waiting on the server, never hides them", () => {
    render(<HeldPanel row={board("90411")} onClose={vi.fn()} />);
    expect(screen.getAllByText("Waiting on the server")).toHaveLength(2);
    for (const label of [
      "Username",
      "Ordered",
      "Clicks on this shop",
      "Other clicks",
      "First link",
    ]) {
      expect(
        screen.getByText(label).closest('[aria-hidden="true"]'),
      ).not.toBeNull();
    }
  });

  it("says what the click proof found", () => {
    render(<HeldPanel row={board("90455")} onClose={vi.fn()} />);
    expect(
      screen.getByRole("heading", { name: "Click proof" }),
    ).toBeInTheDocument();
    expect(screen.getByText("No recorded click")).toBeInTheDocument();
  });

  it("says what the partner reported and what Release would do", () => {
    render(<HeldPanel row={board("90411")} onClose={vi.fn()} />);
    const panel = screen.getByRole("dialog");
    expect(factLine(panel, "Partner reported")).toContain("Approved");
    expect(factLine(panel, "If released")).toContain(
      "Becomes Approved. The member can withdraw it at once.",
    );
  });

  it("a row Release cannot take says so and why (board 1C facts)", () => {
    render(<HeldPanel row={board("90433")} onClose={vi.fn()} />);
    const rejected = screen.getByRole("dialog", {
      name: "Trip.com · 312.75 THB",
    });
    expect(factLine(rejected, "Partner reported")).toContain("Rejected");
    expect(factLine(rejected, "If released")).toContain(
      "Cannot release. The partner rejected it.",
    );
    cleanup();
    render(<HeldPanel row={board("90480")} onClose={vi.fn()} />);
    const usd = screen.getByRole("dialog", { name: "Booking.com · 18.50 USD" });
    expect(factLine(usd, "If released")).toContain(
      "Cannot release. Waiting for the day's exchange rate.",
    );
  });

  it("the two holds with no rule yet carry the partner-check line; the others do not", () => {
    render(<HeldPanel row={board("90472")} onClose={vi.fn()} />);
    expect(screen.getByText(CHECK)).toBeInTheDocument();
    cleanup();
    render(<HeldPanel row={board("90488")} onClose={vi.fn()} />);
    expect(screen.getByText(CHECK)).toBeInTheDocument();
    cleanup();
    render(<HeldPanel row={board("90411")} onClose={vi.fn()} />);
    expect(screen.queryByText(CHECK)).toBeNull();
  });

  it("a kept row with no name or reason on file says Not recorded for each (#5218)", () => {
    render(
      <HeldPanel
        row={heldRow({
          ...board("90455"),
          kept: { at: "2026-10-30T04:10:00.000Z", by: null, note: "  " },
        })}
        onClose={vi.fn()}
      />,
    );
    const panel = screen.getByRole("dialog");
    expect(factLine(panel, "Kept by")).toContain("Not recorded");
    expect(factLine(panel, "Their reason")).toContain("Not recorded");
    expect(factLine(panel, "Kept on")).toContain(
      formatDateTimeLine("2026-10-30T04:10:00.000Z"),
    );
  });

  it("draws nothing while closed", () => {
    render(<HeldPanel row={null} onClose={vi.fn()} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
