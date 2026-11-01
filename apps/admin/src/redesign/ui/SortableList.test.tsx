// @vitest-environment happy-dom
/**
 * The SortableList card (#4352): numbered rows with named handles, keyboard
 * moves that announce the new position, and drag and drop.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import SortableList, { type SortableItem } from "./SortableList";

afterEach(() => {
  cleanup();
});

const BRANDS: SortableItem[] = [
  { id: "shopee-th", label: "Shopee TH" },
  { id: "lazada-th", label: "Lazada TH" },
  { id: "central", label: "Central" },
];

function List({
  onReorder = () => {},
  disabled = false,
}: {
  onReorder?: (items: SortableItem[]) => void;
  disabled?: boolean;
}) {
  const [items, setItems] = useState(BRANDS);
  return (
    <SortableList
      label="Top brands in Thailand, in order"
      items={items}
      disabled={disabled}
      onReorder={(next) => {
        onReorder(next);
        // Drop focus first: the list must put it back on the moved row's handle.
        (document.activeElement as HTMLElement | null)?.blur();
        setItems(next);
      }}
    />
  );
}

/** The handles' names, top to bottom: each carries its row's position. */
function handles(): string[] {
  return screen
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label") ?? "");
}

describe("SortableList", () => {
  it("a named, numbered list with one named drag handle per row", () => {
    render(<List />);
    expect(
      screen.getByRole("list", { name: "Top brands in Thailand, in order" }),
    ).toBeTruthy();
    expect(
      screen.getAllByRole("listitem").map((row) => row.textContent),
    ).toEqual(["1Shopee TH", "2Lazada TH", "3Central"]);
    expect(handles()).toEqual([
      "Move Shopee TH, position 1 of 3",
      "Move Lazada TH, position 2 of 3",
      "Move Central, position 3 of 3",
    ]);
    expect(screen.getByRole("status").textContent).toBe("");
    expect(
      screen.getByRole("button", { name: "Move Shopee TH, position 1 of 3" }),
    ).toHaveAccessibleDescription(
      "Press the up or down arrow to move a row. Home and End move it to the top or the bottom.",
    );
  });

  it("the up arrow moves a row up, announces the new position, and focus stays on the row's handle", () => {
    const onReorder = vi.fn();
    render(<List onReorder={onReorder} />);
    const lazada = screen.getByRole("button", {
      name: "Move Lazada TH, position 2 of 3",
    });
    lazada.focus();
    fireEvent.keyDown(lazada, { key: "ArrowUp" });
    expect(onReorder).toHaveBeenCalledWith([BRANDS[1], BRANDS[0], BRANDS[2]]);
    expect(handles()).toEqual([
      "Move Lazada TH, position 1 of 3",
      "Move Shopee TH, position 2 of 3",
      "Move Central, position 3 of 3",
    ]);
    expect(screen.getByRole("status").textContent).toBe(
      "Lazada TH moved to position 1 of 3.",
    );
    expect(
      screen.getByRole("button", { name: "Move Lazada TH, position 1 of 3" }),
    ).toHaveFocus();
  });

  it("the down arrow, End and Home move by one, to the bottom and to the top", () => {
    render(<List />);
    fireEvent.keyDown(
      screen.getByRole("button", { name: "Move Shopee TH, position 1 of 3" }),
      { key: "ArrowDown" },
    );
    expect(handles()[1]).toBe("Move Shopee TH, position 2 of 3");
    expect(
      screen.getByRole("button", { name: "Move Shopee TH, position 2 of 3" }),
    ).toHaveFocus();
    fireEvent.keyDown(
      screen.getByRole("button", { name: "Move Shopee TH, position 2 of 3" }),
      { key: "End" },
    );
    expect(handles()[2]).toBe("Move Shopee TH, position 3 of 3");
    fireEvent.keyDown(
      screen.getByRole("button", { name: "Move Shopee TH, position 3 of 3" }),
      { key: "Home" },
    );
    expect(handles()[0]).toBe("Move Shopee TH, position 1 of 3");
    expect(screen.getByRole("status").textContent).toBe(
      "Shopee TH moved to position 1 of 3.",
    );
  });

  it("the first row cannot go up and the last cannot go down", () => {
    const onReorder = vi.fn();
    render(<List onReorder={onReorder} />);
    fireEvent.keyDown(
      screen.getByRole("button", { name: "Move Shopee TH, position 1 of 3" }),
      { key: "ArrowUp" },
    );
    fireEvent.keyDown(
      screen.getByRole("button", { name: "Move Central, position 3 of 3" }),
      { key: "ArrowDown" },
    );
    expect(onReorder).not.toHaveBeenCalled();
  });

  it("dragging a row onto another puts it in that place and announces it", () => {
    const onReorder = vi.fn();
    render(<List onReorder={onReorder} />);
    const rows = screen.getAllByRole("listitem");
    fireEvent.dragStart(rows[0]);
    expect(fireEvent.dragOver(rows[2])).toBe(false);
    fireEvent.drop(rows[2]);
    expect(onReorder).toHaveBeenCalledWith([BRANDS[1], BRANDS[2], BRANDS[0]]);
    expect(handles()).toEqual([
      "Move Lazada TH, position 1 of 3",
      "Move Central, position 2 of 3",
      "Move Shopee TH, position 3 of 3",
    ]);
    expect(screen.getByRole("status").textContent).toBe(
      "Shopee TH moved to position 3 of 3.",
    );
  });

  it("read only > the numbers stay, there are no handles, and rows cannot be dragged", () => {
    const onReorder = vi.fn();
    render(<List onReorder={onReorder} disabled />);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    const rows = screen.getAllByRole("listitem");
    expect(rows[0].textContent).toBe("1Shopee TH");
    expect(rows[0]).toHaveAttribute("draggable", "false");
    fireEvent.dragStart(rows[0]);
    fireEvent.drop(rows[2]);
    expect(onReorder).not.toHaveBeenCalled();
  });

  it("draws each row with renderItem when it is given", () => {
    render(
      <SortableList
        label="Rails"
        items={BRANDS}
        onReorder={() => {}}
        renderItem={(item) => <strong>{`${item.label} · rail`}</strong>}
      />,
    );
    expect(screen.getByText("Shopee TH · rail")).toBeTruthy();
  });
});
