// @vitest-environment happy-dom
/** The Notice card: the amber rule notice and the green confirmation. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import Notice from "./Notice";

afterEach(() => {
  cleanup();
});

const RULES =
  "Rewards go into the member's wallet on the paid date and time you set, and can then be withdrawn. They can't be undone here.";
const GIVEN =
  "Given. 3 rewards (90.00 THB) are scheduled for 20/10/2026 · 10:00 and go into the wallets then. Logged as given by admin.ad.";

describe("Notice", () => {
  it("a confirmation is green and announced as a status", () => {
    render(<Notice tone="confirmation">{GIVEN}</Notice>);

    const notice = screen.getByRole("status");
    expect(notice.textContent).toBe(GIVEN);
    expect(notice.className).toContain("bg-ggc-accent-tint");
    expect(notice.className).toContain("border-ggc-accent-tint-line");
    expect(notice.className).toContain("text-ggc-accent-strong");
  });

  it("a confirmation with live off is still green but has no role or aria-live of its own, so the region around it reads it", () => {
    render(
      <div role="status" aria-label="Answers">
        <Notice tone="confirmation" live={false}>
          {GIVEN}
        </Notice>
      </div>,
    );

    const notice = screen.getByText(GIVEN);
    expect(notice).not.toHaveAttribute("role");
    expect(notice).not.toHaveAttribute("aria-live");
    // The nearest element with a role or aria-live is the region: in
    // Chromium a line with either is a live region of its own (#5226).
    expect(notice.closest("[role],[aria-live]")).toBe(
      screen.getByRole("status", { name: "Answers" }),
    );
    expect(notice.className).toContain("bg-ggc-accent-tint");
    expect(notice.className).toContain("text-ggc-accent-strong");
  });

  it("aria-live is not a Notice prop: an aria-live of off silences the line in Chromium", () => {
    render(
      // @ts-expect-error aria-live is never a Notice prop (#5226).
      <Notice tone="confirmation" live={false} aria-live="off">
        {GIVEN}
      </Notice>,
    );

    expect(screen.getByText(GIVEN)).toBeInTheDocument();
  });

  it("a rule notice is amber and not a live region", () => {
    render(<Notice tone="rule">{RULES}</Notice>);

    expect(screen.queryByRole("status")).toBeNull();
    const notice = screen.getByText(RULES);
    expect(notice.className).toContain("bg-ggc-notice");
    expect(notice.className).toContain("border-ggc-notice-line");
    expect(notice.className).toContain("text-ggc-notice-ink");
  });

  it("both share the card's box: 10px 14px, a 1px border, radius-lg, body text, and nothing red", () => {
    render(
      <>
        <Notice tone="confirmation">{GIVEN}</Notice>
        <Notice tone="rule">{RULES}</Notice>
      </>,
    );

    for (const notice of [screen.getByText(GIVEN), screen.getByText(RULES)]) {
      expect(notice.className).toContain("px-3.5");
      expect(notice.className).toContain("py-2.5");
      expect(notice.className).toContain("border");
      expect(notice.className).toContain("rounded-ggc-lg");
      expect(notice.className).toContain("text-ggc-body");
      expect(notice.className).not.toContain("danger");
    }
  });

  it("text only: no icon, title or button", () => {
    const { container } = render(<Notice tone="rule">{RULES}</Notice>);

    expect(container.querySelector("svg")).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
