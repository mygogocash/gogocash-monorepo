// @vitest-environment happy-dom
/**
 * The RangeToggle card as a radiogroup: one selected window, one tab stop, and
 * the arrow keys, Home and End to move and select. Up to six windows: from
 * 768px up wrapped to a second row, never scrolled sideways; below 768px one
 * row that scrolls inside its own box, with the checked window kept in view
 * (#5707).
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
  CUSTOM_RANGE_FLOOR,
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

  it("wraps its options to a second row from 768px up, and is one scrolling row below it", () => {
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
        // Below 768px only (#5707, ux-audit item 23): one row that scrolls
        // inside its own box, a thin scrollbar, and a fade only on an end
        // that hides more. The card overrides the 4 Nov rule on phones; see
        // phoneTop.test.tsx and phoneStrip.test.tsx.
        "max-md:flex-nowrap",
        "max-md:overflow-x-auto",
        "max-md:[scrollbar-width:thin]",
        "max-md:data-[edges=end]:[mask-image:linear-gradient(to_right,black_calc(100%-20px),transparent)]",
        "max-md:data-[edges=start]:[mask-image:linear-gradient(to_left,black_calc(100%-20px),transparent)]",
        "max-md:data-[edges=both]:[mask-image:linear-gradient(to_right,transparent,black_20px,black_calc(100%-20px),transparent)]",
      ].sort(),
    );
    // Below 768px the track sits in a box whose least width is 0 (one
    // minmax(0,1fr) column), so the track never sets its parent's least
    // width and scrolls inside whatever column holds it (review round 1,
    // M1: Product access's toggle hung 25px out of its card at 390). From
    // 768px the box is `contents`, so the track lays out as before.
    expect(tokens(group.parentElement as HTMLElement)).toEqual(
      ["contents", "max-md:inline-grid", "max-md:grid-cols-1"].sort(),
    );
    // An option moves whole: its words never break, and never clip, inside
    // its 30px box.
    const OPTION = [
      "rounded-ggc-sm",
      "font-ggc",
      "text-ggc-body",
      "h-[30px]",
      "min-w-11",
      "shrink-0",
      "border-0",
      "px-2.5",
      "whitespace-nowrap",
      "focus-visible:outline-2",
      "focus-visible:outline-offset-2",
      "focus-visible:outline-ggc-focus",
      // Below 768px the ring sits inside the option: the scrolling track
      // clips its content at the top and bottom (review round 1, M2).
      "max-md:focus-visible:-outline-offset-2",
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
    // Days some viewer calendars skip are still Bangkok days (run in
    // Pacific/Apia and Pacific/Kiritimati too).
    ["30 Dec 2011, a day Apia's clock skipped", "2011-12-30", "2011-12-30"],
    ["the floor itself, 01/01/2000", "2000-01-01", "2000-01-01"],
    ["a day far ahead: no future cap", "2026-10-01", "2999-12-31"],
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
    // Strict text, never trimmed: the API's custom:<from>:<to> reads a
    // padded day as its 30-day default.
    [
      "a start day with a space before it",
      " 2026-10-15",
      "2026-10-01",
      "realDay",
      "from",
    ],
    [
      "a start day with a space after it",
      "2026-10-15 ",
      "2026-10-15",
      "realDay",
      "from",
    ],
    [
      "an end day with a space before it",
      "2026-10-01",
      " 2026-10-15",
      "realDay",
      "to",
    ],
    ["a year under 100", "0099-01-01", "2026-10-15", "realDay", "from"],
    ["a five-digit year", "2026-01-01", "20260-01-01", "realDay", "to"],
  ] as const)(
    "refuses %s, in words, at the box to fix",
    (_what, from, to, words, field) => {
      expect(checkCustomRange(from, to)).toEqual({
        problem: CUSTOM_RANGE_WORDS[words],
        field,
      });
    },
  );

  it.each([
    [
      "a start box the browser could not read",
      "",
      "2026-10-15",
      { from: true },
      "from",
    ],
    [
      "an end box the browser could not read",
      "2026-10-01",
      "",
      { to: true },
      "to",
    ],
    [
      "both boxes, at the start box first",
      "",
      "",
      { from: true, to: true },
      "from",
    ],
  ] as const)(
    "refuses %s (half typed, or a day that does not exist) as no such date, not as a missing one",
    (_what, from, to, bad, field) => {
      expect(checkCustomRange(from, to, bad)).toEqual({
        problem: CUSTOM_RANGE_WORDS.realDay,
        field,
      });
    },
  );

  it.each([
    // A three-digit year typed as 15/10/202 reaches the box as 0202-10-15.
    [
      "a three-digit year slip in the start day",
      "0202-10-15",
      "2026-10-20",
      "from",
    ],
    [
      "a three-digit year slip in the end day",
      "2026-10-01",
      "0202-10-20",
      "to",
    ],
    ["the day before the floor", "1999-12-31", "2026-10-20", "from"],
    // Kiritimati's clock skipped 31/12/1994: judged by the floor, never by
    // the viewer's calendar (run in Pacific/Kiritimati too).
    [
      "31 Dec 1994, a day Kiritimati's clock skipped",
      "1994-12-31",
      "1994-12-31",
      "from",
    ],
  ] as const)(
    "refuses %s as before the floor, at that box",
    (_what, from, to, field) => {
      expect(checkCustomRange(from, to)).toEqual({
        problem: CUSTOM_RANGE_WORDS.beforeFloor,
        field,
      });
    },
  );

  it("starts the floor at 01/01/2000, before any GoGoCash numbers", () => {
    expect(CUSTOM_RANGE_FLOOR).toBe("2000-01-01");
  });

  it("refuses in the guide's period words", () => {
    expect(CUSTOM_RANGE_WORDS).toEqual({
      bothDays: "A custom range needs both dates.",
      realDay: "Choose a date that exists.",
      beforeFloor: "Choose a date on or after 01/01/2000.",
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
    // A closed button names no box: aria-controls never points at nothing.
    expect(button).not.toHaveAttribute("aria-controls");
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
    expect(button).not.toHaveAttribute("aria-controls");
  });

  it("Tab moves from From to To, then Apply and Cancel, and the boxes stay open: only Escape closes them", async () => {
    const user = userEvent.setup();
    render(<CustomHarness />);

    await user.click(screen.getByRole("button", { name: "Custom range" }));
    expect(screen.getByLabelText("From")).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(screen.getByRole("group", { name: "Custom range" })).toBeTruthy();
    await user.tab();
    expect(screen.getByLabelText("To")).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Apply" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(screen.getByRole("group", { name: "Custom range" })).toBeTruthy();
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    expect(screen.getByLabelText("To")).toHaveFocus();
    expect(screen.getByRole("group", { name: "Custom range" })).toBeTruthy();
  });

  it("Escape on the Custom range button closes the open boxes too", async () => {
    const user = userEvent.setup();
    render(<CustomHarness />);

    const button = screen.getByRole("button", { name: "Custom range" });
    await user.click(button);
    await user.tab({ shift: true });
    expect(button).toHaveFocus();
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("group", { name: "Custom range" })).toBeNull();
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveFocus();
  });

  it("Enter in a day box applies the range", async () => {
    const user = userEvent.setup();
    const onCustom = vi.fn();
    render(<CustomHarness onCustom={onCustom} />);

    await user.click(screen.getByRole("button", { name: "Custom range" }));
    setDay("From", "2026-10-01");
    setDay("To", "2026-10-15");
    await user.click(screen.getByLabelText("To"));
    await user.keyboard("{Enter}");

    expect(onCustom).toHaveBeenCalledTimes(1);
    expect(onCustom).toHaveBeenCalledWith(OCTOBER_FIRST_HALF);
    expect(screen.queryByRole("group", { name: "Custom range" })).toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Custom range, 01/10/2026 to 15/10/2026",
      }),
    ).toHaveFocus();
  });

  it("Enter on a refused range refuses, as Apply does", async () => {
    const user = userEvent.setup();
    const onCustom = vi.fn();
    render(<CustomHarness onCustom={onCustom} />);

    await user.click(screen.getByRole("button", { name: "Custom range" }));
    setDay("From", "2026-10-15");
    setDay("To", "2026-10-01");
    await user.click(screen.getByLabelText("To"));
    await user.keyboard("{Enter}");

    expect(onCustom).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The period cannot end before it starts.",
    );
  });

  it("picking a window while the boxes are open closes them and drops the draft", async () => {
    const user = userEvent.setup();
    const onWindow = vi.fn();
    const onCustom = vi.fn();
    render(<CustomHarness onWindow={onWindow} onCustom={onCustom} />);

    const button = screen.getByRole("button", { name: "Custom range" });
    await user.click(button);
    setDay("From", "2026-10-01");
    await user.click(screen.getByRole("radio", { name: "7D" }));

    expect(onWindow).toHaveBeenCalledWith("7D");
    expect(onCustom).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: "Custom range" })).toBeNull();
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("radio", { name: "7D" })).toHaveFocus();
    await user.click(button);
    expect(screen.getByLabelText("From")).toHaveValue("");
  });

  it("picking the window already picked still closes the open boxes", async () => {
    const user = userEvent.setup();
    const onWindow = vi.fn();
    render(<CustomHarness onWindow={onWindow} />);

    await user.click(screen.getByRole("button", { name: "Custom range" }));
    await user.click(screen.getByRole("radio", { name: "30D" }));

    expect(onWindow).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: "Custom range" })).toBeNull();
  });

  it("a box the browser could not read (half typed, or 31/02) is refused as no such date, at that box", async () => {
    const user = userEvent.setup();
    const onCustom = vi.fn();
    render(<CustomHarness onCustom={onCustom} />);

    await user.click(screen.getByRole("button", { name: "Custom range" }));
    setDay("To", "2026-10-15");
    // Chrome keeps the typed digits on screen, reports the value as "" and
    // sets validity.badInput, and fires no input event, so only Apply sees it.
    const from = screen.getByLabelText("From");
    Object.defineProperty(from, "validity", {
      configurable: true,
      value: { badInput: true },
    });
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Choose a date that exists.",
    );
    expect(from).toHaveAttribute("aria-invalid", "true");
    expect(from).toHaveAccessibleDescription("Choose a date that exists.");
    expect(from).toHaveFocus();
    expect(onCustom).not.toHaveBeenCalled();
  });

  it("an end box the browser could not read is refused as no such date, at To", async () => {
    const user = userEvent.setup();
    const onCustom = vi.fn();
    render(<CustomHarness onCustom={onCustom} />);

    await user.click(screen.getByRole("button", { name: "Custom range" }));
    setDay("From", "2026-10-01");
    const to = screen.getByLabelText("To");
    Object.defineProperty(to, "validity", {
      configurable: true,
      value: { badInput: true },
    });
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Choose a date that exists.",
    );
    expect(to).toHaveAttribute("aria-invalid", "true");
    expect(to).toHaveAccessibleDescription("Choose a date that exists.");
    expect(screen.getByLabelText("From")).toHaveAccessibleDescription("");
    expect(to).toHaveFocus();
    expect(onCustom).not.toHaveBeenCalled();
  });

  it("Enter on Cancel cancels and Enter on Apply applies: a button keeps its own action", async () => {
    const user = userEvent.setup();
    const onCustom = vi.fn();
    render(<CustomHarness onCustom={onCustom} />);

    const button = screen.getByRole("button", { name: "Custom range" });
    await user.click(button);
    setDay("From", "2026-10-01");
    setDay("To", "2026-10-15");
    screen.getByRole("button", { name: "Cancel" }).focus();
    await user.keyboard("{Enter}");

    expect(onCustom).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: "Custom range" })).toBeNull();
    expect(button).toHaveFocus();

    await user.click(button);
    setDay("From", "2026-10-01");
    setDay("To", "2026-10-15");
    screen.getByRole("button", { name: "Apply" }).focus();
    await user.keyboard("{Enter}");

    expect(onCustom).toHaveBeenCalledTimes(1);
    expect(onCustom).toHaveBeenCalledWith(OCTOBER_FIRST_HALF);
    expect(screen.queryByRole("group", { name: "Custom range" })).toBeNull();
  });

  it("a three-digit year slip (15/10/202, then Enter) is refused at its box, not applied as year 0202", async () => {
    const user = userEvent.setup();
    const onCustom = vi.fn();
    render(<CustomHarness onCustom={onCustom} />);

    await user.click(screen.getByRole("button", { name: "Custom range" }));
    // Chrome reports the three typed year digits as a whole day.
    setDay("From", "0202-10-15");
    setDay("To", "2026-10-20");
    await user.click(screen.getByLabelText("To"));
    await user.keyboard("{Enter}");

    expect(onCustom).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Choose a date on or after 01/01/2000.",
    );
    expect(screen.getByLabelText("From")).toHaveAccessibleDescription(
      "Choose a date on or after 01/01/2000.",
    );
    expect(screen.getByLabelText("From")).toHaveFocus();
  });

  it("the boxes offer no day before 01/01/2000, and To none before From; no future cap", () => {
    render(<CustomHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Custom range" }));

    expect(screen.getByLabelText("From")).toHaveAttribute("min", "2000-01-01");
    expect(screen.getByLabelText("To")).toHaveAttribute("min", "2000-01-01");
    setDay("From", "2026-10-15");
    expect(screen.getByLabelText("To")).toHaveAttribute("min", "2026-10-15");
    // A From before the floor never lowers To's floor.
    setDay("From", "0202-10-15");
    expect(screen.getByLabelText("To")).toHaveAttribute("min", "2000-01-01");
    // No future cap: the API takes any later day.
    expect(screen.getByLabelText("From")).not.toHaveAttribute("max");
    expect(screen.getByLabelText("To")).not.toHaveAttribute("max");
  });

  it("refuses an end day before the start day, in words, and applies nothing", async () => {
    const user = userEvent.setup();
    const onCustom = vi.fn();
    const onWindow = vi.fn();
    render(<CustomHarness onCustom={onCustom} onWindow={onWindow} />);

    await user.click(screen.getByRole("button", { name: "Custom range" }));
    setDay("From", "2026-10-15");
    setDay("To", "2026-10-01");
    const focus = recordFocus();
    await user.click(screen.getByRole("button", { name: "Apply" }));
    focus.stop();

    expect(screen.getByRole("alert")).toHaveTextContent(
      "The period cannot end before it starts.",
    );
    // The refusal is tied to the box to fix, and only to it.
    expect(screen.getByLabelText("To")).toHaveAccessibleDescription(
      "The period cannot end before it starts.",
    );
    expect(screen.getByLabelText("From")).toHaveAccessibleDescription("");
    // Focus lands on To once it is marked: a screen reader reads it invalid.
    const landed = focus.seen.at(-1);
    expect(landed?.element).toBe(screen.getByLabelText("To"));
    expect(landed?.invalid).toBe("true");
    expect(landed?.describedBy).toBe(screen.getByRole("alert").id);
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
    expect(screen.getByLabelText("From")).toHaveAccessibleDescription(
      "A custom range needs both dates.",
    );
    expect(screen.getByLabelText("To")).toHaveAccessibleDescription("");
    expect(onCustom).not.toHaveBeenCalled();

    // Fixing From takes the refusal away.
    setDay("From", "2026-10-01");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("From")).not.toHaveAttribute("aria-invalid");
  });

  it("applies a range once, closes, returns focus, names the days, and no window reads as picked", async () => {
    const user = userEvent.setup();
    const onCustom = vi.fn();
    render(<CustomHarness onCustom={onCustom} />);

    await user.click(screen.getByRole("button", { name: "Custom range" }));
    setDay("From", "2026-10-01");
    setDay("To", "2026-10-15");
    const focus = recordFocus();
    await user.click(screen.getByRole("button", { name: "Apply" }));
    focus.stop();

    // Focus lands on the button once it names the days and says it is
    // closed, so a screen reader reads the applied range.
    const landed = focus.seen.at(-1);
    expect(landed?.label).toBe("Custom range, 01/10/2026 to 15/10/2026");
    expect(landed?.expanded).toBe("false");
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

/** What each element said about itself at the moment it took focus. */
function recordFocus() {
  const seen: {
    element: Element;
    label: string | null;
    expanded: string | null;
    invalid: string | null;
    describedBy: string | null;
  }[] = [];
  function onFocusIn(event: FocusEvent) {
    const element = event.target as Element;
    seen.push({
      element,
      label: element.getAttribute("aria-label"),
      expanded: element.getAttribute("aria-expanded"),
      invalid: element.getAttribute("aria-invalid"),
      describedBy: element.getAttribute("aria-describedby"),
    });
  }
  document.addEventListener("focusin", onFocusIn);
  return {
    seen,
    stop: () => document.removeEventListener("focusin", onFocusIn),
  };
}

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
  initial = options[0],
  onChange,
}: {
  options: readonly string[];
  initial?: string;
  onChange?: (value: string) => void;
}) {
  const [value, setValue] = useState(initial);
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

/** Each option is 60px wide, 2px apart, after the track's 3px of border and padding. */
const OPTION_STEP = 62;

function rect(left: number, width: number): DOMRect {
  return {
    left,
    right: left + width,
    x: left,
    width,
    top: 0,
    y: 0,
    bottom: 30,
    height: 30,
    toJSON: () => ({}),
  } as DOMRect;
}

/**
 * happy-dom draws no layout, so this lays every radiogroup out as a phone
 * would: the track shows `visible` px from x = 0, and its options sit in one
 * row that moves with the track's `scrollLeft`. Returns the undo.
 */
function layOutTracks(visible: number): () => void {
  const proto = HTMLElement.prototype;
  const names = [
    "clientWidth",
    "scrollWidth",
    "scrollLeft",
    "getBoundingClientRect",
  ] as const;
  const saved = names.map(
    (name) => [name, Object.getOwnPropertyDescriptor(proto, name)] as const,
  );
  const scrolls = new WeakMap<HTMLElement, number>();
  const isTrack = (el: HTMLElement) => el.getAttribute("role") === "radiogroup";
  const content = (track: HTMLElement) =>
    3 + track.children.length * OPTION_STEP + 1;
  Object.defineProperty(proto, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return isTrack(this) ? visible : 0;
    },
  });
  Object.defineProperty(proto, "scrollWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return isTrack(this) ? Math.max(visible, content(this)) : 0;
    },
  });
  Object.defineProperty(proto, "scrollLeft", {
    configurable: true,
    get(this: HTMLElement) {
      return scrolls.get(this) ?? 0;
    },
    set(this: HTMLElement, value: number) {
      scrolls.set(this, value);
    },
  });
  Object.defineProperty(proto, "getBoundingClientRect", {
    configurable: true,
    value(this: HTMLElement) {
      if (isTrack(this)) return rect(0, visible);
      const track = this.parentElement;
      if (this.getAttribute("role") === "radio" && track) {
        const index = Array.from(track.children).indexOf(this);
        return rect(
          3 + index * OPTION_STEP - (scrolls.get(track) ?? 0),
          OPTION_STEP - 2,
        );
      }
      return rect(0, 0);
    },
  });
  return () => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(proto, name, descriptor);
      else delete (proto as unknown as Record<string, unknown>)[name];
    }
  };
}

