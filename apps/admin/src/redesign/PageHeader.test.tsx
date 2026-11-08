// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BANGKOK_TIME_NOTE } from "./format";
import PageHeader, { TimeZoneNote } from "./PageHeader";
import { MANILA_NOTE } from "./testing/viewerZone";

// A viewer in Manila: the note must name the clock the cells really use.
vi.mock("./viewerClock", () => ({
  readViewerClock: () => ({ zone: "Asia/Manila", offsetMinutes: -480 }),
}));

afterEach(() => {
  cleanup();
});

describe("redesign page header", () => {
  it("given a title, badge and tabs > then the one H1, the pill and the current tab show", () => {
    render(
      <PageHeader
        title="Withdraw"
        icon="wallet"
        badge="Sample data"
        tabs={[
          { label: "Overview", href: "/withdraw", current: true },
          { label: "Pending", href: "/withdraw?tab=pending" },
        ]}
      />,
    );

    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Withdraw" })).toBeTruthy();
    expect(screen.getByText("Sample data")).toBeTruthy();

    const tabs = screen.getByRole("navigation", { name: "Withdraw views" });
    expect(
      within(tabs)
        .getByRole("link", { name: "Overview" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(
      within(tabs)
        .getByRole("link", { name: "Pending" })
        .getAttribute("aria-current"),
    ).toBeNull();
  });

  it("given no tabs > then there is no tab row", () => {
    render(<PageHeader title="Fee structure" icon="receipt" />);

    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("given actions > then they render in the header", () => {
    render(
      <PageHeader
        title="Withdraw"
        icon="wallet"
        actions={<button type="button">Export CSV</button>}
      />,
    );

    expect(screen.getByRole("button", { name: "Export CSV" })).toBeTruthy();
  });

  it("given a subtitle and sample > then the rule line and the dashed Sample data chip show", () => {
    render(
      <PageHeader
        title="Missing conversions"
        icon="flag"
        tile="warning"
        sample
        subtitle="Send each one to the partner. The member is paid only after the partner pays GoGoCash for the order."
      />,
    );

    const subtitle = screen.getByText(/The member is paid only after/);
    expect(subtitle.className).toContain("text-ggc-ink-muted");
    // Prose keeps a readable measure on a wide page (#5707).
    expect(subtitle.className).toContain("max-w-[75ch]");
    const chip = screen.getByText("Sample data");
    expect(chip.className).toContain("border-dashed");
    expect(chip.className).toContain("border-ggc-line-strong");
  });

  it("given no sample and no badge > then there is no chip", () => {
    render(<PageHeader title="Withdraw" icon="wallet" />);

    expect(screen.queryByText("Sample data")).toBeNull();
  });

  it("the card's anatomy: a 40px tile in its own colour family, hidden from screen readers, and a hairline closing the header", () => {
    const { container } = render(
      <PageHeader title="Rewards and compensation" icon="gift" tile="plus" />,
    );

    const tile = container.querySelector('[aria-hidden="true"]');
    expect(tile?.className).toContain("h-10");
    expect(tile?.className).toContain("w-10");
    expect(tile?.className).toContain("rounded-ggc-lg");
    expect(tile?.className).toContain("bg-ggc-plus-soft");
    expect(tile?.className).toContain("text-ggc-plus");

    const header = screen.getByRole("heading", { level: 1 }).closest(".pb-4");
    expect(header?.className).toContain("border-b");
    expect(header?.className).toContain("border-ggc-line");
  });

  it("given tabs > then the tab row's line closes the header, not a second hairline", () => {
    render(
      <PageHeader
        title="Withdraw"
        icon="wallet"
        tabs={[{ label: "Overview", href: "/withdraw", current: true }]}
      />,
    );

    const header = screen.getByRole("heading", { level: 1 }).closest(".pb-4");
    expect(header?.className).not.toContain("border-b");
    expect(screen.getByRole("navigation").className).toContain("border-b");
  });
  it("given media and pills > then the media replaces the icon tile and the pills follow the H1", () => {
    const { container } = render(
      <PageHeader
        title="Shopee TH"
        icon="store"
        media={<span data-testid="brand-logo">SL</span>}
        pills={<span>Live</span>}
        sample
      />,
    );

    expect(screen.getByTestId("brand-logo")).toBeInTheDocument();
    expect(container.querySelector(".bg-ggc-accent-soft")).toBeNull();
    const titleRow = screen.getByRole("heading", { level: 1 }).parentElement;
    expect(titleRow?.textContent).toBe("Shopee THLiveSample data");
  });

  it("given timeZoneNote='bangkok' > then one 'Times in Bangkok time' line for a viewer in Manila, and none without it", () => {
    const { rerender } = render(
      <PageHeader
        title="Executive overview"
        icon="grid"
        subtitle="Rule"
        timeZoneNote="bangkok"
      />,
    );
    expect(screen.getAllByText(BANGKOK_TIME_NOTE)).toHaveLength(1);
    expect(screen.queryByText(MANILA_NOTE)).toBeNull();
    rerender(<PageHeader title="Withdraw" icon="wallet" subtitle="Rule" />);
    expect(screen.queryByText(/^Times in/)).toBeNull();
  });

  it("given timeZoneNote='viewer' and a viewer in Manila > then the line names Manila, never Bangkok time (review M1 on #5806)", () => {
    render(
      <PageHeader
        title="Withdraw"
        icon="wallet"
        subtitle="Rule"
        timeZoneNote="viewer"
      />,
    );
    expect(screen.getAllByText(MANILA_NOTE)).toHaveLength(1);
    expect(screen.queryByText(BANGKOK_TIME_NOTE)).toBeNull();
  });

  it("the lone TimeZoneNote line follows the same clock rule", () => {
    const { rerender } = render(<TimeZoneNote clock="viewer" />);
    expect(screen.getByText(MANILA_NOTE)).toBeTruthy();
    rerender(<TimeZoneNote clock="bangkok" />);
    expect(screen.getByText(BANGKOK_TIME_NOTE)).toBeTruthy();
  });
});
