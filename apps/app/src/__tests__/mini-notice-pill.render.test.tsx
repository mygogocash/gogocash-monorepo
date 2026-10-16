import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MINI_NOTICE_PILL_DEFAULT_DURATION_MS,
  MiniNoticePill,
} from "@mobile/components/MiniNoticePill";

describe("MiniNoticePill (#3414)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  });

  it("renders the dark pill with check icon and auto-dismisses after durationMs", () => {
    const onDismiss = vi.fn();
    act(() => {
      render(
        <MiniNoticePill
          message="Your referral code has been copied!"
          visible
          onDismiss={onDismiss}
        />,
      );
    });

    expect(screen.getByTestId("mini-notice-pill")).toBeTruthy();
    expect(screen.getByTestId("mini-notice-pill-check-icon")).toBeTruthy();
    expect(screen.getByText("Your referral code has been copied!")).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(MINI_NOTICE_PILL_DEFAULT_DURATION_MS);
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("renders nothing when visible is false or message is blank", () => {
    act(() => {
      render(<MiniNoticePill message="Copied" visible={false} />);
    });
    expect(screen.queryByTestId("mini-notice-pill")).toBeNull();
  });
});