describe("RangeToggle below 768px: one row that keeps the checked window in view", () => {
  let undo: (() => void) | null = null;
  afterEach(() => {
    cleanup();
    undo?.();
    undo = null;
  });

  function track(): HTMLElement {
    return screen.getByRole("radiogroup", { name: "Period" });
  }

  it("scrolls a checked window past the visible end into view on mount, clear of the fade, by the track's own scroll", () => {
    // Six options are 376px of track; a phone column shows 150 of them.
    undo = layOutTracks(150);
    render(
      <RangeToggle
        options={PAGE_10_PERIODS}
        value="Last month"
        onChange={() => {}}
        label="Period"
      />,
    );
    // Scrolled to its end: the checked option shows whole, and no end fade
    // is left to cover it.
    expect(track().scrollLeft).toBe(376 - 150);
    const option = screen
      .getByRole("radio", { name: "Last month" })
      .getBoundingClientRect();
    expect(option.left).toBeGreaterThanOrEqual(0);
    expect(option.right).toBeLessThanOrEqual(150);
    expect(track()).toHaveAttribute("data-edges", "start");
  });

  it("scrolls the newly checked window clear of the fade when the page changes the value", () => {
    undo = layOutTracks(150);
    const { rerender } = render(
      <RangeToggle
        options={PAGE_10_PERIODS}
        value="7D"
        onChange={() => {}}
        label="Period"
      />,
    );
    expect(track().scrollLeft).toBe(0);
    rerender(
      <RangeToggle
        options={PAGE_10_PERIODS}
        value="90D"
        onChange={() => {}}
        label="Period"
      />,
    );
    // 90D spans 127 to 187; it now ends 20px (the fade) before the edge.
    expect(track().scrollLeft).toBe(187 - 130);
    expect(
      screen.getByRole("radio", { name: "90D" }).getBoundingClientRect().right,
    ).toBe(130);
  });

  /** The window under `x`, or the track where no window is. */
  function under(x: number): HTMLElement {
    return (
      screen.getAllByRole("radio").find((option) => {
        const box = option.getBoundingClientRect();
        return x >= box.left && x < box.right;
      }) ?? track()
    );
  }

  /**
   * A tap or a click at `x` as a browser runs it (review round 2, M1):
   * mousedown on the window under `x` focuses it, then mouseup lands on
   * whatever is under `x` once that focus has run, and the click goes to the
   * nearest box that holds both. A press never matches `:focus-visible`;
   * happy-dom reads it as `:focus`, so the press says so while it focuses.
   */
  function press(x: number) {
    const down = under(x);
    fireEvent.pointerDown(down);
    fireEvent.mouseDown(down);
    const matches = Element.prototype.matches;
    const pointer = vi
      .spyOn(Element.prototype, "matches")
      .mockImplementation(function (this: Element, selector: string) {
        return selector === ":focus-visible"
          ? false
          : matches.call(this, selector);
      });
    try {
      down.focus();
    } finally {
      pointer.mockRestore();
    }
    const up = under(x);
    fireEvent.pointerUp(up);
    fireEvent.mouseUp(up);
    fireEvent.click(up === down ? down : track());
  }

  it("picks a window that shows only in the end fade on the first tap or click, then scrolls it clear", () => {
    undo = layOutTracks(150);
    const onChange = vi.fn();
    render(<Windows options={PAGE_10_PERIODS} onChange={onChange} />);
    // 90D spans 127 to 187; the end fade runs from 130 to the edge at 150.
    expect(under(140)).toBe(screen.getByRole("radio", { name: "90D" }));
    press(140);
    expect(onChange.mock.calls).toEqual([["90D"]]);
    expect(screen.getByRole("radio", { name: "90D" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    // The new value, not the press, scrolls it clear: it ends at 130.
    expect(track().scrollLeft).toBe(187 - 130);
  });

  it("picks a window that shows only in the start fade on the first tap or click, then scrolls it clear", () => {
    undo = layOutTracks(150);
    const onChange = vi.fn();
    render(
      <Windows
        options={PAGE_10_PERIODS}
        initial="Last month"
        onChange={onChange}
      />,
    );
    // Scrolled to its end (226): All spans -37 to 23, the start fade 0 to 20.
    expect(track().scrollLeft).toBe(376 - 150);
    expect(under(10)).toBe(screen.getByRole("radio", { name: "All" }));
    press(10);
    expect(onChange.mock.calls).toEqual([["All"]]);
    expect(screen.getByRole("radio", { name: "All" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    // It now starts 20px (the fade) after the track's start.
    expect(track().scrollLeft).toBe(189 - 20);
  });

  it("scrolls a window that takes keyboard focus clear of the fade, even while the page keeps its value", async () => {
    undo = layOutTracks(150);
    const onChange = vi.fn();
    // Product access asks first and keeps its value until the answer, so
    // the value effect does not move the track: the keyboard focus does.
    render(
      <RangeToggle
        options={PAGE_10_PERIODS}
        value="7D"
        onChange={onChange}
        label="Period"
      />,
    );
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("radio", { name: "7D" }),
    );
    expect(track().scrollLeft).toBe(0);
    await user.keyboard("{End}");
    expect(onChange.mock.calls).toEqual([["Last month"]]);
    expect(document.activeElement).toBe(
      screen.getByRole("radio", { name: "Last month" }),
    );
    // Last month spans 313 to 373: the track scrolls to its end (226).
    expect(track().scrollLeft).toBe(376 - 150);
  });

  it("says which ends hide more options: the end, both, the start, then none once they fit", () => {
    undo = layOutTracks(150);
    render(<Windows options={PAGE_10_PERIODS} />);
    expect(track()).toHaveAttribute("data-edges", "end");
    track().scrollLeft = 100;
    fireEvent.scroll(track());
    expect(track()).toHaveAttribute("data-edges", "both");
    track().scrollLeft = 376 - 150;
    fireEvent.scroll(track());
    expect(track()).toHaveAttribute("data-edges", "start");
    cleanup();
    undo();
    undo = layOutTracks(400);
    render(<Windows options={PAGE_10_PERIODS} />);
    expect(track()).toHaveAttribute("data-edges", "none");
  });
});
