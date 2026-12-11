import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DailyBonusCard } from "./DailyBonusCard";
import { DAILY_BONUS_COPY } from "./dailyBonusCopy";

describe("DailyBonusCard", () => {
  it("shows remaining slots and Watch now when the member can still play", () => {
    const onWatch = vi.fn();
    render(
      createElement(DailyBonusCard, {
        dailyCap: 5,
        onWatch,
        remainingToday: 3,
        signedIn: true,
      }),
    );
    expect(screen.getByText(DAILY_BONUS_COPY.title)).toBeTruthy();
    expect(screen.getByText("3 left today")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: DAILY_BONUS_COPY.watch }));
    expect(onWatch).toHaveBeenCalledTimes(1);
  });

  it("hides Watch now while remaining is still unknown", () => {
    render(
      createElement(DailyBonusCard, {
        dailyCap: 5,
        onWatch: vi.fn(),
        remainingToday: null,
        signedIn: true,
      }),
    );
    expect(
      screen.queryByRole("button", { name: DAILY_BONUS_COPY.watch }),
    ).toBeNull();
  });

  it("hides Watch now at the daily cap", () => {
    render(
      createElement(DailyBonusCard, {
        dailyCap: 5,
        remainingToday: 0,
        signedIn: true,
      }),
    );
    expect(screen.getByText(DAILY_BONUS_COPY.cap)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: DAILY_BONUS_COPY.watch }),
    ).toBeNull();
  });

  it("asks a signed-out member to sign in instead of watching", () => {
    render(
      createElement(DailyBonusCard, {
        dailyCap: 5,
        remainingToday: 5,
        signedIn: false,
      }),
    );
    expect(
      screen.getByRole("link", { name: DAILY_BONUS_COPY.signIn }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: DAILY_BONUS_COPY.watch }),
    ).toBeNull();
  });

  it("disables Watch now while an ad is loading", () => {
    const onWatch = vi.fn();
    render(
      createElement(DailyBonusCard, {
        dailyCap: 5,
        onWatch,
        phase: "playing",
        remainingToday: 4,
        signedIn: true,
      }),
    );
    expect(screen.getByText(DAILY_BONUS_COPY.loading)).toBeTruthy();
    const button = screen.getByRole("button", { name: DAILY_BONUS_COPY.loading });
    fireEvent.click(button);
    expect(onWatch).not.toHaveBeenCalled();
  });

  it("says it is checking the points, and stays disabled, while the server confirms a watched ad", () => {
    const onWatch = vi.fn();
    render(
      createElement(DailyBonusCard, {
        dailyCap: 5,
        onWatch,
        phase: "confirming",
        remainingToday: 4,
        signedIn: true,
      }),
    );
    const button = screen.getByRole("button", { name: DAILY_BONUS_COPY.confirming });
    expect(button.textContent).toBe(DAILY_BONUS_COPY.confirming);
    fireEvent.click(button);
    expect(onWatch).not.toHaveBeenCalled();
    expect(screen.queryByText(DAILY_BONUS_COPY.loading)).toBeNull();
  });
});
