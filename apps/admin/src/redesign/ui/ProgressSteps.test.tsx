// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { FRAME_ICON_PATHS } from "../frame/frameIcons";
import ProgressSteps, {
  CLAIM_STEP_TITLES,
  NumberedSteps,
  type NumberedStep,
  type ProgressStep,
  type StepState,
} from "./ProgressSteps";

afterEach(() => {
  cleanup();
});

function stepsFor(states: StepState[]): ProgressStep[] {
  return CLAIM_STEP_TITLES.map((title, index) => ({
    title,
    state: states[index],
    sub: index === 0 ? "14/10/2026 · 20:41" : undefined,
  }));
}

/** The one icon path a step dot draws, or null when it shows a number. */
function iconPath(dot: HTMLElement): string | null {
  return dot.querySelector("svg path")?.getAttribute("d") ?? null;
}

describe("redesign ProgressSteps", () => {
  it("lists the five fixed steps, each saying its state in words", () => {
    render(
      <ProgressSteps
        steps={stepsFor(["done", "current", "todo", "todo", "todo"])}
      />,
    );
    const list = screen.getByRole("list", { name: "Progress" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(5);
    expect(items[0].textContent).toContain("Member filed the claim (done)");
    expect(items[1].textContent).toContain("Partner has the order (next step)");
    expect(items[2].textContent).toContain(
      "Partner approved the order (not yet)",
    );
    expect(screen.getByText("14/10/2026 · 20:41").className).toContain(
      "text-ggc-caption",
    );
  });

  it("draws a tick for done, the number for current and not yet, a cross for failed", () => {
    render(
      <ProgressSteps
        steps={stepsFor(["done", "done", "failed", "todo", "todo"])}
      />,
    );
    const items = screen.getAllByRole("listitem");
    const dot = (index: number) =>
      items[index].querySelector('[aria-hidden="true"]') as HTMLElement;
    expect(iconPath(dot(0))).toBe(FRAME_ICON_PATHS.check);
    expect(dot(0).textContent).toBe("");
    expect(dot(0).className).toContain("bg-ggc-accent");
    expect(iconPath(dot(2))).toBe(FRAME_ICON_PATHS.close);
    expect(dot(2).textContent).toBe("");
    expect(dot(2).className).toContain("border-ggc-danger-strong");
    expect(dot(3).textContent).toBe("4");
    expect(dot(3).className).toContain("border-ggc-line-strong");
    expect(items[2].textContent).toContain("(rejected)");
  });

  it("colours a connector accent only between two done steps, with none under step 5", () => {
    render(
      <ProgressSteps
        steps={stepsFor(["done", "done", "current", "todo", "todo"])}
      />,
    );
    const items = screen.getAllByRole("listitem");
    const connector = (index: number) =>
      items[index].querySelectorAll('span[aria-hidden="true"]')[1] as
        HTMLElement | undefined;
    expect(connector(0)?.className).toContain("bg-ggc-accent");
    expect(connector(1)?.className).toContain("bg-ggc-line");
    expect(connector(4)).toBeUndefined();
  });

  it("bolds the current and failed titles and mutes the not-yet ones", () => {
    render(
      <ProgressSteps
        steps={stepsFor(["done", "current", "todo", "todo", "todo"])}
      />,
    );
    expect(screen.getByText("Partner has the order").className).toContain(
      "font-bold",
    );
    expect(screen.getByText("Partner paid GoGoCash").className).toContain(
      "text-ggc-ink-muted",
    );
  });
});

describe("redesign NumberedSteps", () => {
  const REFRESH: NumberedStep[] = [
    {
      title: "Pick partner and month",
      sub: "Involve Asia · October 2026",
      state: "done",
      content: <p>Partner and month</p>,
    },
    {
      title: "Read what will change",
      state: "current",
      content: <p>The changes table</p>,
    },
    { title: "Apply", state: "todo", content: <p>Apply October 2026</p> },
  ];

  it("given direction down > then numbered sections, each with its content under a level-2 title", () => {
    render(
      <NumberedSteps label="Refresh from partner, steps" steps={REFRESH} />,
    );
    const list = screen.getByRole("list", {
      name: "Refresh from partner, steps",
    });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(
      within(items[0]).getByRole("heading", { level: 2 }).textContent,
    ).toBe("Pick partner and month (done)");
    expect(within(items[1]).getByText("The changes table")).toBeTruthy();
    expect(
      within(items[0]).getByText("Involve Asia · October 2026").className,
    ).toContain("text-ggc-caption");
  });

  it("given the states > then a tick once done, the number otherwise, the current step marked, and each state in words", () => {
    render(<NumberedSteps label="Steps" steps={REFRESH} />);
    const items = screen.getAllByRole("listitem");
    const dot = (index: number) =>
      items[index].querySelector('[aria-hidden="true"]') as HTMLElement;
    expect(iconPath(dot(0))).toBe(FRAME_ICON_PATHS.check);
    expect(dot(0).textContent).toBe("");
    expect(dot(1).textContent).toBe("2");
    expect(dot(2).textContent).toBe("3");
    expect(dot(1).className).toContain("border-ggc-accent");
    expect(screen.getByRole("listitem", { current: "step" })).toBe(items[1]);
    expect(items[1].textContent).toContain(
      "Read what will change (current step)",
    );
    expect(items[2].textContent).toContain("Apply (not yet)");
  });

  it("given direction across > then one row of steps above the flow, with no step content and no headings", () => {
    const quest: NumberedStep[] = [
      { title: "About the quest", state: "done" },
      { title: "Tasks", state: "current", content: <p>Never drawn here</p> },
      { title: "Prizes", state: "todo" },
      { title: "Check and launch", state: "todo" },
    ];
    render(
      <NumberedSteps
        label="Create quest, steps"
        steps={quest}
        direction="across"
      />,
    );
    const list = screen.getByRole("list", { name: "Create quest, steps" });
    expect(list.className).not.toContain("flex-col");
    expect(within(list).getAllByRole("listitem")).toHaveLength(4);
    expect(screen.queryByText("Never drawn here")).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
    expect(
      screen.getByRole("listitem", { current: "step" }).textContent,
    ).toContain("Tasks (current step)");
  });

  it("given two done steps > then only the connector between them is accent, and the last step has none, in both directions", () => {
    const steps: NumberedStep[] = [
      { title: "One", state: "done" },
      { title: "Two", state: "done" },
      { title: "Three", state: "current" },
    ];
    for (const direction of ["down", "across"] as const) {
      render(
        <NumberedSteps
          label={`Steps ${direction}`}
          steps={steps}
          direction={direction}
        />,
      );
      const items = within(
        screen.getByRole("list", { name: `Steps ${direction}` }),
      ).getAllByRole("listitem");
      const marks = (index: number) =>
        items[index].querySelectorAll('span[aria-hidden="true"]');
      expect(marks(0)[1].className).toContain("bg-ggc-accent");
      expect(marks(1)[1].className).toContain("bg-ggc-line");
      expect(marks(2)).toHaveLength(1);
      cleanup();
    }
  });
});
