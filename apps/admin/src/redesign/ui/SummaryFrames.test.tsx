// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import SummaryFrames, {
  type SummaryTotal,
  type SummaryType,
} from "./SummaryFrames";

afterEach(() => {
  cleanup();
});

const totals: SummaryTotal[] = [
  {
    label: "Open claims",
    value: 32,
    unit: "claims",
    sub: "7 to send · 12 submitted · 13 approved",
    barLabel: "To send 7, submitted 12, approved 13",
    segments: [
      { value: 7, color: "blue" },
      { value: 12, color: "grey" },
      { value: 13, color: "mint" },
    ],
  },
  {
    label: "Closed in the last 30 days",
    value: 18,
    unit: "claims",
    sub: "9 paid · 9 rejected",
    barLabel: "Paid 9, rejected 9",
    segments: [
      { value: 9, color: "green" },
      { value: 9, color: "red" },
    ],
  },
];

const types: SummaryType[] = [
  {
    key: "send",
    label: "To send",
    color: "blue",
    value: 7,
    unit: "claims",
    sub: "oldest filed 12/10/2026 · 21:33",
    title: "Show only to send claims",
    pressedTitle: "Show all open claims",
  },
  {
    key: "paid",
    label: "Paid",
    color: "green",
    value: 1,
    unit: "claim",
    title: "Show only paid claims",
    pressedTitle: "Show all open claims",
  },
];

describe("redesign SummaryFrames", () => {
  it("shows each total with its number, unit and breakdown", () => {
    render(<SummaryFrames totals={totals} />);
    expect(screen.getByText("Open claims")).toBeTruthy();
    const number = screen.getByText("32");
    expect(number.className).toContain("text-ggc-stat-large");
    expect(number.nextElementSibling?.textContent).toBe("claims");
    expect(
      screen.getByText("7 to send · 12 submitted · 13 approved").className,
    ).toContain("text-ggc-caption");
  });

  it("draws each composition bar as one named image with segments sized by share", () => {
    render(<SummaryFrames totals={totals} />);
    const bar = screen.getByRole("img", {
      name: "Paid 9, rejected 9",
    });
    const segments = Array.from(bar.children) as HTMLElement[];
    expect(segments).toHaveLength(2);
    expect(segments[0].style.width).toBe("50%");
    expect(segments[0].className).toBe("bg-ggc-chart-green");
    expect(segments[1].className).toBe("bg-ggc-chart-red");
  });

  it("given all-zero segments > then an empty bar, no NaN widths", () => {
    render(
      <SummaryFrames
        totals={[
          {
            ...totals[1],
            barLabel: "Nothing closed",
            segments: [
              { value: 0, color: "green" },
              { value: 0, color: "red" },
            ],
          },
        ]}
      />,
    );
    expect(
      screen.getByRole("img", { name: "Nothing closed" }).children,
    ).toHaveLength(0);
  });

  it("makes each state frame a toggle whose title says what a press does", () => {
    const onToggle = vi.fn();
    render(
      <SummaryFrames
        totals={totals}
        types={types}
        pressedKey="send"
        onToggle={onToggle}
        typeMinWidth={180}
      />,
    );
    const send = screen.getByRole("button", { name: /To send/ });
    const paid = screen.getByRole("button", { name: /Paid/ });
    expect(send.getAttribute("aria-pressed")).toBe("true");
    expect(send.getAttribute("title")).toBe("Show all open claims");
    expect(send.className).toContain("border-ggc-accent");
    expect(send.className).toContain("bg-ggc-accent-tint");
    expect(paid.getAttribute("aria-pressed")).toBe("false");
    expect(paid.getAttribute("title")).toBe("Show only paid claims");
    expect(paid.parentElement?.className).toContain("minmax(180px,1fr)");

    fireEvent.click(paid);
    expect(onToggle).toHaveBeenCalledWith("paid");
  });

  it("given no handler > then the state frames are not buttons", () => {
    render(<SummaryFrames totals={totals} types={types} />);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.getByText("To send")).toBeTruthy();
  });

  it("given a share percent > then it sits on the label line", () => {
    render(
      <SummaryFrames
        totals={totals}
        types={[{ ...types[0], label: "Prize", pct: "42%" }]}
      />,
    );
    const pct = screen.getByText("42%");
    expect(pct.previousElementSibling?.textContent).toBe("Prize");
  });
});
