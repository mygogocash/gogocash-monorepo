// @vitest-environment happy-dom
/**
 * #5707 (ux-audit item 23): below 768px the top of a page must not push the
 * work down. Stat cards become a compact strip, the range toggle is one row
 * that scrolls sideways, and the subtitle starts at the page's left edge.
 * happy-dom applies no stylesheet, so these tests pin the responsive classes
 * (`max-md:` is Tailwind's "below 768px"), each as a whole class token, so
 * `max-md:grid-cols-2` never passes for `max-md:grid`. The width harness spec
 * (`e2e/width-harness/phone-top.spec.ts`) measures the real layout.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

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

describe("range toggle on a phone", () => {
  it("given a toggle > then below 768px its track is one row that scrolls sideways, and from 768px it still wraps", () => {
    render(
      <RangeToggle options={FILED_RANGES} value="30D" onChange={() => {}} />,
    );
    const track = screen.getByRole("radiogroup");
    expectTokens(track, `max-md:flex-nowrap ${STRIP_SCROLL}`);
    // Desktop and tablet unchanged.
    expectTokens(track, "flex-wrap");
    // A fade only on an end that hides more: the track says which.
    expect(track).toHaveAttribute("data-edges", "none");
    // The old end padding and the fade that was always drawn are gone.
    expect(tokens(track)).not.toContain("max-md:pr-5");
    expect(tokens(track).some((t) => t.startsWith("max-md:[mask-image"))).toBe(
      false,
    );
    // Its box's least width is 0 below 768px, so the track scrolls inside
    // the column that holds it instead of widening it (round 1, M1).
    expectTokens(
      track.parentElement,
      "contents max-md:inline-grid max-md:grid-cols-1",
    );
  });

  it("given a toggle > then no option shrinks or breaks its words on a phone, and its focus ring sits inside it", () => {
    render(
      <RangeToggle options={FILED_RANGES} value="30D" onChange={() => {}} />,
    );
    for (const radio of screen.getAllByRole("radio")) {
      expectTokens(radio, `shrink-0 whitespace-nowrap ${STRIP_ITEM_FOCUS}`);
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

  it("given the Withdraw head > then the subtitle loses its tile indent below 768px", () => {
    render(
      <WithdrawLeadHeader title="Withdrawal requests" subtitle="Words." />,
    );
    const subtitle = tokens(screen.getByText("Words."));
    expect(subtitle).toContain("md:ml-14");
    expect(subtitle).not.toContain("ml-14");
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
    changeWaiting: false,
    chart: "sales",
    trend: [1, 2, 3],
    trendWaiting: false,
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

  it("given a trend the server does not send yet, or one day of it > then the grey line and its words are hidden together below 768px", () => {
    // Review round 1, L5: a phone draws no trend line, so it says nothing
    // about one ("Trend line · Waiting on the server").
    for (const gap of [
      {
        trendWaiting: true,
        trendOneDay: false,
        words: /Waiting on the server/,
      },
      { trendWaiting: false, trendOneDay: true, words: /One day so far/ },
    ]) {
      const { container } = render(
        <Scorecards
          cards={[
            {
              ...card,
              trend: null,
              trendWaiting: gap.trendWaiting,
              trendOneDay: gap.trendOneDay,
            } as ScoreCard,
          ]}
          picked="sales"
          onPick={() => {}}
        />,
      );
      const words = screen.getByText(gap.words);
      const svg = container.querySelector("svg");
      const block = words.parentElement;
      expect(block?.contains(svg)).toBe(true);
      expectTokens(block, "max-md:hidden");
      cleanup();
    }
  });
});
