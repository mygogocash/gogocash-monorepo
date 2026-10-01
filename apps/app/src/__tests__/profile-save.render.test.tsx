import { createElement, Profiler } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MobileSession } from "@mobile/auth/session";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const put = vi.fn();
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ get: vi.fn(), post: vi.fn(), put }),
  resetSharedMobileApiClientForTests: () => {},
}));

import { ApiError } from "@mobile/api/client";
import { ToastProvider } from "@mobile/components/Toast";
import { ProfileInfoPanel } from "@mobile/components/ProfileInfoPanel";
const session = {
  _id: "user-1",
  access_token: "token",
  email: "member@example.test",
  username: "Member",
} as unknown as MobileSession;

const otherSession = {
  _id: "user-2",
  access_token: "other-token",
  email: "other@example.test",
  username: "Other member",
} as unknown as MobileSession;

const panel = (value: MobileSession) =>
  createElement(
    ToastProvider,
    {},
    createElement(ProfileInfoPanel, { session: value }),
  );

const renderPanel = () => render(panel(session));

const updatedProfile = (
  accountId: string,
  username: string,
  legalAddress: string,
) => ({
  _id: accountId,
  legal_address: legalAddress,
  provider: "phone",
  username,
});

const edit = () => fireEvent.click(screen.getByText("Edit"));
const save = () => fireEvent.click(screen.getByText("Save"));
const type = (placeholder: string, value: string) =>
  fireEvent.change(screen.getByPlaceholderText(placeholder), {
    target: { value },
  });

