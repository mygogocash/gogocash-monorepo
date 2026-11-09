// @vitest-environment happy-dom
/**
 * The ReviewCard card: one reviewed reward in "Ready to give", its rows, the
 * Scheduled / Now pill, and the named remove button.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { personalValuesOnPage } from "@/lib/diagnostics/redact";

import ReviewCard, { type ReviewCardProps } from "./ReviewCard";

afterEach(() => {
  cleanup();
});

// The board's own "now": 15/10/2026 · 09:30, local time.
const NOW = new Date(2026, 9, 15, 9, 30);

function renderCard(overrides: Partial<ReviewCardProps> = {}) {
  const onRemove = vi.fn();
  const props: ReviewCardProps = {
    member: {
      username: "somchai.p",
      userId: "66f1c2a9e4b07d3a1c5e8f20",
      country: "Thailand (TH)",
    },
    type: "Giveaway",
    reference: "Campaign LINE-1014",
    amount: "30",
    paidAt: new Date(2026, 9, 20, 10, 0),
    now: NOW,
    givenBy: "admin.ad (you)",
    reason: "LINE OA birthday giveaway winner",
    onRemove,
    ...overrides,
  };
  const view = render(<ReviewCard {...props} />);
  return { onRemove, ...view };
}

function valueOf(label: string) {
  const term = screen.getByText(label, { selector: "dt" });
  return term.nextElementSibling as HTMLElement;
}

describe("ReviewCard", () => {
  it("shows the six rows in two columns, in the card's order", () => {
    const { container } = renderCard();

    const lists = container.querySelectorAll("dl");
    expect(lists).toHaveLength(2);
    expect(
      Array.from(lists[0].querySelectorAll("dt")).map((dt) => dt.textContent),
    ).toEqual(["Member", "Payout", "Amount", "Paid date"]);
    expect(
      Array.from(lists[1].querySelectorAll("dt")).map((dt) => dt.textContent),
    ).toEqual(["Given by", "Reason"]);
  });

  it("member: bold username, mono user ID and country, each kept whole with its dot", () => {
    renderCard();

    const member = valueOf("Member");
    expect(member.textContent).toBe(
      "somchai.p·66f1c2a9e4b07d3a1c5e8f20·Thailand (TH)",
    );
    expect(within(member).getByText("somchai.p").className).toContain(
      "font-bold",
    );
    const id = within(member).getByText("66f1c2a9e4b07d3a1c5e8f20");
    expect(id.className).toContain("font-ggc-mono");
    expect(id.className).toContain("text-ggc-id-body");
    // A wrapped line never starts with a dot: each dot ends its part.
    expect(id.parentElement?.className).toContain("whitespace-nowrap");
    expect(id.parentElement?.lastElementChild?.textContent).toBe("·");
  });

  it("payout shows the type and the reference; amount is money in bold", () => {
    renderCard();

    expect(valueOf("Payout").textContent).toBe("Giveaway·Campaign LINE-1014");
    const amount = within(valueOf("Amount")).getByText("30.00 THB");
    expect(amount.className).toContain("font-bold");
  });

  it("no reference > the payout is the type alone", () => {
    renderCard({ reference: undefined });

    expect(valueOf("Payout").textContent).toBe("Giveaway");
  });

  it("a paid date after now reads Scheduled, on one line as dd/mm/yyyy · hh:mm", () => {
    renderCard();

    const paid = valueOf("Paid date");
    expect(paid.textContent).toBe("20/10/2026·10:00Scheduled");
    expect(within(paid).getByText("Scheduled").className).toContain(
      "bg-ggc-info-soft",
    );
  });

  it("a paid date now or earlier reads Now", () => {
    renderCard({ paidAt: new Date(2026, 9, 15, 9, 30) });

    const paid = valueOf("Paid date");
    expect(paid.textContent).toBe("15/10/2026·09:30Now");
    expect(within(paid).getByText("Now").className).toContain("bg-ggc-subtle");
  });

  it("a date with no time shows the date alone and counts from its midnight", () => {
    renderCard({ paidAt: "2026-10-16" });
    expect(valueOf("Paid date").textContent).toBe("16/10/2026Scheduled");
    cleanup();

    renderCard({ paidAt: "2026-10-15" });
    expect(valueOf("Paid date").textContent).toBe("15/10/2026Now");
  });

  it("no paid date > Now, with no date text", () => {
    renderCard({ paidAt: undefined });

    expect(valueOf("Paid date").textContent).toBe("Now");
  });

  it("given by and reason", () => {
    renderCard();

    expect(valueOf("Given by").textContent).toBe("admin.ad (you)");
    expect(valueOf("Reason").textContent).toBe(
      "LINE OA birthday giveaway winner",
    );
  });

  it("the remove button names the member, by click and by keyboard", async () => {
    const user = userEvent.setup();
    const { onRemove } = renderCard();

    const remove = screen.getByRole("button", {
      name: "Remove somchai.p from the list",
    });
    expect(remove).toHaveAttribute("title", "Remove somchai.p from the list");
    await user.click(remove);
    remove.focus();
    await user.keyboard("{Enter}");

    expect(onRemove).toHaveBeenCalledTimes(2);
  });

  it("has no edit or give control: remove is the only button", () => {
    renderCard();

    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("sits on accent-tint with the accent-tint line and room on the right for remove", () => {
    const { container } = renderCard();

    const card = container.firstElementChild as HTMLElement;
    expect(card.className).toContain("bg-ggc-accent-tint");
    expect(card.className).toContain("border-ggc-accent-tint-line");
    expect(card.className).toContain("rounded-ggc-xl");
    expect(card.className).toContain("pr-13");
  });
});

describe("ReviewCard personal data (#5862 P-L5)", () => {
  it("marks the member's username, so Copy for AI removes it", () => {
    renderCard();
    expect(screen.getByText("somchai.p")).toHaveAttribute("data-personal");
    expect(personalValuesOnPage()).toContain("somchai.p");
    // The user ID is shaped data the redaction already removes; the country is not personal.
    expect(personalValuesOnPage()).not.toContain("Thailand (TH)");
  });
});
