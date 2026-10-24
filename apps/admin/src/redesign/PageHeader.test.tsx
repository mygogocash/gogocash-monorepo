// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import PageHeader from "./PageHeader";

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

  it("given actions > then they render in the title row", () => {
    render(
      <PageHeader
        title="Withdraw"
        icon="wallet"
        actions={<button type="button">Export CSV</button>}
      />,
    );

    expect(screen.getByRole("button", { name: "Export CSV" })).toBeTruthy();
  });
});
