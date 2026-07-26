import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Linking } from "react-native";

import type { AppOpenPopup } from "@gogocash/contracts";

import { AppOpenPopupModal, appOpenPopupCopy } from "@mobile/components/AppOpenPopupModal";
import { fetchActiveAppOpenPopups } from "@mobile/features/appOpenPopup/appOpenPopupApi";
import { resetAppOpenPopupSessionForTests } from "@mobile/features/appOpenPopup/appOpenPopupSession";
import {
  consumeIntroModalPending,
  markIntroModalPending,
  resetIntroModalSessionForTests,
  setIntroModalOnScreen,
} from "@mobile/features/introModal/introModalSession";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

vi.mock("@mobile/features/appOpenPopup/appOpenPopupApi", () => ({
  fetchActiveAppOpenPopups: vi.fn(),
}));

vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: vi.fn(() => false),
}));

function popup(overrides: Partial<AppOpenPopup> = {}): AppOpenPopup {
  return {
    id: "p1",
    order: 1,
    imageDesktop: "https://media.gogocash.co/popups/wide.png",
    imageMobile: "https://media.gogocash.co/popups/tall.png",
    link: "",
    duration: "until_close",
    startDate: "",
    endForever: true,
    endDate: "",
    enabled: true,
    ...overrides,
  };
}

/** Mounts the modal and flushes the cold-start fetch. */
async function mountPopup() {
  const view = render(createElement(ThemeProvider, {}, createElement(AppOpenPopupModal)));
  await act(async () => {});
  return view;
}

function queryModal() {
  return screen.queryByLabelText(appOpenPopupCopy.modalLabel);
}

describe("AppOpenPopupModal", () => {
  beforeEach(() => {
    resetAppOpenPopupSessionForTests();
    resetIntroModalSessionForTests();
    vi.mocked(useReducedMotion).mockReturnValue(false);
    // mockReset (not just a new return value): the module-mock vi.fn is created
    // once for the file, so call history would otherwise accumulate across tests.
    vi.mocked(fetchActiveAppOpenPopups).mockReset();
    vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("given a configured popup > then renders it as a labelled alert with a labelled close control", async () => {
    vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([popup()]);

    await mountPopup();

    expect(queryModal()).not.toBeNull();
    expect(screen.getByRole("button", { name: appOpenPopupCopy.closeLabel })).toBeTruthy();
  });

  it("given duration 3 > then it is still up at 2.9s and gone at 3.0s", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([popup({ duration: "3" })]);

    await mountPopup();
    expect(queryModal()).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(2_900);
    });
    expect(queryModal()).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(queryModal()).toBeNull();
  });

  it("given duration 5 > then it is still up at 4.9s and gone at 5.0s", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([popup({ duration: "5" })]);

    await mountPopup();

    act(() => {
      vi.advanceTimersByTime(4_900);
    });
    expect(queryModal()).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(queryModal()).toBeNull();
  });

  it("given duration until_close > then it never auto-dismisses", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([popup({ duration: "until_close" })]);

    await mountPopup();

    act(() => {
      vi.advanceTimersByTime(600_000);
    });

    expect(queryModal()).not.toBeNull();
  });

  // A modal a user cannot close is a trap — the close control is unconditional.
  for (const duration of ["3", "5", "until_close"] as const) {
    it(`given duration ${duration} > then the close control dismisses it immediately`, async () => {
      vi.useFakeTimers();
      vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([popup({ duration })]);

      await mountPopup();

      fireEvent.click(screen.getByRole("button", { name: appOpenPopupCopy.closeLabel }));

      expect(queryModal()).toBeNull();
    });
  }

  it("given two popups > then the second is shown only after the first is dismissed", async () => {
    vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([
      popup({ id: "first", order: 1, link: "https://gogocash.co/one" }),
      popup({ id: "second", order: 2 }),
    ]);
    const openUrl = vi.spyOn(Linking, "openURL").mockResolvedValue(true);

    await mountPopup();

    // First popup is clickable, so its artwork carries the open control.
    expect(screen.queryByRole("button", { name: appOpenPopupCopy.openLabel })).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: appOpenPopupCopy.closeLabel }));

    // Second popup has no link, so no open control — but it IS on screen.
    expect(queryModal()).not.toBeNull();
    expect(screen.queryByRole("button", { name: appOpenPopupCopy.openLabel })).toBeNull();
    expect(openUrl).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: appOpenPopupCopy.closeLabel }));
    expect(queryModal()).toBeNull();
  });

  it("given a non-empty link > then tapping the artwork navigates there and closes the popup", async () => {
    vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([
      popup({ link: "https://gogocash.co/promo" }),
    ]);
    const openUrl = vi.spyOn(Linking, "openURL").mockResolvedValue(true);

    await mountPopup();
    fireEvent.click(screen.getByRole("button", { name: appOpenPopupCopy.openLabel }));

    expect(openUrl).toHaveBeenCalledWith("https://gogocash.co/promo");
    expect(queryModal()).toBeNull();
  });

  it("given an empty link > then the artwork is not clickable", async () => {
    vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([popup({ link: "" })]);
    const openUrl = vi.spyOn(Linking, "openURL").mockResolvedValue(true);

    await mountPopup();

    expect(screen.queryByRole("button", { name: appOpenPopupCopy.openLabel })).toBeNull();
    fireEvent.click(queryModal() as HTMLElement);
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("given a non-http link that slipped through > then it is not opened", async () => {
    vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([
      popup({ link: "javascript:alert(1)" }),
    ]);
    const openUrl = vi.spyOn(Linking, "openURL").mockResolvedValue(true);

    await mountPopup();

    expect(screen.queryByRole("button", { name: appOpenPopupCopy.openLabel })).toBeNull();
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("given no popups are configured > then it renders nothing", async () => {
    vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([]);

    const { container } = await mountPopup();

    expect(queryModal()).toBeNull();
    expect(container.innerHTML).toBe("");
  });

  // Highest-risk path: this runs on every cold start for every user.
  it("given the popup fetch rejects outright > then it renders nothing and does not throw", async () => {
    vi.mocked(fetchActiveAppOpenPopups).mockRejectedValue(new Error("network down"));

    const { container } = await mountPopup();

    expect(queryModal()).toBeNull();
    expect(container.innerHTML).toBe("");
  });

  it("given the popup set was already shown this session > then a remount renders nothing", async () => {
    vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([popup()]);

    const first = await mountPopup();
    expect(queryModal()).not.toBeNull();
    first.unmount();

    await mountPopup();

    expect(queryModal()).toBeNull();
    expect(vi.mocked(fetchActiveAppOpenPopups)).toHaveBeenCalledTimes(1);
  });

  it("given the intro modal owns the screen > then the popup waits and shows once the intro is gone", async () => {
    vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([popup()]);
    markIntroModalPending();

    await mountPopup();
    expect(queryModal()).toBeNull();

    // Exactly what IntroAfterLoginModal does on mount: consume the pending
    // flag, then publish itself visible.
    act(() => {
      consumeIntroModalPending();
      setIntroModalOnScreen(true);
    });
    expect(queryModal()).toBeNull();

    act(() => {
      setIntroModalOnScreen(false);
    });
    expect(queryModal()).not.toBeNull();
  });

  it("given reduce-motion is on > then the popup is rendered at full opacity with no entrance animation", async () => {
    vi.mocked(useReducedMotion).mockReturnValue(true);
    vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([popup()]);

    await mountPopup();

    const card = queryModal() as HTMLElement;
    expect(card.style.opacity).toBe("1");
  });
});
