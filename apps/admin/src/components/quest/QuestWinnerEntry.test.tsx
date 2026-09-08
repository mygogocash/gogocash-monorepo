// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import QuestWinnerEntry from "./QuestWinnerEntry";
import { questWinnerGate } from "./questWinnerGate";

/**
 * The way into the winner list, sitting under the three setup steps rather
 * than beside them: setting a round up and reading what it did are different
 * jobs, and only one of them is a step.
 */
const august = {
  startDate: "2026-07-31T17:01:00.000Z",
  endDate: "2026-08-31T16:59:00.000Z",
  rewardDistributionDelayDays: 7,
};

const gateAt = (iso: string) =>
  questWinnerGate({ ...august, now: new Date(iso) });

afterEach(cleanup);

describe("QuestWinnerEntry", () => {
  it("given a settling round > then it says when the list opens", () => {
    render(
      <QuestWinnerEntry
        gate={gateAt("2026-09-03T00:00:00Z")}
        active={false}
        onOpen={vi.fn()}
      />,
    );

    expect(screen.getByText(/still settling/i)).toBeTruthy();
    // The operator's actual question is "when can I announce", so the date is
    // on the screen rather than in a tooltip. Asserted as a shape, not a
    // literal, because the house dd/mm/yyyy renders in the reader's timezone.
    expect(screen.getByText(/opens/i).textContent).toMatch(
      /\d{2}\/\d{2}\/\d{4}/,
    );
  });

  it("given a settling round > then the way in is still available", () => {
    // Shut is about contact details, not about the screen. Locking the button
    // would leave an operator no way to see that the round is settling.
    const onOpen = vi.fn();
    render(
      <QuestWinnerEntry
        gate={gateAt("2026-09-03T00:00:00Z")}
        active={false}
        onOpen={onOpen}
      />,
    );

    const button = screen.getByRole("button", { name: /winners/i });
    expect(button.hasAttribute("disabled")).toBe(false);
  });

  it("given a final round > then it says it is safe to announce", () => {
    render(
      <QuestWinnerEntry
        gate={gateAt("2026-09-08T00:00:00Z")}
        active={false}
        onOpen={vi.fn()}
      />,
    );

    expect(screen.getByText(/safe to announce/i)).toBeTruthy();
    expect(screen.queryByText(/opens/i)).toBeNull();
  });

  it("given a running round > then it warns the standings will still move", () => {
    render(
      <QuestWinnerEntry
        gate={gateAt("2026-08-15T00:00:00Z")}
        active={false}
        onOpen={vi.fn()}
      />,
    );

    expect(screen.getByText(/still running/i)).toBeTruthy();
  });

  it("given a round that has not finished > then the button waits", () => {
    // Two icons, one question: is this round done. The hourglass says no.
    render(
      <QuestWinnerEntry
        gate={gateAt("2026-08-15T00:00:00Z")}
        active={false}
        onOpen={vi.fn()}
      />,
    );

    expect(screen.getByText("\u23F3")).toBeTruthy();
    expect(screen.queryByText("\uD83C\uDFC6")).toBeNull();
  });

  it("given a round whose winners are final > then the button shows the trophy", () => {
    render(
      <QuestWinnerEntry
        gate={gateAt("2026-09-08T00:00:00Z")}
        active={false}
        onOpen={vi.fn()}
      />,
    );

    expect(screen.getByText("\uD83C\uDFC6")).toBeTruthy();
    expect(screen.queryByText("\u23F3")).toBeNull();
  });

  it("given the entry > then it is a single button, not a heading beside one", () => {
    // The whole point of this shape: one clickable thing that states itself.
    const { container } = render(
      <QuestWinnerEntry
        gate={gateAt("2026-09-08T00:00:00Z")}
        active={false}
        onOpen={vi.fn()}
      />,
    );

    expect(container.querySelectorAll("button")).toHaveLength(1);
    expect(container.querySelector("h1,h2,h3,h4,h5,h6")).toBeNull();
  });

  it("given the entry > then the button is the whole thing, with no block around it", () => {
    // It lives inside the step group now, so it brings no separator or spacing
    // of its own — the group owns both.
    const { container } = render(
      <QuestWinnerEntry
        gate={gateAt("2026-09-08T00:00:00Z")}
        active={false}
        onOpen={vi.fn()}
      />,
    );

    expect(container.firstElementChild?.tagName).toBe("BUTTON");
  });

  it("given the operator clicks > then it asks to open the winner list", async () => {
    const onOpen = vi.fn();
    render(
      <QuestWinnerEntry
        gate={gateAt("2026-09-08T00:00:00Z")}
        active={false}
        onOpen={onOpen}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: /winners/i }));

    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("given the winner list is already showing > then the entry marks itself current", () => {
    render(
      <QuestWinnerEntry
        gate={gateAt("2026-09-08T00:00:00Z")}
        active
        onOpen={vi.fn()}
      />,
    );

    expect(
      screen
        .getByRole("button", { name: /winners/i })
        .getAttribute("aria-current"),
    ).toBe("page");
  });
});
