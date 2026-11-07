// @vitest-environment happy-dom
/**
 * #5707 (ux-audit item 23): below 768px the top of a page must not push the
 * work down. Stat cards become a compact strip, the range toggle is one row
 * that scrolls sideways, and the subtitle starts at the page's left edge.
 * happy-dom applies no stylesheet, so these tests pin the responsive classes
 * (`max-md:` is Tailwind's "below 768px"); the width harness spec
 * (`e2e/width-harness/phone-top.spec.ts`) measures the real layout.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { KpiFrames } from "./dashboard/PlatformNumbers";
import type { KpiFrame } from "./dashboard/dashboardModel";
import { Scorecards } from "./executive-overview/ExecutiveSections";
import type { ScoreCard } from "./executive-overview/executiveModel";
import PageHeader from "./PageHeader";
import RangeToggle, { FILED_RANGES } from "./ui/RangeToggle";
import { WithdrawLeadHeader } from "./withdraw/WithdrawHeader";
import WithdrawTotals from "./withdraw/WithdrawTotals";

afterEach(() => {
  cleanup();
});

function classes(node: Element | null): string {
  return node?.getAttribute("class") ?? "";
}

describe("range toggle on a phone", () => {
  it("given a toggle > then below 768px its track is one row that scrolls sideways, and from 768px it still wraps", () => {
    render(
      <RangeToggle options={FILED_RANGES} value="30D" onChange={() => {}} />,
    );
    const track = classes(screen.getByRole("radiogroup"));
    expect(track).toContain("max-md:flex-nowrap");
    expect(track).toContain("max-md:overflow-x-auto");
    // A visible edge: the track fades out where more options wait.
    expect(track).toContain("max-md:[mask-image:");
    // Desktop and tablet unchanged.
    expect(track).toContain("flex-wrap");
  });

  it("given a toggle > then no option shrinks or breaks its words on a phone", () => {
    render(
      <RangeToggle options={FILED_RANGES} value="30D" onChange={() => {}} />,
    );
    for (const radio of screen.getAllByRole("radio")) {
      expect(classes(radio)).toContain("shrink-0");
      expect(classes(radio)).toContain("whitespace-nowrap");
    }
  });
});

describe("page subtitle on a phone", () => {
  it("given the kit header > then below 768px the subtitle spans the full row, not the title column", () => {
    render(<PageHeader title="Executive" icon="grid" subtitle="Words." />);
    expect(classes(screen.getByText("Words.").closest("p"))).toContain(
      "max-md:col-span-2",
    );
    const head = screen
      .getByRole("heading", { level: 1 })
      .closest("div[class*='border-b']");
    expect(classes(head).split(/\s+/)).toContain("max-md:grid");
  });

  it("given the Withdraw head > then the subtitle loses its tile indent below 768px", () => {
    render(
      <WithdrawLeadHeader title="Withdrawal requests" subtitle="Words." />,
    );
    const subtitle = classes(screen.getByText("Words."));
    expect(subtitle).toContain("md:ml-14");
    expect(subtitle).not.toMatch(/(^|\s)ml-14/);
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
  it("given the Withdraw frames > then Pending and Transferred sit side by side and the methods are a scrolling strip below 768px", () => {
    render(<WithdrawTotals {...totals} />);
    const pending = screen.getByRole("button", { name: "Pending" });
    const row = pending.parentElement;
    expect(classes(row)).toContain("max-md:grid-cols-2");
    expect(classes(pending)).toContain("max-md:px-3");
    const method = screen.getByRole("button", { name: "Bank transfer" });
    const strip = method.parentElement;
    expect(classes(strip)).toContain("max-md:flex");
    expect(classes(strip)).toContain("max-md:overflow-x-auto");
    expect(classes(method)).toContain("max-md:shrink-0");
    expect(classes(method)).toContain("max-md:px-3");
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
    expect(classes(frame)).toContain("max-md:px-3");
    expect(classes(frame)).toContain("max-md:py-3");
  });

  it("given the executive scorecards > then each is compact and its decorative trend line is hidden below 768px", () => {
    const card: ScoreCard = {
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
    const { container } = render(
      <Scorecards cards={[card]} picked="sales" onPick={() => {}} />,
    );
    const svg = container.querySelector("svg");
    expect(classes(svg?.parentElement ?? null)).toContain("max-md:hidden");
    const button = screen.getByRole("button", { name: /Sales/ });
    // The picked card keeps its 2px line, so its padding is 1px less.
    expect(classes(button)).toContain("max-md:px-[11px]");
    cleanup();
    render(
      <Scorecards
        cards={[card]}
        picked={"none" as ScoreCard["chart"] & string}
        onPick={() => {}}
      />,
    );
    expect(classes(screen.getByRole("button", { name: /Sales/ }))).toContain(
      "max-md:px-3",
    );
  });
});
