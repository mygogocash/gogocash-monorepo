// @vitest-environment happy-dom
/**
 * The RangeToggle card as a radiogroup: one selected window, one tab stop, and
 * the arrow keys, Home and End to move and select. Up to six windows, wrapped
 * to a second row on a narrow screen, never scrolled sideways.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import RangeToggle, {
  FILED_RANGES,
  SCORE_RANGES,
  type FiledRange,
} from "./RangeToggle";

afterEach(() => {
  cleanup();
});

function Harness({
  initial = "30D",
  onChange,
}: {
  initial?: FiledRange;
  onChange?: (value: FiledRange) => void;
}) {
  const [value, setValue] = useState<FiledRange>(initial);
  return (
    <RangeToggle
      options={FILED_RANGES}
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    />
  );
}

describe("RangeToggle", () => {
  it("is a radiogroup named Time range, with the selected window checked", () => {
    render(<Harness />);

    expect(screen.getByRole("radiogroup", { name: "Time range" })).toBeTruthy();
    const radios = screen.getAllByRole("radio");
    expect(radios.map((radio) => radio.textContent)).toEqual([
      "7D",
      "30D",
      "90D",
      "All",
    ]);
    expect(screen.getByRole("radio", { name: "30D" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("radio", { name: "7D" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("shows the selected option with its fill, weight and shadow, not colour alone", () => {
    render(<Harness />);

    const selected = screen.getByRole("radio", { name: "30D" });
    expect(selected.className).toContain("bg-ggc-surface");
    expect(selected.className).toContain("font-bold");
    expect(selected.className).toContain("shadow-ggc-selected");
    const other = screen.getByRole("radio", { name: "7D" });
    expect(other.className).toContain("text-ggc-ink-muted");
    expect(other.className).toContain("font-medium");
    expect(other.className).not.toContain("shadow-ggc-selected");
  });

  it("makes each option 30px, so the whole control is 36px like the box beside it", () => {
    render(<Harness />);
    for (const option of screen.getAllByRole("radio")) {
      expect(option.className).toContain("h-[30px]");
    }
  });

  it("a click selects a window", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await user.click(screen.getByRole("radio", { name: "90D" }));

    expect(onChange).toHaveBeenCalledWith("90D");
    expect(screen.getByRole("radio", { name: "90D" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("clicking the selected window does not call onChange again", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await user.click(screen.getByRole("radio", { name: "30D" }));

    expect(onChange).not.toHaveBeenCalled();
  });

  it("has one tab stop, on the selected window", async () => {
    const user = userEvent.setup();
    render(
      <>
        <Harness />
        <button type="button">After</button>
      </>,
    );

    await user.tab();
    expect(screen.getByRole("radio", { name: "30D" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "After" })).toHaveFocus();
  });

  it("the arrow keys move and select, wrapping at the ends; Home and End jump", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await user.tab();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "90D" })).toHaveFocus();
    expect(screen.getByRole("radio", { name: "90D" })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(screen.getByRole("radio", { name: "7D" })).toHaveFocus();

    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("radio", { name: "All" })).toHaveFocus();

    await user.keyboard("{Home}");
    expect(screen.getByRole("radio", { name: "7D" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await user.keyboard("{End}");
    expect(screen.getByRole("radio", { name: "All" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(onChange).toHaveBeenLastCalledWith("All");
  });

  it("takes the score-history windows and another name", () => {
    render(
      <RangeToggle
        options={SCORE_RANGES}
        value="6M"
        onChange={() => {}}
        label="Score history range"
      />,
    );

    expect(
      screen.getByRole("radiogroup", { name: "Score history range" }),
    ).toBeTruthy();
    expect(screen.getByRole("radio", { name: "6M" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("each option carries the shared focus outline and the 44px minimum width", () => {
    render(<Harness />);

    const option = screen.getByRole("radio", { name: "7D" });
    expect(option.className).toContain("focus-visible:outline-2");
    expect(option.className).toContain("min-w-11");
  });

  it("wraps its options to a second row on a narrow screen and never scrolls sideways", () => {
    // Founder, 4 Nov 2026 (#4350): sideways scrolling risks the WCAG 2.2
    // Reflow rule, and page 10's six periods (389px) were clipped at 320px.
    render(<Windows options={PAGE_10_PERIODS} />);

    const group = screen.getByRole("radiogroup", { name: "Period" });
    // Sized to its options while they fit; never wider than its column,
    // where the options that do not fit move to a second row.
    expect(group).toHaveClass("inline-flex", "flex-wrap", "max-w-full");
    expect(group.className).not.toMatch(/overflow-|flex-nowrap|shrink-0/);
    // An option moves whole: its words never break inside its 30px box.
    for (const option of within(group).getAllByRole("radio")) {
      expect(option).toHaveClass("h-[30px]", "whitespace-nowrap");
    }
  });

  it.each([
    ["five, as page 15 draws them", PAGE_15_PERIODS],
    ["six, as page 10 draws them", PAGE_10_PERIODS],
  ])(
    "takes %s: one named group, one tab stop, and the keys reach every window",
    async (_count, options) => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      render(
        <>
          <Windows options={options} onChange={onChange} />
          <button type="button">After</button>
        </>,
      );

      const group = screen.getByRole("radiogroup", { name: "Period" });
      expect(
        within(group)
          .getAllByRole("radio")
          .map((radio) => radio.textContent),
      ).toEqual([...options]);

      const first = options[0];
      const last = options[options.length - 1];
      await user.tab();
      expect(screen.getByRole("radio", { name: first })).toHaveFocus();

      await user.keyboard("{End}");
      const lastRadio = screen.getByRole("radio", { name: last });
      expect(lastRadio).toHaveFocus();
      expect(lastRadio).toHaveAttribute("aria-checked", "true");
      expect(lastRadio).toHaveClass(
        "bg-ggc-surface",
        "font-bold",
        "shadow-ggc-selected",
      );
      expect(onChange).toHaveBeenLastCalledWith(last);

      // From the last window, wherever its row is, the next key goes back
      // to the first.
      await user.keyboard("{ArrowRight}");
      expect(screen.getByRole("radio", { name: first })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await user.keyboard("{ArrowUp}");
      expect(lastRadio).toHaveAttribute("aria-checked", "true");

      await user.tab();
      expect(screen.getByRole("button", { name: "After" })).toHaveFocus();
    },
  );
});

/** Page 10 (Executive overview, #4274) draws six periods. */
const PAGE_10_PERIODS = [
  "7D",
  "30D",
  "90D",
  "All",
  "This month",
  "Last month",
] as const;
/** Page 15 draws five. */
const PAGE_15_PERIODS = [
  "7D",
  "30D",
  "90D",
  "This month",
  "Last month",
] as const;

function Windows({
  options,
  onChange,
}: {
  options: readonly string[];
  onChange?: (value: string) => void;
}) {
  const [value, setValue] = useState(options[0]);
  return (
    <RangeToggle
      options={options}
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
      label="Period"
    />
  );
}
