// @vitest-environment happy-dom
/**
 * The FilterBar card: a labelled search row with up to three labelled selects,
 * a search box and More filters last.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import FilterBar, { type FilterBarSelect } from "./FilterBar";

afterEach(() => {
  cleanup();
});

function select(
  label: string,
  value: string,
  values: string[],
  onChange = vi.fn(),
): FilterBarSelect {
  return {
    label,
    value,
    options: values.map((v) => ({ value: v, label: v })),
    onChange,
  };
}

function Search({ onMore }: { onMore?: () => void }) {
  const [query, setQuery] = useState("");
  return (
    <FilterBar
      searchLabel="Search claims"
      searchPlaceholder="Order ID, member, email or brand"
      searchValue={query}
      onSearchChange={setQuery}
      filters={[
        select("Status", "Open", ["Open", "Closed"]),
        select("Partner", "All partners", ["All partners", "Involve Asia"]),
        select("Brand", "All brands", ["All brands", "Shopee TH"]),
      ]}
      onMoreFilters={onMore}
    />
  );
}

describe("FilterBar", () => {
  it("is a search landmark named for what it searches", () => {
    render(<Search />);

    expect(screen.getByRole("search", { name: "Search claims" })).toBeTruthy();
  });

  it("every select has a visible label and shows its current value", () => {
    render(<Search />);

    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue(
      "Open",
    );
    expect(screen.getByRole("combobox", { name: "Partner" })).toHaveValue(
      "All partners",
    );
    expect(screen.getByRole("combobox", { name: "Brand" })).toHaveValue(
      "All brands",
    );
  });

  it("a select change reaches its onChange", async () => {
    const user = userEvent.setup();
    const onStatus = vi.fn();
    render(
      <FilterBar
        searchLabel="Search claims"
        searchPlaceholder="Order ID"
        searchValue=""
        onSearchChange={() => {}}
        filters={[select("Status", "Open", ["Open", "Closed"], onStatus)]}
      />,
    );

    await user.selectOptions(
      screen.getByRole("combobox", { name: "Status" }),
      "Closed",
    );

    expect(onStatus).toHaveBeenCalledWith("Closed");
  });

  it("the search box is named, says what it matches, and reports typing", async () => {
    const user = userEvent.setup();
    render(<Search />);

    const box = screen.getByRole("searchbox", { name: "Search claims" });
    expect(box).toHaveAttribute(
      "placeholder",
      "Order ID, member, email or brand",
    );
    await user.type(box, "Shopee");
    expect(box).toHaveValue("Shopee");
  });

  it("More filters shows only when asked for, last in the row, and calls back", async () => {
    const user = userEvent.setup();
    const onMore = vi.fn();
    const { rerender } = render(<Search />);
    expect(screen.queryByRole("button", { name: "More filters" })).toBeNull();

    rerender(<Search onMore={onMore} />);
    const row = screen.getByRole("search");
    const more = within(row).getByRole("button", { name: "More filters" });
    expect(row.lastElementChild).toBe(more);
    await user.click(more);
    expect(onMore).toHaveBeenCalledTimes(1);
  });

  it("the keyboard reaches each select, the search box and More filters in source order", async () => {
    const user = userEvent.setup();
    render(<Search onMore={() => {}} />);

    await user.tab();
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveFocus();
    await user.tab();
    await user.tab();
    expect(screen.getByRole("combobox", { name: "Brand" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("searchbox")).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "More filters" })).toHaveFocus();
  });

  it("the card's sizes: 36px selects at least 160px wide on the line border; a search box that grows from 240px and never drops under 200px", () => {
    render(<Search />);

    const status = screen.getByRole("combobox", { name: "Status" });
    expect(status.className).toContain("h-9");
    expect(status.className).not.toContain("h-10");
    expect(status.className).toContain("min-w-40");
    expect(status.className).toContain("border-ggc-line");
    expect(status.className).toContain("focus-visible:outline-2");
    const searchLabel = screen.getByRole("searchbox").closest("label");
    expect(searchLabel?.className).toContain("flex-[1_1_240px]");
    expect(searchLabel?.className).toContain("min-w-50");
    // The box shows the focus ring for the borderless input inside it.
    const searchBox = screen.getByRole("searchbox").parentElement;
    expect(searchBox?.className).toContain("h-9");
    expect(searchBox?.className).not.toContain("h-10");
    expect(searchBox?.className).toContain("focus-within:outline-2");
  });

  it("height 40 is ignored: every control stays 36px (D1)", () => {
    render(
      <FilterBar
        searchLabel="Search claims"
        searchPlaceholder="Order ID"
        searchValue=""
        onSearchChange={() => {}}
        filters={[select("Status", "Open", ["Open", "Closed"])]}
        height={40}
      />,
    );
    expect(screen.getByRole("combobox", { name: "Status" }).className).toContain(
      "h-9",
    );
    expect(
      screen.getByRole("searchbox").parentElement?.className,
    ).toContain("h-9");
  });

  it("no card around it, and no divider unless asked for", () => {
    const { rerender } = render(<Search />);
    const row = screen.getByRole("search");
    expect(row.className).not.toContain("border-t");
    expect(row.className).not.toContain("rounded");

    rerender(
      <FilterBar
        searchLabel="Search claims"
        searchPlaceholder="Order ID"
        searchValue=""
        onSearchChange={() => {}}
        divider
      />,
    );
    expect(screen.getByRole("search").className).toContain("border-t");
  });

  it("with no filters > only the search box", () => {
    render(
      <FilterBar
        searchLabel="Search rewards"
        searchPlaceholder="Member, reference or reason"
        searchValue=""
        onSearchChange={() => {}}
      />,
    );

    expect(screen.queryByRole("combobox")).toBeNull();
    expect(
      screen.getByRole("searchbox", { name: "Search rewards" }),
    ).toBeTruthy();
  });
});
