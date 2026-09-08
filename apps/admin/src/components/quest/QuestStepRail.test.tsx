// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import QuestStepRail from "./QuestStepRail";
import { questStepStates, type QuestStepInput } from "./questStepState";

const complete: QuestStepInput = {
  startDate: "2026-09-01T00:01",
  endDate: "2026-09-30T23:59",
  banners: { mainEn: true, mainTh: true, subLeftEn: true, subLeftTh: true },
  rewardTierCount: 5,
  rewardTotalTHB: 3000,
  taskCount: 7,
};

const empty: QuestStepInput = {
  startDate: "",
  endDate: "",
  banners: {
    mainEn: false,
    mainTh: false,
    subLeftEn: false,
    subLeftTh: false,
  },
  rewardTierCount: 0,
  rewardTotalTHB: 0,
  taskCount: 0,
};

afterEach(cleanup);

describe("QuestStepRail", () => {
  it("given the three steps > then each is a button carrying its own summary", () => {
    render(
      <QuestStepRail
        steps={questStepStates(complete)}
        activeId="general"
        onSelect={() => {}}
      />,
    );

    expect(screen.getByRole("button", { name: /general/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /rewards/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /tasks/i })).toBeTruthy();
    // The summary is the point of the rail: the whole setup readable without
    // opening anything.
    expect(screen.getByText(/฿3,000 · 5 ranks/)).toBeTruthy();
    expect(screen.getByText(/7 brands earning points/)).toBeTruthy();
  });

  it("given an active step > then only that one is marked current", () => {
    render(
      <QuestStepRail
        steps={questStepStates(complete)}
        activeId="rewards"
        onSelect={() => {}}
      />,
    );

    const current = screen
      .getAllByRole("button")
      .filter((el) => el.getAttribute("aria-current") === "step");
    expect(current).toHaveLength(1);
    expect(current[0].textContent).toMatch(/rewards/i);
  });

  /**
   * Navigation is unrestricted by design — the operator asked to be guided, not
   * blocked. An incomplete step must still be reachable in one click, so no
   * button may ever be disabled here.
   */
  it("given every step incomplete > then all remain clickable", async () => {
    const onSelect = vi.fn();
    render(
      <QuestStepRail
        steps={questStepStates(empty)}
        activeId="general"
        onSelect={onSelect}
      />,
    );

    const buttons = screen.getAllByRole("button");
    expect(buttons.every((el) => !el.hasAttribute("disabled"))).toBe(true);

    await userEvent.click(screen.getByRole("button", { name: /tasks/i }));
    expect(onSelect).toHaveBeenCalledWith("tasks");
  });

  /**
   * Colour alone cannot carry state — an operator who cannot distinguish amber
   * from green must still learn that a step is unfinished. The status is
   * therefore in the accessible name, not only the swatch.
   */
  it("given an incomplete step > then its state is announced, not just coloured", () => {
    render(
      <QuestStepRail
        steps={questStepStates(empty)}
        activeId="general"
        onSelect={() => {}}
      />,
    );

    expect(
      screen.getByRole("button", { name: /tasks.*needs attention/i }),
    ).toBeTruthy();
  });

  it("given a ready step > then it is announced as ready", () => {
    render(
      <QuestStepRail
        steps={questStepStates(complete)}
        activeId="general"
        onSelect={() => {}}
      />,
    );

    expect(
      screen.getByRole("button", { name: /rewards.*ready/i }),
    ).toBeTruthy();
  });
});

describe("QuestStepRail footer", () => {
  it("given a footer > then it sits in the same group as the steps", () => {
    // The winner button belongs with the three visually but is not a step, so
    // it shares the group's grid and gap while staying out of the <ol>.
    const { container } = render(
      <QuestStepRail
        steps={questStepStates(complete)}
        activeId="general"
        onSelect={() => {}}
        footer={<button type="button">Winners</button>}
      />,
    );

    const group = container.firstElementChild as HTMLElement;
    const list = group.querySelector("ol");
    const footer = screen.getByRole("button", { name: "Winners" });

    expect(group.className).toContain("grid");
    expect(list).not.toBeNull();
    expect(list?.contains(footer)).toBe(false);
    expect(group.contains(footer)).toBe(true);
  });
});
