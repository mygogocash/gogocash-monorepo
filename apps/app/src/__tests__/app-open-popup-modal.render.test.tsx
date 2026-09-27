import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Linking } from "react-native";

import type { AppOpenPopup } from "@gogocash/contracts";

import { AppOpenPopupModal, appOpenPopupCopy } from "@mobile/components/AppOpenPopupModal";
import { fetchActiveAppOpenPopups } from "@mobile/features/appOpenPopup/appOpenPopupApi";
import { resetAppOpenPopupSessionForTests } from "@mobile/features/appOpenPopup/appOpenPopupSession";
import { readStoredRegion } from "@mobile/i18n/regionStorage";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import {
  claimLaunchOverlay,
  markLaunchRevealed,
  resetLaunchStoreForTests,
} from "@mobile/launch/launchStore";
import {
  isConsentPromptBlocked,
  resetConsentPromptBlockersForTests,
  setConsentPromptBlocker,
} from "@mobile/pdpa/consentPromptBlockers";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

vi.mock("@mobile/features/appOpenPopup/appOpenPopupApi", () => ({
  fetchActiveAppOpenPopups: vi.fn(),
}));

vi.mock("@mobile/i18n/regionStorage", () => ({
  readStoredRegion: vi.fn(async () => null),
}));

const sessionState = vi.hoisted(() => ({
  session: null as { market?: string } | null,
}));

vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({
    getSession: async () => sessionState.session,
  }),
  resetSharedSessionStoreForTests: () => {},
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
    vi.mocked(useReducedMotion).mockReturnValue(false);
    // mockReset (not just a new return value): the module-mock vi.fn is created
    // once for the file, so call history would otherwise accumulate across tests.
    vi.mocked(fetchActiveAppOpenPopups).mockReset();
    vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([]);
    vi.mocked(readStoredRegion).mockReset();
    vi.mocked(readStoredRegion).mockResolvedValue(null);
    sessionState.session = null;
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

  it("given stored region VN > then the fetch includes that region", async () => {
    vi.mocked(readStoredRegion).mockResolvedValue("VN");
    vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([popup()]);

    await mountPopup();

    expect(vi.mocked(fetchActiveAppOpenPopups)).toHaveBeenCalledWith(
      expect.any(String),
      fetch,
      "VN",
    );
  });

  it("given a signed-in VN market and a TH picker > then the fetch uses VN", async () => {
    sessionState.session = { market: "VN" };
    vi.mocked(readStoredRegion).mockResolvedValue("TH");
    vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([popup()]);

    await mountPopup();

    expect(vi.mocked(fetchActiveAppOpenPopups)).toHaveBeenCalledWith(
      expect.any(String),
      fetch,
      "VN",
    );
  });

  it("given stored region TW > then the fetch still runs with TW (API helper omits country)", async () => {
    vi.mocked(readStoredRegion).mockResolvedValue("TW");
    vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([]);

    await mountPopup();

    expect(vi.mocked(fetchActiveAppOpenPopups)).toHaveBeenCalledWith(
      expect.any(String),
      fetch,
      "TW",
    );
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

  it("given reduce-motion is on > then the popup is rendered at full opacity with no entrance animation", async () => {
    vi.mocked(useReducedMotion).mockReturnValue(true);
    vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([popup()]);

    await mountPopup();

    const card = queryModal() as HTMLElement;
    expect(card.style.opacity).toBe("1");
  });

  // Owner default 2026-09-27: the native first-run consent alert waits while
  // this popup is on screen, so the two never stack.
  describe("consent prompt blocker", () => {
    beforeEach(() => {
      resetConsentPromptBlockersForTests();
    });

    it("given a popup on screen > then it holds the consent prompt until it is closed", async () => {
      vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([popup()]);

      await mountPopup();
      expect(queryModal()).not.toBeNull();
      expect(isConsentPromptBlocked()).toBe(true);

      fireEvent.click(screen.getByRole("button", { name: appOpenPopupCopy.closeLabel }));
      await act(async () => {});

      expect(queryModal()).toBeNull();
      expect(isConsentPromptBlocked()).toBe(false);
    });

    it("given no popup to show > then it releases the hold once the fetch settles", async () => {
      vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([]);

      await mountPopup();

      expect(isConsentPromptBlocked()).toBe(false);
    });

    // Android stacks the popup's Dialog over the OS AlertDialog: the consent
    // alert must not open while this popup's fetch may still bring one.
    it("given its fetch in flight > then it holds the consent prompt from mount until the fetch settles with no popup", async () => {
      let answer: (popups: AppOpenPopup[]) => void = () => undefined;
      vi.mocked(fetchActiveAppOpenPopups).mockImplementation(
        () => new Promise((resolve) => {
          answer = resolve;
        }),
      );

      render(createElement(ThemeProvider, {}, createElement(AppOpenPopupModal)));
      // Before the region read has even resolved.
      expect(isConsentPromptBlocked()).toBe(true);
      await act(async () => {});
      expect(vi.mocked(fetchActiveAppOpenPopups)).toHaveBeenCalledTimes(1);
      expect(isConsentPromptBlocked()).toBe(true);

      await act(async () => {
        answer([]);
      });
      expect(isConsentPromptBlocked()).toBe(false);
    });

    it("given the fetch rejects > then the hold is released", async () => {
      vi.mocked(fetchActiveAppOpenPopups).mockRejectedValue(new Error("network down"));

      await mountPopup();

      expect(isConsentPromptBlocked()).toBe(false);
    });

    it("given the session slot was already spent > then a remount releases the hold without fetching", async () => {
      vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([popup()]);
      const first = await mountPopup();
      fireEvent.click(screen.getByRole("button", { name: appOpenPopupCopy.closeLabel }));
      await act(async () => {});
      first.unmount();

      await mountPopup();

      expect(isConsentPromptBlocked()).toBe(false);
      expect(vi.mocked(fetchActiveAppOpenPopups)).toHaveBeenCalledTimes(1);
    });
  });

  // It never lands on top of another prompt: the Terms notice (or anything
  // else reporting to the consent blockers) and the Launch V2 overlay go
  // first. Its own hold never counts against it.
  describe("waits for other prompts and the launch reveal", () => {
    beforeEach(() => {
      resetConsentPromptBlockersForTests();
      resetLaunchStoreForTests();
    });

    afterEach(() => {
      resetLaunchStoreForTests();
    });

    it("given the Terms notice is showing > then it waits, holding the consent prompt, and shows once the notice closes", async () => {
      const termsNotice = {};
      setConsentPromptBlocker(termsNotice, true);
      vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([popup()]);

      await mountPopup();
      expect(queryModal()).toBeNull();

      act(() => setConsentPromptBlocker(termsNotice, false));
      expect(queryModal()).not.toBeNull();
      // Its own hold: the consent alert still waits for this popup.
      expect(isConsentPromptBlocked()).toBe(true);
    });

    it("given the launch overlay has not revealed yet > then it waits for the reveal", async () => {
      claimLaunchOverlay();
      vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([popup()]);

      await mountPopup();
      expect(queryModal()).toBeNull();
      expect(isConsentPromptBlocked()).toBe(true);

      act(() => markLaunchRevealed());
      expect(queryModal()).not.toBeNull();
    });

    it("given duration 3 while covered > then the auto-dismiss clock starts only once it is visible", async () => {
      vi.useFakeTimers();
      const termsNotice = {};
      setConsentPromptBlocker(termsNotice, true);
      vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([popup({ duration: "3" })]);

      await mountPopup();
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      act(() => setConsentPromptBlocker(termsNotice, false));
      expect(queryModal()).not.toBeNull();

      act(() => {
        vi.advanceTimersByTime(2_900);
      });
      expect(queryModal()).not.toBeNull();
      act(() => {
        vi.advanceTimersByTime(100);
      });
      expect(queryModal()).toBeNull();
      expect(isConsentPromptBlocked()).toBe(false);
    });

    it("given a popup with no artwork ahead of one with artwork > then the one with artwork still gets its turn", async () => {
      vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([
        popup({ id: "blank", imageDesktop: "", imageMobile: "", duration: "3" }),
        popup({ id: "art", order: 2 }),
      ]);

      await mountPopup();

      expect(queryModal()).not.toBeNull();
      expect(isConsentPromptBlocked()).toBe(true);
    });

    it("given it is already on screen > then a later hold (a Terms status re-poll) does not hide it", async () => {
      vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([popup()]);

      await mountPopup();
      expect(queryModal()).not.toBeNull();

      const rePoll = {};
      act(() => setConsentPromptBlocker(rePoll, true));
      expect(queryModal()).not.toBeNull();
      act(() => setConsentPromptBlocker(rePoll, false));
      expect(queryModal()).not.toBeNull();
    });

    it("given the popup unmounts while showing > then the hold is released", async () => {
      vi.mocked(fetchActiveAppOpenPopups).mockResolvedValue([popup()]);

      const view = await mountPopup();
      expect(isConsentPromptBlocked()).toBe(true);
      view.unmount();

      expect(isConsentPromptBlocked()).toBe(false);
    });
  });
});