beforeEach(() => {
  put.mockReset();
  put.mockImplementation(
    (_path: string, body: { legal_address?: string; username?: string }) =>
      Promise.resolve(
        updatedProfile(
          "user-1",
          body.username ?? "Member",
          body.legal_address ?? "",
        ),
      ),
  );
  vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "fixtures");
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Before this, Save validated and then printed "Personal information updated
 * successfully!" without ever calling the API — every edit was silently lost on
 * reload. These cases pin that the message now follows a real 2xx, and that a
 * failure is reported instead of being dressed up as success.
 */
describe("Personal Information — Save actually persists", () => {
  it("given an edited field > then it PUTs /user/profile", async () => {
    renderPanel();
    edit();
    type("Legal Address", "12 Sukhumvit");
    save();

    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    const [path, body] = put.mock.calls[0];
    expect(path).toBe("/user/profile");
    expect(body).toEqual({ legal_address: "12 Sukhumvit" });
    expect(put.mock.calls[0][3]).toEqual({
      expectedSessionIdentity: {
        accessToken: "token",
        accountId: "user-1",
      },
    });
  });

  it("sends the region fields the postcode derived", async () => {
    renderPanel();
    edit();
    fireEvent.click(screen.getByLabelText("Country"));
    fireEvent.click(await screen.findByText("Thailand"));
    await waitFor(() =>
      expect(screen.getByLabelText("Country").textContent).toContain(
        "Thailand",
      ),
    );
    type("Zip Code", "50000");
    await waitFor(() => {
      expect(screen.getByLabelText("State").textContent).toContain(
        "Chiang Mai",
      );
    });
    save();

    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put.mock.calls[0][1]).toMatchObject({
      city: "Mueang Chiang Mai",
      state: "Chiang Mai",
      zip: "50000",
    });
  });

  it("only reports success after the request resolves", async () => {
    let release: () => void = () => undefined;
    put.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve(updatedProfile("user-1", "Member", "12 Sukhumvit"));
        }),
    );
    renderPanel();
    edit();
    type("Legal Address", "12 Sukhumvit");
    save();

    await waitFor(() => expect(put).toHaveBeenCalled());
    // still in flight — no success claim yet
    expect(screen.queryByText(/updated successfully/i)).toBeNull();

    release();
    expect(await screen.findByText(/updated successfully/i)).toBeTruthy();
  });

  it("freezes editable fields while the request is pending", async () => {
    let release: () => void = () => undefined;
    put.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve(updatedProfile("user-1", "Member", "12 Sukhumvit"));
        }),
    );
    renderPanel();
    edit();
    type("Legal Address", "12 Sukhumvit");
    save();

    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    const address = screen.getByPlaceholderText(
      "Legal Address",
    ) as HTMLInputElement;
    expect(address.readOnly).toBe(true);
    expect(address.value).toBe("12 Sukhumvit");

    release();
    expect(await screen.findByText(/updated successfully/i)).toBeTruthy();
    expect(screen.getByText("12 Sukhumvit")).toBeTruthy();
  });

  it("drops an unsaved form when the active account changes", async () => {
    const view = renderPanel();
    edit();
    type("Legal Address", "12 Account A Road");

    view.rerender(panel(otherSession));

    await waitFor(() => expect(screen.getByText("Edit")).toBeTruthy());
    expect(screen.queryByText("12 Account A Road")).toBeNull();
    expect(put).not.toHaveBeenCalled();
  });

  it("never commits account A PII when the active account switches to B", () => {
    const committedText: string[] = [];
    const profiledPanel = (value: MobileSession) =>
      createElement(
        Profiler,
        {
          id: "profile-info",
          onRender: () => committedText.push(document.body.textContent ?? ""),
        },
        panel(value),
      );
    const view = render(profiledPanel(session));
    edit();
    type("Legal Address", "12 Account A Road");
    const commitsBeforeSwitch = committedText.length;

    view.rerender(profiledPanel(otherSession));

    const switchCommits = committedText.slice(commitsBeforeSwitch);
    expect(switchCommits.length).toBeGreaterThan(0);
    expect(
      switchCommits.every(
        (textContent) => !textContent.includes("12 Account A Road"),
      ),
    ).toBe(true);
  });

  it("does not claim success for account B when account A's save resolves", async () => {
    let release: () => void = () => undefined;
    put.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve(updatedProfile("user-1", "Member", "12 Account A Road"));
        }),
    );
    const view = renderPanel();
    edit();
    type("Legal Address", "12 Account A Road");
    save();
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));

    view.rerender(panel(otherSession));
    release();

    await waitFor(() => expect(screen.getByText("Edit")).toBeTruthy());
    expect(screen.queryByText(/updated successfully/i)).toBeNull();
    expect(screen.queryByText("12 Account A Road")).toBeNull();
  });

  it("clears account A's saved local profile when view mode switches to account B", async () => {
    const view = renderPanel();
    edit();
    type("Legal Address", "12 Account A Road");
    save();
    expect(await screen.findByText(/updated successfully/i)).toBeTruthy();
    expect(screen.getByText("12 Account A Road")).toBeTruthy();

    view.rerender(panel(otherSession));

    await waitFor(() => {
      expect(screen.queryByText("12 Account A Road")).toBeNull();
      expect(screen.getAllByText("Other member").length).toBeGreaterThan(0);
    });
  });

  it("an old account A completion cannot unlock account B's active save", async () => {
    let releaseA: () => void = () => undefined;
    let releaseB: () => void = () => undefined;
    put
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseA = () =>
              resolve(updatedProfile("user-1", "Member", "12 Account A Road"));
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseB = () =>
              resolve(
                updatedProfile("user-2", "Other member", "22 Account B Road"),
              );
          }),
      );
    const view = renderPanel();
    edit();
    type("Legal Address", "12 Account A Road");
    save();
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));

    view.rerender(panel(otherSession));
    await waitFor(() => expect(screen.getByText("Edit")).toBeTruthy());
    edit();
    type("Legal Address", "22 Account B Road");
    save();
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2));

    releaseA();
    await Promise.resolve();
    const address = screen.getByPlaceholderText(
      "Legal Address",
    ) as HTMLInputElement;
    expect(address.readOnly || address.disabled).toBe(true);
    expect(screen.queryByText(/updated successfully/i)).toBeNull();

    releaseB();
    expect(await screen.findByText(/updated successfully/i)).toBeTruthy();
    expect(screen.getByText("22 Account B Road")).toBeTruthy();
  });

  it("an old account A completion stays stale after switching away and back", async () => {
    const cacheWrite = vi.spyOn(QueryClient.prototype, "setQueriesData");
    const cacheInvalidation = vi.spyOn(
      QueryClient.prototype,
      "invalidateQueries",
    );
    let releaseOldA: () => void = () => undefined;
    let releaseNewA: () => void = () => undefined;
    let persistedAddress = "";
    put
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseOldA = () => {
              persistedAddress = "12 Old A Road";
              resolve(updatedProfile("user-1", "Member", "12 Old A Road"));
            };
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseNewA = () => {
              persistedAddress = "33 New A Road";
              resolve(updatedProfile("user-1", "Member", "33 New A Road"));
            };
          }),
      );
    const view = renderPanel();
    edit();
    type("Legal Address", "12 Old A Road");
    save();
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));

    view.rerender(panel(otherSession));
    await waitFor(() =>
      expect(screen.getAllByText("Other member").length).toBeGreaterThan(0),
    );
    view.rerender(panel(session));
    await waitFor(() =>
      expect(screen.getAllByText("Member").length).toBeGreaterThan(0),
    );
    edit();
    type("Legal Address", "33 New A Road");
    save();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(put).toHaveBeenCalledTimes(1);

    releaseOldA();
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    expect(persistedAddress).toBe("12 Old A Road");

    releaseNewA();
    expect(await screen.findByText(/updated successfully/i)).toBeTruthy();
    expect(screen.getByText("33 New A Road")).toBeTruthy();
    expect(persistedAddress).toBe("33 New A Road");
    expect(cacheInvalidation).toHaveBeenCalled();
    expect(screen.getByText("33 New A Road")).toBeTruthy();
    expect(
      cacheWrite.mock.calls
        .map(([, value]) =>
          typeof value === "object" && value !== null
            ? (value as { legal_address?: unknown }).legal_address
            : undefined,
        )
        .filter(Boolean),
    ).toEqual(["33 New A Road"]);

    cacheWrite.mockRestore();
    cacheInvalidation.mockRestore();
  });

  it("given the request fails > then it says so and stays in edit mode", async () => {
    put.mockRejectedValue(new Error("network down"));
    renderPanel();
    edit();
    type("Legal Address", "12 Sukhumvit");
    save();

    expect(
      await screen.findByText(/could not save|couldn't save/i),
    ).toBeTruthy();
    expect(screen.queryByText(/updated successfully/i)).toBeNull();
    // the member keeps their typing and can retry
    expect(screen.getByText("Save")).toBeTruthy();
  });

  // #3041 — a maintenance window refuses the save before anything is written.
  // Say so, and keep the member's typing so tapping Save again is the retry.
  it("given a maintenance refusal > then it says it is a short break and stays in edit mode", async () => {
    put.mockRejectedValue(
      new ApiError("Service is under maintenance.", 503, "MAINTENANCE", 120),
    );
    renderPanel();
    edit();
    type("Legal Address", "12 Sukhumvit");
    save();

    expect(
      await screen.findByText(
        /GoGoCash is having a short maintenance break\. Please try again in a few minutes\./,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/updated successfully/i)).toBeNull();
    expect(screen.getByText("Save")).toBeTruthy();
    expect(screen.getByDisplayValue("12 Sukhumvit")).toBeTruthy();
  });

  it("rejects a successful response that belongs to another account", async () => {
    put.mockResolvedValue(
      updatedProfile("user-2", "Other member", "22 Account B Road"),
    );
    renderPanel();
    edit();
    type("Legal Address", "12 Account A Road");
    save();

    expect(
      await screen.findByText(/could not save|couldn't save/i),
    ).toBeTruthy();
    expect(screen.queryByText(/updated successfully/i)).toBeNull();
    expect(screen.getByText("Save")).toBeTruthy();
  });

  it("given nothing was changed > then Save is inert and Cancel is the exit", async () => {
    // Save is disabled while the form matches what was opened (see
    // profile-save-dirty-state.render.test.tsx), so pressing it must do
    // nothing at all — and Cancel is what returns to view mode.
    renderPanel();
    edit();
    save();

    expect(put).not.toHaveBeenCalled();
    expect(screen.getByText("Save")).toBeTruthy();

    fireEvent.click(screen.getByText("Cancel"));
    await waitFor(() => expect(screen.getByText("Edit")).toBeTruthy());
    expect(put).not.toHaveBeenCalled();
  });
});

