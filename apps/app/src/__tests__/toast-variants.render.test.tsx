import { createElement, useEffect } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// #1868 — the toast gained two things the conformance pass called for: a
// variant (success / error / info) and tap-to-dismiss. Both are render-suite
// concerns: Toast.tsx imports react-native (aliased to react-native-web here).
//
// useReducedMotion is mocked for the same reason toast.render.test.tsx mocks it
// — A1's async AccessibilityInfo plumbing is not what these tests are about, and
// MotionPressable reads the same hook.
let reduceMotionFlag = false;
vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => reduceMotionFlag,
}));

import { lightColors } from "@mobile/theme/colorPalettes";
import type { ToastOptions, ToastVariant } from "@mobile/hooks/useToast";

const { ToastProvider, TOAST_DEFAULT_DURATION_MS, TOAST_LONG_DURATION_MS } =
  await import("@mobile/components/Toast");
const { useToast } = await import("@mobile/hooks/useToast");

function ShowOnce({
  message,
  variant,
}: {
  message: string;
  variant?: ToastVariant;
}) {
  const { show } = useToast();
  useEffect(() => {
    show(message, variant ? { variant } : undefined);
    // show is stable (useCallback in the provider); run-once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

function showToast(message: string, variant?: ToastVariant) {
  // `act` returns void, so capture the render result from inside it.
  let view!: ReturnType<typeof render>;
  act(() => {
    view = render(
      createElement(
        ToastProvider,
        {},
        createElement(ShowOnce, { message, variant }),
      ),
    );
  });
  return view;
}

beforeEach(() => {
  reduceMotionFlag = false;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

/** `#RRGGBB` -> the `rgba(r, g, b, 1.00)` string react-native-web computes to. */
function toRgba(hex: string): string {
  const value = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((offset) =>
    parseInt(value.slice(offset, offset + 2), 16),
  );
  return `rgba(${r}, ${g}, ${b}, 1.00)`;
}

function paintedSurface(): string {
  return getComputedStyle(screen.getByTestId("toast-pill")).backgroundColor;
}

describe("toast variants (#1868)", () => {
  // The tests run against the light palette (no ThemeProvider override), which
  // is the harder half: `accent` and `link` are the tokens whose brand-green
  // alternatives fail in light mode specifically. Both themes are measured for
  // contrast in toast-contrast.test.ts; here we prove the variant reaches the
  // paint at all, and reaches the SAME token that test measured.
  it.each([
    ["success", lightColors.accent],
    ["error", lightColors.danger],
    ["info", lightColors.link],
  ] as const)("paints the %s pill on its own surface", (variant, expected) => {
    showToast("Message", variant);
    expect(paintedSurface()).toBe(toRgba(expected));
  });

  it("never paints a variant on brand green", () => {
    // The trap this guards: `primary` is the obvious choice for a success
    // toast and measures 1.84:1 against the light-mode label.
    showToast("Message", "success");
    expect(paintedSurface()).not.toBe(toRgba(lightColors.primary));
    expect(paintedSurface()).not.toBe(toRgba(lightColors.primaryDark));
  });

  it("keeps the default (no variant) pill on the neutral ink surface", () => {
    const neutral = showToast("Message");
    expect(paintedSurface()).toBe(toRgba(lightColors.ink));
    neutral.unmount();

    // An explicit "neutral" must be the same pill as omitting the option, or
    // the default is a fourth, undocumented look.
    showToast("Message", "neutral");
    expect(paintedSurface()).toBe(toRgba(lightColors.ink));
  });

  it("still announces through the polite live region on a variant toast", () => {
    // The announce contract (#1421 / A7) must survive the pill becoming a
    // pressable: the accessible text is still the message, not the button.
    showToast("Could not save", "error");
    const liveRegion = document.querySelector('[aria-live="polite"]');
    expect(liveRegion).not.toBeNull();
    expect(liveRegion?.textContent).toContain("Could not save");
  });

  it("gives an error toast the longer dwell without an explicit durationMs", () => {
    showToast("Could not save", "error");

    act(() => {
      vi.advanceTimersByTime(TOAST_DEFAULT_DURATION_MS + 1);
    });
    // A failure needs longer to read than a "Copied!" confirmation.
    expect(screen.getByText("Could not save")).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(
        TOAST_LONG_DURATION_MS - TOAST_DEFAULT_DURATION_MS + 1,
      );
    });
    expect(screen.queryByText("Could not save")).toBeNull();
  });
});

describe("toast tap-to-dismiss (#1868)", () => {
  it("clears the toast when the pill is tapped", () => {
    showToast("Copied!");
    expect(screen.getByText("Copied!")).toBeTruthy();

    act(() => {
      fireEvent.click(screen.getByTestId("toast-pill"));
    });

    expect(screen.queryByText("Copied!")).toBeNull();
  });

  it("cancels the auto-dismiss timer so a later show is not swallowed", () => {
    // The bug this guards: dismissing without clearing the timer leaves a
    // pending callback that fires mid-dwell and closes the NEXT toast early.
    showToast("Copied!");
    act(() => {
      fireEvent.click(screen.getByTestId("toast-pill"));
    });

    act(() => {
      vi.advanceTimersByTime(TOAST_DEFAULT_DURATION_MS * 4);
    });
    expect(screen.queryByText("Copied!")).toBeNull();
  });

  it("exposes the pill as a button so the affordance is not mouse-only", () => {
    showToast("Copied!");
    const pill = screen.getByTestId("toast-pill");
    expect(pill.getAttribute("role")).toBe("button");
  });

  it("paints the pill at or above the tap-target floor", () => {
    // react-native-web ignores hitSlop (theme/tapTarget.ts:8-10), so on web the
    // PAINTED box is the whole tap target. A style on a wrapper would not count.
    showToast("Copied!");
    const pill = screen.getByTestId("toast-pill");
    const minHeight = getComputedStyle(pill).minHeight;
    expect(minHeight).toBe("24px");
  });

  it("lets touches reach app content around the pill", () => {
    // The overlay spans the screen width. `box-none` is what keeps it from
    // swallowing every tap in that band while still letting the pill be tapped.
    showToast("Copied!");
    const pill = screen.getByTestId("toast-pill");
    const overlay = pill.parentElement?.parentElement;
    expect(overlay).not.toBeNull();
    expect(getComputedStyle(overlay as Element).pointerEvents).toBe("none");
  });
});

function ShowWith({ message, options }: { message: string; options: ToastOptions }) {
  const { show } = useToast();
  useEffect(() => {
    show(message, options);
    // show is stable (useCallback in the provider); run-once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

function showRichToast(message: string, options: ToastOptions) {
  let view!: ReturnType<typeof render>;
  act(() => {
    view = render(createElement(ToastProvider, {}, createElement(ShowWith, { message, options })));
  });
  return view;
}

describe("toast detail line and icon (rewarded ads, 11 Dec 2026)", () => {
  const TITLE = "Still checking your bonus points";
  const DETAIL = "Your total updates once the ad is confirmed.";

  it("lays the detail out under the title, left-aligned, and both words name the pill", () => {
    showRichToast(TITLE, { detail: DETAIL, icon: "pending" });
    const pill = screen.getByTestId("toast-pill");
    const title = within(pill).getByText(TITLE);
    const detail = within(pill).getByText(DETAIL);
    expect(getComputedStyle(title).textAlign).toBe("left");
    expect(getComputedStyle(detail).textAlign).toBe("left");
    // No accessibilityLabel on the pill, so the alert reads both lines.
    expect(pill.getAttribute("aria-label")).toBeNull();
    expect(pill.textContent).toBe(`${TITLE}${DETAIL}`);
  });

  it("paints the title and detail in the one label colour the contrast test measures", () => {
    showRichToast(TITLE, { detail: DETAIL, icon: "pending", variant: "success" });
    const label = toRgba(lightColors.background);
    expect(getComputedStyle(screen.getByText(TITLE)).color).toBe(label);
    expect(getComputedStyle(screen.getByText(DETAIL)).color).toBe(label);
    expect(paintedSurface()).toBe(toRgba(lightColors.accent));
  });

  it("gives a toast with a detail line the longer dwell, so there is time to read it", () => {
    showRichToast(TITLE, { detail: DETAIL });
    act(() => {
      vi.advanceTimersByTime(TOAST_DEFAULT_DURATION_MS + 1);
    });
    expect(screen.queryByText(TITLE)).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(TOAST_LONG_DURATION_MS - TOAST_DEFAULT_DURATION_MS + 1);
    });
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it("keeps an icon-only toast on the short dwell", () => {
    showRichToast("+1 bonus point added", { icon: "points", variant: "success" });
    act(() => {
      vi.advanceTimersByTime(TOAST_DEFAULT_DURATION_MS + 1);
    });
    expect(screen.queryByText("+1 bonus point added")).toBeNull();
  });

  it("keeps every toast shown without them on the centred single line", () => {
    showToast("Copied!");
    expect(getComputedStyle(screen.getByText("Copied!")).textAlign).toBe("center");
  });
});
