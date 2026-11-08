// @vitest-environment happy-dom
/**
 * #5707 (ux-audit item 23): below 768px the top of a page must not push the
 * work down. Stat cards become a compact strip and the subtitle starts at the
 * page's left edge. The range toggle keeps wrapping to a second row and never
 * scrolls sideways (founder R164, 4 Nov 2026).
 * happy-dom applies no stylesheet, so these tests pin the responsive classes
 * (`max-md:` is Tailwind's "below 768px"), each as a whole class token, so
 * `max-md:grid-cols-2` never passes for `max-md:grid`. The width harness spec
 * (`e2e/width-harness/phone-top.spec.ts`) measures the real layout.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { KpiFrames } from "./dashboard/PlatformNumbers";
import type { KpiFrame } from "./dashboard/dashboardModel";
import { Scorecards } from "./executive-overview/ExecutiveSections";
import type { ScoreCard } from "./executive-overview/executiveModel";
import PageHeader from "./PageHeader";
import RangeToggle, { FILED_RANGES } from "./ui/RangeToggle";
import { STRIP_ITEM_FOCUS, STRIP_SCROLL } from "./ui/phoneStrip";
import { WithdrawLeadHeader } from "./withdraw/WithdrawHeader";
import WithdrawTotals from "./withdraw/WithdrawTotals";

afterEach(() => {
  cleanup();
});

/** An element's classes as whole tokens. */
function tokens(node: Element | null | undefined): string[] {
  return (node?.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
}

/** Every token of `classList` (a class string), each as a whole token. */
function expectTokens(node: Element | null | undefined, classList: string) {
  const have = tokens(node);
  for (const token of classList.split(/\s+/).filter(Boolean)) {
    expect(have, token).toContain(token);
  }
}

describe("range toggle on a phone (founder R164)", () => {
  it("given a toggle > then on a phone it wraps exactly as from 768px: no phone strip, no fade, no box of its own", () => {
    // R164 (4 Nov 2026, #4274 and #4350, option C): the kit toggle wraps to
    // a second row on a narrow screen and never scrolls sideways (WCAG 2.2
    // Reflow 1.4.10). This card keeps it so (PR #5808 round 3).
    render(
      <div data-testid="row">
        <RangeToggle options={FILED_RANGES} value="30D" onChange={() => {}} />
      </div>,
    );
    const track = screen.getByRole("radiogroup");
    expectTokens(track, "inline-flex max-w-full flex-wrap");
    expect(track.parentElement).toBe(screen.getByTestId("row"));
    expect(track).not.toHaveAttribute("data-edges");
    for (const node of [track, ...screen.getAllByRole("radio")]) {
      expect(
        tokens(node).filter((t) => t.startsWith("max-md:")),
        node.textContent || "track",
      ).toEqual([]);
    }
    for (const token of [...STRIP_SCROLL.split(" "), STRIP_ITEM_FOCUS]) {
      expect(tokens(track), token).not.toContain(token);
    }
  });
});

describe("page subtitle on a phone", () => {
  it("given the kit header > then below 768px the title sits beside the tile and the subtitle spans the full row", () => {
    render(
      <PageHeader
        title="Executive"
        icon="grid"
        subtitle="Words."
        actions={<button type="button">Export</button>}
      />,
    );
    const heading = screen.getByRole("heading", { level: 1 });
    const titleRow = heading.parentElement;
    const titleColumn = titleRow?.parentElement;
    const head = titleColumn?.parentElement;
    // The grid: the tile, then the title in the rest of the row.
    expectTokens(head, "max-md:grid max-md:grid-cols-[auto_minmax(0,1fr)]");
    // `contents` lifts the title row and the subtitle into that grid; without
    // it the subtitle stays in column 2, indented past the tile (round 1, M3).
    expectTokens(titleColumn, "max-md:contents");
    expectTokens(titleRow, "max-md:self-center");
    expect(screen.getByText("Words.").parentElement).toBe(titleColumn);
    expectTokens(screen.getByText("Words."), "max-md:col-span-2");
    const actions = screen.getByRole("button", {
      name: "Export",
    }).parentElement;
    expectTokens(actions, "max-md:col-span-2 max-md:ml-0");
  });

  it("given the kit header with a zone note > then below 768px the note spans the full row under the subtitle (#5806)", () => {
    // `contents` lifts the note into the phone grid too; without the span it
    // lands in the tile's auto column and widens it past the tile.
    render(
      <PageHeader
        title="Executive"
        icon="grid"
        subtitle="Words."
        timeZoneNote="bangkok"
      />,
    );
    const subtitle = screen.getByText("Words.");
    const note = screen.getByText(/^Times in /);
    expect(note.parentElement).toBe(subtitle.parentElement);
    expect(subtitle.nextElementSibling).toBe(note);
    expectTokens(note, "max-md:col-span-2");
  });

  it("given the Withdraw head > then the subtitle loses its tile indent below 768px", () => {
    render(
      <WithdrawLeadHeader title="Withdrawal requests" subtitle="Words." />,
    );
    const subtitle = tokens(screen.getByText("Words."));
    expect(subtitle).toContain("md:ml-14");
    expect(subtitle).not.toContain("ml-14");
    // The zone note under it follows the same indent rule (#5806).
    const note = tokens(screen.getByText(/^Times in /));
    expect(note).toContain("md:ml-14");
    expect(note).not.toContain("ml-14");
  });

  it("given the Withdraw head > then below 768px the title wraps beside the tile instead of dropping under it", () => {
    // Found by the phone-top browser check at 360 (round 1 fix): the 44px
    // tile, a 12px gap and "Withdrawal requests" do not fit in 328px, so
    // the whole title fell to a row of its own under the tile.
    render(
      <WithdrawLeadHeader
        title="Withdrawal requests"
        subtitle="Words."
        sample
      />,
    );
    const heading = screen.getByRole("heading", { level: 1 });
    const titleBox = heading.parentElement;
    // The title and its chip share one box, which takes the rest of the
    // tile's row (flex-1, least width 0) and wraps inside it.
    expect(titleBox).toContainElement(screen.getByText("Sample data"));
    expectTokens(titleBox, "flex flex-wrap max-md:min-w-0 max-md:flex-1");
    const row = titleBox?.parentElement;
    expect(row?.firstElementChild).toHaveAttribute("aria-hidden", "true");
    expect(row?.children).toHaveLength(2);
  });
});

const totals = {
  pending: {
    title: "Pending",
    value: 141,
    unit: "requests",
    total: "8,304,697.23 THB to transfer",
    oldest: "Oldest waiting",
    label: "Pending",
    onOpen: () => {},
  },
  transferred: {
    title: "Transferred",
    value: 277,
    unit: "requests",
    total: "16,977,730.00 THB",
    barLabel: "Bank 1",
    segments: [{ key: "bank" as const, value: 1 }],
    label: "Transferred",
    onOpen: () => {},
  },
  methods: [
    {
      key: "bank" as const,
      title: "Bank transfer",
      value: 221,
      unit: "requests",
      label: "Bank transfer",
      onOpen: () => {},
    },
    {
      key: "promptpay" as const,
      title: "PromptPay",
      value: 40,
      unit: "requests",
      label: "PromptPay",
      onOpen: () => {},
    },
  ],
};

describe("stat cards on a phone", () => {
  it("given the Withdraw frames > then Pending and Transferred sit side by side, both compact, below 768px", () => {
    render(<WithdrawTotals {...totals} />);
    const pending = screen.getByRole("button", { name: "Pending" });
    expectTokens(pending.parentElement, "max-md:grid-cols-2 max-md:gap-2");
    for (const name of ["Pending", "Transferred"]) {
      expectTokens(
        screen.getByRole("button", { name }),
        "max-md:gap-1 max-md:px-3 max-md:py-3",
      );
    }
  });

  it("given a method strip wider than the phone > then it fades the end that hides frames, and both once scrolled", () => {
    render(<WithdrawTotals {...totals} />);
    const strip = screen.getByRole("button", { name: "Bank transfer" })
      .parentElement as HTMLElement;
    // happy-dom draws no layout: two 176px frames in a 300px column.
    Object.defineProperty(strip, "clientWidth", { value: 300 });
    Object.defineProperty(strip, "scrollWidth", { value: 360 });
    fireEvent.scroll(strip);
    expect(strip).toHaveAttribute("data-edges", "end");
    strip.scrollLeft = 30;
    fireEvent.scroll(strip);
    expect(strip).toHaveAttribute("data-edges", "both");
  });

  it("given the Withdraw frames > then the methods are one scrolling strip of frames at least 176px wide, each ringed inside itself", () => {
    render(<WithdrawTotals {...totals} />);
    const method = screen.getByRole("button", { name: "Bank transfer" });
    const strip = method.parentElement;
    expectTokens(strip, `max-md:flex max-md:gap-2 ${STRIP_SCROLL}`);
    expect(strip).toHaveAttribute("data-edges", "none");
    expect(tokens(strip)).not.toContain("max-md:pr-5");
    for (const name of ["Bank transfer", "PromptPay"]) {
      expectTokens(
        screen.getByRole("button", { name }),
        `max-md:min-w-44 max-md:shrink-0 max-md:gap-2 max-md:px-3 max-md:py-3 ${STRIP_ITEM_FOCUS}`,
      );
    }
  });

  it("given a method frame partly past the strip's end > then keyboard focus scrolls it clear of the fades, and a press moves nothing", async () => {
    // PR #5808 review round 3, L2: at 390 Tab to PromptPay left its last
    // 20px clipped and the 20px before that under the fade, ring included.
    render(
      <WithdrawTotals
        {...totals}
        methods={[
          ...totals.methods,
          {
            key: "crypto" as const,
            title: "Crypto",
            value: 3,
            unit: "requests",
            label: "Crypto",
            onOpen: () => {},
          },
        ]}
      />,
    );
    const bank = screen.getByRole("button", { name: "Bank transfer" });
    const promptpay = screen.getByRole("button", { name: "PromptPay" });
    const strip = bank.parentElement as HTMLElement;
    // happy-dom draws no layout: three 176px frames 8px apart (544px) in a
    // 300px strip at x = 0.
    let scrolled = 0;
    Object.defineProperty(strip, "clientWidth", { value: 300 });
    Object.defineProperty(strip, "scrollWidth", { value: 544 });
    Object.defineProperty(strip, "scrollLeft", {
      get: () => scrolled,
      set: (value: number) => {
        scrolled = value;
      },
    });
    const at = (left: number, width: number) =>
      ({
        left,
        right: left + width,
        x: left,
        width,
        top: 0,
        y: 0,
        bottom: 100,
        height: 100,
        toJSON: () => ({}),
      }) as DOMRect;
    strip.getBoundingClientRect = () => at(0, 300);
    bank.getBoundingClientRect = () => at(0 - scrolled, 176);
    promptpay.getBoundingClientRect = () => at(184 - scrolled, 176);

    // A press focuses without :focus-visible: the strip stays put, so the
    // click lands on the frame under the finger.
    const matches = Element.prototype.matches;
    const pointer = vi
      .spyOn(Element.prototype, "matches")
      .mockImplementation(function (this: Element, selector: string) {
        return selector === ":focus-visible"
          ? false
          : matches.call(this, selector);
      });
    try {
      fireEvent.mouseDown(promptpay);
      act(() => promptpay.focus());
    } finally {
      pointer.mockRestore();
    }
    expect(scrolled).toBe(0);

    // Keyboard: Tab from Bank transfer to PromptPay (184 to 360) scrolls
    // until it ends one fade (20px) before the strip's edge.
    act(() => bank.focus());
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(promptpay);
    expect(scrolled).toBe(360 - 280);
    expect(promptpay.getBoundingClientRect().right).toBe(280);
    // Shift+Tab back: Bank transfer (-80 to 96) scrolls back to the start.
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(bank);
    expect(scrolled).toBe(0);
  });

  it("given a long count > then each number line wraps its unit under the figure instead of running past the frame", () => {
    // Review round 1, L3: "12345 requests" is 138px in a 125px frame at 360.
    render(
      <WithdrawTotals
        {...totals}
        pending={{ ...totals.pending, value: 12345 }}
      />,
    );
    for (const figure of ["12345", "277", "221", "40"]) {
      expectTokens(screen.getByText(figure).parentElement, "flex flex-wrap");
    }
  });

  it("given the dashboard number frames > then each is compact below 768px", () => {
    const frames: KpiFrame[] = [
      {
        key: "sales",
        label: "Sales through GoGoCash",
        lines: [{ key: "THB", value: "1,315.85", unit: "THB", delta: null }],
      },
    ];
    render(<KpiFrames frames={frames} />);
    const frame = screen.getByText("Sales through GoGoCash").parentElement;
    expectTokens(frame, "max-md:gap-1 max-md:px-3 max-md:py-3");
  });

  const card = {
    key: "sales",
    label: "Sales",
    lines: [{ key: "THB", value: "1.00", unit: "THB", delta: null }],
    note: "All time",
    parts: [],
    chart: "sales",
    trend: [1, 2, 3],
    trendOneDay: false,
  } as unknown as ScoreCard;

  it("given the executive scorecards > then the picked and the plain card are compact below 768px", () => {
    render(<Scorecards cards={[card]} picked="sales" onPick={() => {}} />);
    // The picked card keeps its 2px line, so its padding is 1px less.
    expectTokens(
      screen.getByRole("button", { name: /Sales/ }),
      "max-md:px-[11px] max-md:py-[11px]",
    );
    cleanup();
    render(
      <Scorecards
        cards={[card]}
        picked={"none" as ScoreCard["chart"] & string}
        onPick={() => {}}
      />,
    );
    expectTokens(
      screen.getByRole("button", { name: /Sales/ }),
      "max-md:px-3 max-md:py-3",
    );
  });

  it("given a drawn trend > then its line is hidden below 768px", () => {
    const { container } = render(
      <Scorecards cards={[card]} picked="sales" onPick={() => {}} />,
    );
    const svg = container.querySelector("svg");
    expectTokens(svg?.parentElement, "max-md:hidden");
  });

  it("given one day of a trend > then the grey line and its words are hidden together below 768px", () => {
    // Review round 1, L5: a phone draws no trend line, so it says nothing
    // about one. A series the server does not send yet draws nothing at any
    // width since #5807, which ExecutiveOverview.test.tsx pins.
    const { container } = render(
      <Scorecards
        cards={[{ ...card, trend: null, trendOneDay: true }]}
        picked="sales"
        onPick={() => {}}
      />,
    );
    const words = screen.getByText(/One day so far/);
    const svg = container.querySelector("svg");
    const block = words.parentElement;
    expect(block?.contains(svg)).toBe(true);
    expectTokens(block, "max-md:hidden");
  });
});
