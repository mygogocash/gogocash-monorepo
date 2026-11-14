// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import Tabs from "./Tabs";

afterEach(() => {
  cleanup();
});

describe("kit Tabs", () => {
  it("draws link tabs in a named nav and marks the current one", () => {
    render(
      <Tabs
        label="Withdraw views"
        items={[
          { key: "a", label: "Overview", href: "/withdraw", current: true },
          { key: "b", label: "Pending", href: "/withdraw?tab=pending" },
        ]}
      />,
    );
    const nav = screen.getByRole("navigation", { name: "Withdraw views" });
    const current = within(nav).getByRole("link", { name: "Overview" });
    expect(current.getAttribute("aria-current")).toBe("page");
    expect(current.getAttribute("href")).toBe("/withdraw");
    expect(
      within(nav)
        .getByRole("link", { name: "Pending" })
        .getAttribute("aria-current"),
    ).toBeNull();
  });

  it("draws button tabs that call onSelect, with the same current mark", () => {
    const onSelect = vi.fn();
    render(
      <Tabs
        label="Views"
        items={[
          { key: "changes", label: "Changes", current: true, onSelect },
          { key: "personal", label: "Personal", onSelect },
        ]}
      />,
    );
    const nav = screen.getByRole("navigation", { name: "Views" });
    expect(
      within(nav)
        .getByRole("button", { name: "Changes" })
        .getAttribute("aria-current"),
    ).toBe("page");
    fireEvent.click(within(nav).getByRole("button", { name: "Personal" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('as="group" > a choice inside a tool: a named group of pressed buttons, no navigation landmark and no current page (#5812 review L5)', () => {
    const onSelect = vi.fn();
    render(
      <Tabs
        label="Country"
        as="group"
        items={[
          { key: "TH", label: "Thailand", current: true, onSelect },
          { key: "MY", label: "Malaysia", onSelect },
        ]}
      />,
    );
    expect(screen.queryByRole("navigation")).toBeNull();
    const group = screen.getByRole("group", { name: "Country" });
    const thailand = within(group).getByRole("button", { name: "Thailand" });
    expect(thailand).toHaveAttribute("aria-pressed", "true");
    expect(thailand).not.toHaveAttribute("aria-current");
    expect(
      within(group).getByRole("button", { name: "Malaysia" }),
    ).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(within(group).getByRole("button", { name: "Malaysia" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("reads a count with its unit for screen readers", () => {
    render(
      <Tabs
        label="Country"
        countUnit={{ one: "brand", many: "brands" }}
        items={[
          { key: "th", label: "Thailand", href: "/b?c=TH", count: 128 },
          { key: "sg", label: "Singapore", href: "/b?c=SG", count: 1 },
        ]}
      />,
    );
    expect(
      screen.getByRole("link", { name: /^Thailand\s?, 128 brands$/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: /^Singapore\s?, 1 brand$/ }),
    ).toBeTruthy();
  });

  it("a count the server has not given yet > draws the dash as given, never 0, and no unit after it (#5710)", () => {
    render(
      <Tabs
        label="Country"
        countUnit={{ one: "brand", many: "brands" }}
        items={[{ key: "th", label: "Thailand", href: "/b?c=TH", count: "—" }]}
      />,
    );
    const link = screen.getByRole("link", { name: /^Thailand\s?—$/ });
    expect(link.textContent).not.toContain("0");
    expect(link.textContent).not.toContain("brand");
  });

  it("draws every tab in one look: current is ink and bold on an ink underline that glides", () => {
    render(
      <Tabs
        label="Views"
        items={[
          { key: "a", label: "One", href: "/a", current: true },
          { key: "b", label: "Two", onSelect: () => undefined },
        ]}
      />,
    );
    const one = screen.getByRole("link", { name: "One" }).className;
    const two = screen.getByRole("button", { name: "Two" }).className;
    for (const token of ["border-b-2", "pb-2.5", "-mb-px"]) {
      expect(one).toContain(token);
      expect(two).toContain(token);
    }
    // The current tab's underline is its own gliding line (owner's pick,
    // 14 Nov 2026), so the border itself stays clear on every tab.
    expect(one).toContain("border-transparent");
    expect(
      screen
        .getByRole("link", { name: "One" })
        .querySelector("[data-ggc-glide]")?.className,
    ).toContain("bg-ggc-ink");
    expect(one).toContain("font-bold");
    expect(two).toContain("border-transparent");
    // A link and a button share the press. `not-disabled` matches the link;
    // `motion-safe` drops the scale under reduced motion (#5709 M3).
    for (const look of [one, two]) {
      expect(look).toContain("transition-ggc duration-ggc-release");
      expect(look).toContain("motion-safe:not-disabled:active:scale-[0.97]");
      expect(look).not.toContain("enabled:active:scale");
    }
  });

  it("puts a trailing control after the tabs, inside the same row", () => {
    render(
      <Tabs
        label="Country"
        items={[{ key: "a", label: "One", href: "/a" }]}
        trailing={<button type="button">More countries</button>}
      />,
    );
    const nav = screen.getByRole("navigation", { name: "Country" });
    expect(
      within(nav).getByRole("button", { name: "More countries" }),
    ).toBeTruthy();
  });
});
