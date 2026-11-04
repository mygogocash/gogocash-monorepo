import { createElement } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The "money landed" beat (haptic language, owner 2026-10-24): a reward figure
 * (Quest points) that counts up to a rise plays `rewardLanded` once, on the
 * frame the count lands, so the haptic sits on the visual peak. Never on first
 * sight, never for a fall, never for a figure the member is typing or picking
 * (`instant`, or no `reward`), and once per landing however often the target
 * moved on the way. Haptics are not motion, so Reduce Motion keeps the beat.
 */

const motionState = vi.hoisted(() => ({ reduced: false }));
vi.mock("@mobile/hooks/useReducedMotion", () => ({ useReducedMotion: () => motionState.reduced }));

const playHaptic = vi.hoisted(() => vi.fn());
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic }));

const { useCountUp } = await import("@mobile/design/guide/useCountUp");
const { GuideAnimatedNumber } = await import("@mobile/design/guide/GuideAnimatedNumber");

/** The hook bare, for the options GuideAnimatedNumber does not pass (`instant`). */
function Figure({ instant = false, reward = false, value }: { instant?: boolean; reward?: boolean; value: number }) {
  const count = useCountUp(value, { instant, reward });
  return createElement("span", { "data-testid": "figure" }, String(count.value));
}

const figure = () => screen.getByTestId("figure").textContent;
const landed = (text: string) => waitFor(() => expect(figure()).toBe(text), { timeout: 3000 });

beforeEach(() => {
  motionState.reduced = false;
  playHaptic.mockReset();
});

describe("useCountUp reward > rewardLanded once, as a real rise lands", () => {
  it("first sight > counts in from 0 without a haptic (nothing rose that the member saw)", async () => {
    render(createElement(Figure, { reward: true, value: 1250 }));
    await landed("1250");

    expect(playHaptic).not.toHaveBeenCalled();
  });

  it("a rise from a figure the member saw > nothing while it counts, one rewardLanded when it lands", async () => {
    const view = render(createElement(Figure, { reward: true, value: 1250 }));
    await landed("1250");

    view.rerender(createElement(Figure, { reward: true, value: 1300 }));
    expect(figure()).not.toBe("1300");
    expect(playHaptic).not.toHaveBeenCalled();

    await landed("1300");
    expect(playHaptic.mock.calls).toEqual([["rewardLanded"]]);
  });

  it("the target moves on mid-count > still one rewardLanded, at the final landing", async () => {
    const view = render(createElement(Figure, { reward: true, value: 1250 }));
    await landed("1250");

    view.rerender(createElement(Figure, { reward: true, value: 1300 }));
    view.rerender(createElement(Figure, { reward: true, value: 1400 }));
    await landed("1400");

    expect(playHaptic.mock.calls).toEqual([["rewardLanded"]]);
  });

  it("a fall > counts down silently", async () => {
    const view = render(createElement(Figure, { reward: true, value: 1250 }));
    await landed("1250");

    view.rerender(createElement(Figure, { reward: true, value: 1200 }));
    await landed("1200");

    expect(playHaptic).not.toHaveBeenCalled();
  });

  it("instant (a figure the member types) > shows each value at once, silently, even when it rises", async () => {
    const view = render(createElement(Figure, { instant: true, reward: true, value: 1250 }));
    expect(figure()).toBe("1250");

    view.rerender(createElement(Figure, { instant: true, reward: true, value: 1300 }));
    expect(figure()).toBe("1300");

    expect(playHaptic).not.toHaveBeenCalled();
  });

  it("not a reward figure (the Withdraw chip counts with instant off) > a rise lands silently", async () => {
    const view = render(createElement(Figure, { value: 100 }));
    await landed("100");

    view.rerender(createElement(Figure, { value: 500 }));
    await landed("500");

    expect(playHaptic).not.toHaveBeenCalled();
  });

  it("Reduce Motion > the rise shows at once, and the reward still plays once (haptics are not motion)", () => {
    motionState.reduced = true;
    const view = render(createElement(Figure, { reward: true, value: 1250 }));
    expect(figure()).toBe("1250");
    expect(playHaptic).not.toHaveBeenCalled();

    view.rerender(createElement(Figure, { reward: true, value: 1300 }));

    expect(figure()).toBe("1300");
    expect(playHaptic.mock.calls).toEqual([["rewardLanded"]]);
  });

  it("GuideAnimatedNumber passes `reward` through > a rise on the figure plays the beat once", async () => {
    const view = render(createElement(GuideAnimatedNumber, { reward: true, size: 20, testID: "count", value: 1250 }));
    await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("1,250"), { timeout: 3000 });

    view.rerender(createElement(GuideAnimatedNumber, { reward: true, size: 20, testID: "count", value: 1300 }));
    await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("1,300"), { timeout: 3000 });

    expect(playHaptic.mock.calls).toEqual([["rewardLanded"]]);
  });
});
