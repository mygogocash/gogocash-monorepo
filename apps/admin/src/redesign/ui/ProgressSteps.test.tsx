// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import ProgressSteps, {
  CLAIM_STEP_TITLES,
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
    expect(dot(0).textContent).toBe("✓");
    expect(dot(0).className).toContain("bg-ggc-accent");
    expect(dot(2).textContent).toBe("✕");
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
      items[index].querySelectorAll('[aria-hidden="true"]')[1] as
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