/**
 * Founder call 2026-08-13: the confirmation is a transient acknowledgement, not
 * a permanent row. It used to stay on the page for the rest of the visit — the
 * only things that cleared it were starting another edit or leaving. A stale
 * "updated successfully!" still sitting there minutes later reads as if it
 * describes whatever the member is looking at now.
 */
describe("Personal Information — the success banner clears itself", () => {
  /** Save, then hold the fake clock at `elapsedMs` and report the banner. */
  const saveThenAdvance = async (elapsedMs: number) => {
    // Fake timers BEFORE the save: the dismissal is scheduled during it, and a
    // timer booked on the real clock cannot be advanced by the fake one. The
    // awaited PUT is a resolved mock, so an empty async act() flushes it.
    vi.useFakeTimers();
    renderPanel();
    edit();
    type("Legal Address", "12 Sukhumvit");
    save();
    await act(async () => {});
    expect(screen.queryByText(/updated successfully/i)).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(elapsedMs);
    });
    return screen.queryByText(/updated successfully/i);
  };

  afterEach(() => {
    vi.useRealTimers();
  });

  it("given a couple of seconds have passed > then it is still readable", async () => {
    expect(await saveThenAdvance(2_000)).toBeTruthy();
  });

  it("given several seconds have passed > then it is gone", async () => {
    expect(await saveThenAdvance(5_000)).toBeNull();
  });
});
