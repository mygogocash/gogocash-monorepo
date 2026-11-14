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
import Dialog from "./Dialog";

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
    // The fill and shadow sit on the picked option's gliding surface.
    const surface = selected.querySelector("[data-ggc-glide]");
    expect(surface?.className).toContain("bg-ggc-surface");
    expect(surface?.className).toContain("shadow-ggc-selected");
    expect(selected.className).toContain("font-bold");
    const other = screen.getByRole("radio", { name: "7D" });
    expect(other.className).toContain("text-ggc-ink-muted");
    expect(other.className).toContain("font-medium");
    expect(other.className).not.toContain("shadow-ggc-selected");
    // Every option presses like a button, the app's feel. The picked surface
    // glides; its shadow snaps. Reduced motion drops the press scale.
    expect(other.querySelector("[data-ggc-glide]")).toBeNull();
    for (const option of [selected, other]) {
      expect(option.className).toContain(
        "transition-ggc duration-ggc-release ease-ggc-settle",
      );
      expect(option.className).toContain(
        "motion-safe:not-disabled:active:scale-[0.97]",
      );
    }
    expect(other.className).toContain("hover:text-ggc-ink");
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
      // The app's press (owner's pick, 14 Nov 2026), and a scale reduced
      // motion drops. The picked surface is its own gliding layer.
      "relative",
      "bg-transparent",
      "transition-ggc",
      "duration-ggc-release",
      "ease-ggc-settle",
      "active:duration-ggc-press",
      "active:ease-ggc-glide",
      "motion-safe:not-disabled:active:scale-[0.97]",
    ];
    // The first window is selected; the selected look adds its own four.
    expect(tokens(screen.getByRole("radio", { name: "7D" }))).toEqual(
      [...OPTION, "text-ggc-ink", "font-bold"].sort(),
    );
    for (const name of PAGE_10_PERIODS.slice(1)) {
      expect(tokens(screen.getByRole("radio", { name }))).toEqual(
        [
          ...OPTION,
          "text-ggc-ink-muted",
          "hover:text-ggc-ink",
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
      expect(lastRadio).toHaveClass("font-bold");
      expect(lastRadio.querySelector("[data-ggc-glide]")).toHaveClass(
        "bg-ggc-surface",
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

  it("inside a Dialog, Escape in the open boxes or on the open button closes only the boxes; the next Escape closes the dialog", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <Dialog title="Report period" closeLabel="Close" onClose={onClose}>
        <CustomHarness />
      </Dialog>,
    );
    const button = screen.getByRole("button", { name: "Custom range" });
    await user.click(button);
    expect(screen.getByLabelText("From")).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: "Custom range" })).toBeNull();
    expect(button).toHaveFocus();

    await user.click(button);
    await user.tab({ shift: true });
    expect(button).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: "Custom range" })).toBeNull();

    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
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

/**
 * happy-dom draws no layout, so this lays every radiogroup out as a narrow
 * phone column would if the track did not wrap: 150px of it show from x = 0,
 * over options 60px wide and 2px apart. Any code that scrolls the track to
 * show an option would move `scrollLeft`. Returns the undo.
 */
function layOutTooNarrow(): () => void {
  const VISIBLE = 150;
  const STEP = 62;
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
  const box = (left: number, width: number) =>
    ({
      left,
      right: left + width,
      x: left,
      width,
      top: 0,
      y: 0,
      bottom: 30,
      height: 30,
      toJSON: () => ({}),
    }) as DOMRect;
  Object.defineProperty(proto, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return isTrack(this) ? VISIBLE : 0;
    },
  });
  Object.defineProperty(proto, "scrollWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return isTrack(this) ? 4 + this.children.length * STEP : 0;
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
      if (isTrack(this)) return box(0, VISIBLE);
      const track = this.parentElement;
      if (this.getAttribute("role") === "radio" && track) {
        const index = Array.from(track.children).indexOf(this);
        return box(3 + index * STEP - (scrolls.get(track) ?? 0), STEP - 2);
      }
      return box(0, 0);
    },
  });
  return () => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(proto, name, descriptor);
      else delete (proto as unknown as Record<string, unknown>)[name];
    }
  };
}

describe("RangeToggle on a phone: it wraps and never scrolls sideways (founder R164)", () => {
  // R164 (4 Nov 2026, batch 4 item 2, #4274 and #4350, option C): on a
  // narrow screen the toggle wraps to a second row and never scrolls
  // sideways; a sideways scroll risks WCAG 2.2 Reflow (1.4.10) and is
  // clipped at 320px. PR #5808 round 3 put back the wrap after a one-row
  // phone strip. The width harness (`e2e/width-harness/phone-top.spec.ts`)
  // measures the wrap at 320, 360 and 390 on every page with a toggle.
  let undo: (() => void) | null = null;
  afterEach(() => {
    cleanup();
    undo?.();
    undo = null;
  });

  it("has no layout of its own below 768px: the track sits straight in the page's row, with no box, no fade and no phone-only class", () => {
    render(
      <div data-testid="row">
        <Windows options={PAGE_10_PERIODS} />
      </div>,
    );
    const group = screen.getByRole("radiogroup", { name: "Period" });
    expect(group.parentElement).toBe(screen.getByTestId("row"));
    expect(group).not.toHaveAttribute("data-edges");
    for (const element of [group, ...screen.getAllByRole("radio")]) {
      const phoneOnly = tokens(element).filter(
        (token) =>
          /^max-(sm|md|lg|xl|2xl):/.test(token) ||
          token.includes("overflow") ||
          token.includes("mask-image") ||
          token.endsWith("flex-nowrap"),
      );
      expect(phoneOnly, element.textContent || "track").toEqual([]);
    }
  });

  it("never scrolls its track to show an option, though its options do not fit: not on mount, not on a new value, not on keyboard focus", async () => {
    undo = layOutTooNarrow();
    const onChange = vi.fn();
    const { rerender } = render(
      <RangeToggle
        options={PAGE_10_PERIODS}
        value="Last month"
        onChange={onChange}
        label="Period"
      />,
    );
    const group = screen.getByRole("radiogroup", { name: "Period" });
    // The last option starts past the 150px that show: a wrapping track
    // moves it to the next row, so nothing scrolls.
    expect(group.scrollLeft).toBe(0);
    rerender(
      <RangeToggle
        options={PAGE_10_PERIODS}
        value="90D"
        onChange={onChange}
        label="Period"
      />,
    );
    expect(group.scrollLeft).toBe(0);
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("radio", { name: "90D" }),
    );
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(
      screen.getByRole("radio", { name: "Last month" }),
    );
    expect(onChange.mock.calls).toEqual([["Last month"]]);
    expect(group.scrollLeft).toBe(0);
  });
});
