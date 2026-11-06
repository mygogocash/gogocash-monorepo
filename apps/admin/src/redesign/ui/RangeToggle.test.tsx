// @vitest-environment happy-dom
/**
 * The RangeToggle card as a radiogroup: one selected window, one tab stop, and
 * the arrow keys, Home and End to move and select. Up to six windows, wrapped
 * to a second row on a narrow screen, never scrolled sideways.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import RangeToggle, {
  checkCustomRange,
  CUSTOM_RANGE_WORDS,
  FILED_RANGES,
  MONTH_PERIODS,
  monthPeriodDays,
  periodDaysWords,
  SCORE_RANGES,
  type FiledRange,
  type PeriodDays,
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
    // where the options that do not fit move to a second row, 2px below.
    // The exact set: happy-dom draws no layout, so any added class that
    // undoes the wrap (min-w-max, flex-row-reverse, gap-x only, overflow)
    // must turn this red.
    expect(tokens(group)).toEqual(
      [
        "rounded-ggc-md",
        "border-ggc-line",
        "bg-ggc-subtle",
        "inline-flex",
        "max-w-full",
        "flex-wrap",
        "gap-0.5",
        "border",
        "p-0.5",
      ].sort(),
    );
    // An option moves whole: its words never break, and never clip, inside
    // its 30px box.
    const OPTION = [
      "rounded-ggc-sm",
      "font-ggc",
      "text-ggc-body",
      "h-[30px]",
      "min-w-11",
      "border-0",
      "px-2.5",
      "whitespace-nowrap",
      "focus-visible:outline-2",
      "focus-visible:outline-offset-2",
      "focus-visible:outline-ggc-focus",
    ];
    // The first window is selected; the selected look adds its own four.
    expect(tokens(screen.getByRole("radio", { name: "7D" }))).toEqual(
      [
        ...OPTION,
        "bg-ggc-surface",
        "text-ggc-ink",
        "shadow-ggc-selected",
        "font-bold",
      ].sort(),
    );
    for (const name of PAGE_10_PERIODS.slice(1)) {
      expect(tokens(screen.getByRole("radio", { name }))).toEqual(
        [
          ...OPTION,
          "text-ggc-ink-muted",
          "bg-transparent",
          "font-medium",
        ].sort(),
      );
    }
  });

  it("the arrow keys, Home and End take the key from the page, so it never scrolls; Tab still leaves", () => {
    render(<Windows options={PAGE_10_PERIODS} />);
    const option = screen.getByRole("radio", { name: "7D" });

    // fireEvent returns false when the handler called preventDefault.
    for (const key of [
      "ArrowDown",
      "ArrowUp",
      "ArrowRight",
      "ArrowLeft",
      "Home",
      "End",
    ]) {
      expect(fireEvent.keyDown(option, { key })).toBe(false);
    }
    expect(fireEvent.keyDown(option, { key: "Tab" })).toBe(true);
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

describe("RangeToggle periods: This month and Last month are Bangkok months", () => {
  // Run in UTC, Asia/Bangkok and America/Los_Angeles: every row must give
  // the same Bangkok days on every viewer clock.
  it("names the two calendar months pages 10 and 15 draw, in their order", () => {
    expect(MONTH_PERIODS).toEqual(["This month", "Last month"]);
  });

  it.each([
    [
      "the middle of a month",
      "2026-11-06T05:00:00.000Z",
      { from: "2026-11-01", to: "2026-11-06" },
      { from: "2026-10-01", to: "2026-10-31" },
    ],
    [
      "00:00 on 1 Nov in Bangkok, still 31 Oct in UTC and Los Angeles",
      "2026-10-31T17:00:00.000Z",
      { from: "2026-11-01", to: "2026-11-01" },
      { from: "2026-10-01", to: "2026-10-31" },
    ],
    [
      "23:59:59.999 on 31 Oct in Bangkok, the month's last instant",
      "2026-10-31T16:59:59.999Z",
      { from: "2026-10-01", to: "2026-10-31" },
      { from: "2026-09-01", to: "2026-09-30" },
    ],
    [
      "07:00 on 1 Oct in Bangkok, 00:00 in UTC",
      "2026-10-01T00:00:00.000Z",
      { from: "2026-10-01", to: "2026-10-01" },
      { from: "2026-09-01", to: "2026-09-30" },
    ],
    [
      "a December day, after a 30-day month",
      "2026-12-10T10:00:00.000Z",
      { from: "2026-12-01", to: "2026-12-10" },
      { from: "2026-11-01", to: "2026-11-30" },
    ],
    [
      "the first Bangkok minute of a year",
      "2026-12-31T17:00:00.000Z",
      { from: "2027-01-01", to: "2027-01-01" },
      { from: "2026-12-01", to: "2026-12-31" },
    ],
    [
      "March in a leap year",
      "2028-03-15T03:00:00.000Z",
      { from: "2028-03-01", to: "2028-03-15" },
      { from: "2028-02-01", to: "2028-02-29" },
    ],
    [
      "March in a common year",
      "2027-03-01T00:00:00.000Z",
      { from: "2027-03-01", to: "2027-03-01" },
      { from: "2027-02-01", to: "2027-02-28" },
    ],
  ])(
    "at %s: This month and Last month",
    (_when, instant, thisMonth, lastMonth) => {
      const now = new Date(instant);
      expect(monthPeriodDays("This month", now)).toEqual(thisMonth);
      expect(monthPeriodDays("Last month", now)).toEqual(lastMonth);
      // An epoch number reads the same as its Date.
      expect(monthPeriodDays("This month", now.getTime())).toEqual(thisMonth);
    },
  );

  it("gives no days for an unreadable clock, never NaN days", () => {
    expect(monthPeriodDays("This month", new Date(Number.NaN))).toBeNull();
    expect(monthPeriodDays("Last month", Number.NaN)).toBeNull();
  });

  it("says a range's days in the kit's dd/mm/yyyy, a one-day range once", () => {
    expect(periodDaysWords({ from: "2026-10-01", to: "2026-10-15" })).toBe(
      "01/10/2026 to 15/10/2026",
    );
    expect(periodDaysWords({ from: "2026-11-01", to: "2026-11-01" })).toBe(
      "01/11/2026",
    );
  });
});

describe("RangeToggle custom range: two Bangkok days, the first not after the last", () => {
  it.each([
    ["a range inside one month", "2026-10-01", "2026-10-15"],
    ["one day", "2026-10-15", "2026-10-15"],
    ["a range across a year", "2026-12-31", "2027-01-01"],
    ["29 February in a leap year", "2028-02-29", "2028-03-01"],
  ])("takes %s", (_what, from, to) => {
    expect(checkCustomRange(from, to)).toEqual({ days: { from, to } });
  });

  it.each([
    [
      "an end day before the start day",
      "2026-10-15",
      "2026-10-01",
      "endBeforeStart",
      "to",
    ],
    [
      "an end day a year before the start",
      "2027-01-01",
      "2026-12-31",
      "endBeforeStart",
      "to",
    ],
    ["no start day", "", "2026-10-01", "bothDays", "from"],
    ["no end day", "2026-10-01", "", "bothDays", "to"],
    [
      "a start day that does not exist",
      "2026-02-30",
      "2026-03-01",
      "realDay",
      "from",
    ],
    [
      "an end day that does not exist",
      "2026-02-01",
      "2027-02-29",
      "realDay",
      "to",
    ],
    ["a day that is not a date", "2026-10-01", "15/10/2026", "realDay", "to"],
  ] as const)(
    "refuses %s, in words, at the box to fix",
    (_what, from, to, words, field) => {
      expect(checkCustomRange(from, to)).toEqual({
        problem: CUSTOM_RANGE_WORDS[words],
        field,
      });
    },
  );

  it("refuses in the guide's period words", () => {
    expect(CUSTOM_RANGE_WORDS).toEqual({
      bothDays: "A custom range needs both dates.",
      realDay: "Choose a date that exists.",
      endBeforeStart: "The period cannot end before it starts.",
    });
  });
});

describe("RangeToggle with a custom range", () => {
  it("without `custom` draws no Custom range button, only the windows", () => {
    render(<Harness />);
    expect(screen.queryByRole("button", { name: /custom range/i })).toBeNull();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("draws a 36px Custom range button after the windows, outside the group, closed", () => {
    render(<CustomHarness />);

    const group = screen.getByRole("radiogroup", { name: "Period" });
    const button = screen.getByRole("button", { name: "Custom range" });
    expect(group.contains(button)).toBe(false);
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button.className).toContain("h-9");
    expect(screen.queryByRole("group", { name: "Custom range" })).toBeNull();
    // The windows keep their own look and size.
    expect(screen.getByRole("radio", { name: "30D" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("opens From and To day boxes with focus on From; Escape closes it and focus returns to the button", async () => {
    const user = userEvent.setup();
    render(<CustomHarness />);

    const button = screen.getByRole("button", { name: "Custom range" });
    await user.click(button);

    const box = screen.getByRole("group", { name: "Custom range" });
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(button).toHaveAttribute("aria-controls", box.id);
    const from = within(box).getByLabelText("From");
    const to = within(box).getByLabelText("To");
    expect(from).toHaveAttribute("type", "date");
    expect(to).toHaveAttribute("type", "date");
    expect(from.className).toContain("h-9");
    expect(to.className).toContain("h-9");
    expect(
      within(box).getByRole("button", { name: "Apply" }).className,
    ).toContain("h-9");
    expect(
      within(box).getByRole("button", { name: "Cancel" }).className,
    ).toContain("h-9");
    expect(from).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("group", { name: "Custom range" })).toBeNull();
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute("aria-expanded", "false");
  });

  it("refuses an end day before the start day, in words, and applies nothing", async () => {
    const user = userEvent.setup();
    const onCustom = vi.fn();
    const onWindow = vi.fn();
    render(<CustomHarness onCustom={onCustom} onWindow={onWindow} />);

    await user.click(screen.getByRole("button", { name: "Custom range" }));
    setDay("From", "2026-10-15");
    setDay("To", "2026-10-01");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "The period cannot end before it starts.",
    );
    expect(onCustom).not.toHaveBeenCalled();
    expect(onWindow).not.toHaveBeenCalled();
    // Still open, the box to fix marked and focused; the window in use stays.
    expect(screen.getByRole("group", { name: "Custom range" })).toBeTruthy();
    expect(screen.getByLabelText("To")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("From")).not.toHaveAttribute("aria-invalid");
    expect(screen.getByLabelText("To")).toHaveFocus();
    expect(screen.getByRole("radio", { name: "30D" })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    // Fixing the day takes the refusal away.
    setDay("To", "2026-10-20");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("refuses a range with a day missing, at the empty box", async () => {
    const user = userEvent.setup();
    const onCustom = vi.fn();
    render(<CustomHarness onCustom={onCustom} />);

    await user.click(screen.getByRole("button", { name: "Custom range" }));
    setDay("To", "2026-10-15");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "A custom range needs both dates.",
    );
    expect(screen.getByLabelText("From")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(screen.getByLabelText("From")).toHaveFocus();
    expect(onCustom).not.toHaveBeenCalled();
  });

  it("applies a range once, closes, returns focus, names the days, and no window reads as picked", async () => {
    const user = userEvent.setup();
    const onCustom = vi.fn();
    render(<CustomHarness onCustom={onCustom} />);

    await user.click(screen.getByRole("button", { name: "Custom range" }));
    setDay("From", "2026-10-01");
    setDay("To", "2026-10-15");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(onCustom).toHaveBeenCalledTimes(1);
    expect(onCustom).toHaveBeenCalledWith({
      from: "2026-10-01",
      to: "2026-10-15",
    });
    expect(screen.queryByRole("group", { name: "Custom range" })).toBeNull();
    const button = screen.getByRole("button", {
      name: "Custom range, 01/10/2026 to 15/10/2026",
    });
    expect(button).toHaveFocus();
    expect(button).toHaveTextContent("01/10/2026 to 15/10/2026");
    for (const radio of screen.getAllByRole("radio")) {
      expect(radio).toHaveAttribute("aria-checked", "false");
    }
    // The group keeps one tab stop, on the first window.
    expect(screen.getByRole("radio", { name: "7D" })).toHaveAttribute(
      "tabindex",
      "0",
    );
  });

  it("while a custom range is in use, picking a window (even the page's last one) tells the page", async () => {
    const user = userEvent.setup();
    const onWindow = vi.fn();
    render(
      <CustomHarness initialDays={OCTOBER_FIRST_HALF} onWindow={onWindow} />,
    );

    for (const radio of screen.getAllByRole("radio")) {
      expect(radio).toHaveAttribute("aria-checked", "false");
    }
    await user.click(screen.getByRole("radio", { name: "30D" }));

    expect(onWindow).toHaveBeenCalledWith("30D");
    expect(screen.getByRole("radio", { name: "30D" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("button", { name: "Custom range" })).toBeTruthy();
  });

  it("opens on the range in use; Cancel keeps it and drops the draft", async () => {
    const user = userEvent.setup();
    const onCustom = vi.fn();
    render(
      <CustomHarness initialDays={OCTOBER_FIRST_HALF} onCustom={onCustom} />,
    );

    const button = screen.getByRole("button", {
      name: "Custom range, 01/10/2026 to 15/10/2026",
    });
    await user.click(button);
    expect(screen.getByLabelText("From")).toHaveValue("2026-10-01");
    expect(screen.getByLabelText("To")).toHaveValue("2026-10-15");

    setDay("From", "2026-09-01");
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onCustom).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: "Custom range" })).toBeNull();
    expect(button).toHaveFocus();
    await user.click(button);
    expect(screen.getByLabelText("From")).toHaveValue("2026-10-01");
  });

  it("the button closes what it opened", async () => {
    const user = userEvent.setup();
    render(<CustomHarness />);

    const button = screen.getByRole("button", { name: "Custom range" });
    await user.click(button);
    await user.click(button);

    expect(screen.queryByRole("group", { name: "Custom range" })).toBeNull();
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveFocus();
  });
});

const OCTOBER_FIRST_HALF: PeriodDays = { from: "2026-10-01", to: "2026-10-15" };

/** Types a day into a date box, as the browser's date picker sends it. */
function setDay(label: "From" | "To", day: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value: day } });
}

/** Page 15's five windows plus a custom range, as a page would hold them. */
function CustomHarness({
  initialDays = null,
  onWindow,
  onCustom,
}: {
  initialDays?: PeriodDays | null;
  onWindow?: (value: string) => void;
  onCustom?: (days: PeriodDays) => void;
}) {
  const [value, setValue] = useState<string>("30D");
  const [days, setDays] = useState<PeriodDays | null>(initialDays);
  return (
    <RangeToggle
      options={PAGE_15_PERIODS}
      value={value}
      label="Period"
      onChange={(next) => {
        setValue(next);
        setDays(null);
        onWindow?.(next);
      }}
      custom={{
        value: days,
        onChange: (next) => {
          setDays(next);
          onCustom?.(next);
        },
      }}
    />
  );
}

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

/** An element's classes as a sorted list, to compare as an exact set. */
function tokens(element: HTMLElement): string[] {
  return element.className.split(/\s+/).filter(Boolean).sort();
}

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
