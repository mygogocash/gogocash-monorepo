import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #6058 task 4: the app's one stepper is the Spend date picker's month arrows.
 * Every step ticks `stepTick`; a press that cannot step (the next arrow on the
 * latest month) plays `stepLimit` instead and moves nothing. Only the policy
 * MOMENT is observed: `stepTick` and `segmentChange` share the `valueChanged`
 * kind, so an engine stub could not tell them apart.
 *
 * The next arrow stays pressable at its limit on a phone, and keeps its plain
 * `disabled` on the web (no haptic there, and RN Web's aria-disabled and tab
 * order come from `disabled`), so the platform is switchable here.
 */
const playHaptic = vi.hoisted(() => vi.fn());
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic }));

const platform = vi.hoisted(() => ({ os: "ios" }));
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    Platform: {
      ...actual.Platform,
      get OS() {
        return platform.os;
      },
    },
  };
});

import { SpendDatePicker } from "@mobile/components/SpendDatePicker";

beforeEach(() => {
  playHaptic.mockClear();
  platform.os = "ios";
});

async function openCalendar(value = "2026-11-05", today = "2026-11-10") {
  const onChange = vi.fn();
  render(createElement(SpendDatePicker, { onChange, today, value }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Pick another date" }));
  });
  // The calendar opens once the field has been measured; RNW's Modal wrapper is
  // a dialog too, so wait on the arrow rather than on a role that matches twice.
  await screen.findByRole("button", { name: "Previous month" });
  return onChange;
}

describe("SpendDatePicker month arrows on a phone", () => {
  it("next month > given the calendar is on the latest month > then it plays stepLimit and stays put", async () => {
    await openCalendar();

    fireEvent.click(screen.getByRole("button", { name: "Next month" }));

    expect(playHaptic.mock.calls).toEqual([["stepLimit"]]);
    expect(screen.getByText("November 2026")).toBeTruthy();
  });

  it("previous month > given a step back > then stepTick, and the step forward is a tick until the latest month stops it", async () => {
    await openCalendar();

    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(screen.getByText("October 2026")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    expect(screen.getByText("November 2026")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Next month" }));

    expect(playHaptic.mock.calls).toEqual([["stepTick"], ["stepTick"], ["stepLimit"]]);
  });

  it("previous month > given any number of steps back > then every one ticks (it has no floor)", async () => {
    await openCalendar();

    for (let step = 0; step < 5; step += 1) {
      fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    }

    expect(playHaptic.mock.calls).toEqual(Array.from({ length: 5 }, () => ["stepTick"]));
    expect(screen.getByText("June 2026")).toBeTruthy();
  });

  it("month list > given another month > then one segmentChange, and the month already shown is silent", async () => {
    await openCalendar();
    fireEvent.click(screen.getByRole("button", { name: "Choose a month" }));

    fireEvent.click(screen.getByText("September 2026"));
    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);

    playHaptic.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Choose a month" }));
    // The header names the month on show as well as the list, so take the list's cell (the later one).
    const septembers = screen.getAllByText("September 2026");
    fireEvent.click(septembers[septembers.length - 1] as HTMLElement);
    expect(playHaptic).not.toHaveBeenCalled();
  });

  it("day > given another day > then one segmentChange and the day is reported", async () => {
    const onChange = await openCalendar();

    fireEvent.click(screen.getByRole("button", { name: "2026-11-03" }));

    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);
    expect(onChange).toHaveBeenCalledWith("2026-11-03");
  });

  it("day > given the day already chosen > then nothing is felt", async () => {
    await openCalendar();

    fireEvent.click(screen.getByRole("button", { name: "2026-11-05" }));

    expect(playHaptic).not.toHaveBeenCalled();
  });
});

describe("SpendDatePicker month arrows on the web", () => {
  beforeEach(() => {
    platform.os = "web";
  });

  it("next month > given the latest month > then the arrow is disabled as it always was: aria-disabled, and a press does nothing", async () => {
    await openCalendar();
    const next = screen.getByRole("button", { name: "Next month" });

    expect(next.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(next);

    expect(playHaptic).not.toHaveBeenCalled();
    expect(screen.getByText("November 2026")).toBeTruthy();
  });

  it("next month > given an earlier month > then the arrow is live and steps", async () => {
    await openCalendar("2026-10-05");
    const next = screen.getByRole("button", { name: "Next month" });

    expect(next.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(next);

    expect(screen.getByText("November 2026")).toBeTruthy();
  });
});
