// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  insightsForTask,
  QuestTaskInsightsStrip,
} from "./QuestTaskInsightsStrip";

afterEach(cleanup);

describe("QuestTaskInsightsStrip", () => {
  it("renders honest labels for clicks and people including zeros", () => {
    render(
      <QuestTaskInsightsStrip
        unavailable={false}
        insight={{
          taskKey: "brand",
          taskType: "brand_purchase",
          clicks: 0,
          clickPeople: 0,
          clickPeopleAuthed: 0,
          views: 0,
          viewPeople: 0,
          clickThroughRatePct: null,
        }}
      />,
    );

    // The counts sit in their own emphasised spans now that this reads as one
    // footnote line, so the label and its number are separate text nodes.
    const strip = screen.getByTestId("quest-task-insights-strip");
    expect(strip).toHaveTextContent("Clicks (per person/day) 0");
    expect(strip).toHaveTextContent("People 0");
    // Still the point of this test: never a bare "Clicks", which would read as
    // raw taps rather than day-bucketed actor-days.
    expect(screen.queryByText(/^Clicks[:\s]*\d/)).not.toBeInTheDocument();
  });

  it("shows Click metrics unavailable when the insights query failed", () => {
    render(<QuestTaskInsightsStrip unavailable insight={undefined} />);
    expect(screen.getByText("Click metrics unavailable")).toBeInTheDocument();
  });

  it("insightsForTask > looks up by task_key like summaryForTask", () => {
    const rows = [
      {
        taskKey: "a",
        taskType: "brand_purchase",
        clicks: 2,
        clickPeople: 1,
        clickPeopleAuthed: 1,
        views: 4,
        viewPeople: 2,
        clickThroughRatePct: 50,
      },
    ];
    expect(insightsForTask(rows, "a")?.clicks).toBe(2);
    expect(insightsForTask(rows, "missing")).toBeUndefined();
    expect(insightsForTask(rows, undefined)).toBeUndefined();
  });
});

describe("insights failure must not disable economics", () => {
  it("unavailable strip is local copy only — no edit controls rendered", () => {
    const { container } = render(
      <QuestTaskInsightsStrip unavailable insight={undefined} />,
    );
    expect(container.querySelector("input")).toBeNull();
    expect(container.querySelector("button")).toBeNull();
    expect(screen.getByTestId("quest-task-insights-unavailable")).toBeTruthy();
  });
});
