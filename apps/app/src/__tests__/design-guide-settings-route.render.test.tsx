import { createElement, type ReactNode } from "react";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { Linking } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Account Settings look A and the delete steps on the real /language page
 * (owner, 2026-10-17): on a phone with the mix on, the drawn pages replace
 * today's; wide screens and the mix off keep today's. Both looks run the same
 * rules (today's shared hooks), so these tests prove the wiring.
 */
const nav = vi.hoisted(() => ({ back: vi.fn(), push: vi.fn(), replace: vi.fn() }));
const screenSize = vi.hoisted(() => ({ width: 390 }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: screenSize.width }),
  };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useRouter: () => ({ back: nav.back, canGoBack: () => true, navigate: vi.fn(), push: nav.push, replace: nav.replace }),
  };
});

vi.mock("@mobile/billing/useGoGoPassPurchase", () => ({ useGoGoPassPurchase: vi.fn() }));

const clientGet = vi.hoisted(() => vi.fn());
const clientPost = vi.hoisted(() => vi.fn());
const clientPatch = vi.hoisted(() => vi.fn());
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ get: clientGet, patch: clientPatch, post: clientPost }),
  resetSharedMobileApiClientForTests: () => {},
}));

vi.mock("@mobile/push/pushRegistration", () => ({
  peekCurrentPlatformPushPermissionStatus: vi.fn(async () => "granted"),
  requestCurrentPlatformPushRegistration: vi.fn(async () => "registered"),
  unregisterCurrentPlatformPushDevice: vi.fn(async () => true),
}));

const mockLogout = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@mobile/auth/useMobileLogout", () => ({
  useMobileLogout: () => ({ logout: mockLogout, pending: false }),
}));

const session = vi.hoisted(() => ({ _id: "user-a", access_token: "backend-user-a", email: "seeker@example.com" }));
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({ getSession: async () => session }),
  resetSharedSessionStoreForTests: () => {},
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => session,
}));

import { useAccountDataRights } from "@mobile/account/useAccountDataRights";
import { ApiError } from "@mobile/api/client";
import {
  REMEMBERED_SIGN_IN_STORAGE_KEY,
  readRememberedSignIn,
  resetRememberedSignInForTests,
} from "@mobile/auth/rememberedSignIn";
import { ToastProvider } from "@mobile/components/Toast";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { translateCopy } from "@mobile/i18n/messages";
import { CustomerAccountSettingsScreen } from "@mobile/screens/CustomerAccountSettingsScreen";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

/** Sign-in B1: what Welcome back remembers on this phone. */
function rememberMemberOnPhone() {
  window.localStorage.setItem(REMEMBERED_SIGN_IN_STORAGE_KEY, JSON.stringify({ method: "line", name: "Nida" }));
  resetRememberedSignInForTests();
}

const notificationsOff = {
  email: { available: true, comingSoon: false, enabled: false },
  line: { available: false, comingSoon: true, enabled: false },
  marketingInApp: { available: true, comingSoon: false, enabled: false },
  push: { available: true, comingSoon: false, enabled: false },
};
const passInactive = { allowedProductIds: ["gogopass_monthly"], appUserId: "u", enabled: true, entitlementId: "gogopass", isActive: false, status: "none" };
const passActive = { ...passInactive, isActive: true, status: "active", store: "app_store" };

function serve({ pass = passInactive, scheduledFor }: { pass?: object; scheduledFor?: string } = {}) {
  clientGet.mockImplementation(async (path: string) => {
    if (path === "/customer-billing/gogopass") return pass;
    if (path === "/user/profile") return scheduledFor ? { deletion_scheduled_for: scheduledFor } : {};
    return notificationsOff;
  });
}

function settingsTree() {
  return createElement(ThemeProvider, {}, createElement(LocaleProvider, {}, createElement(ToastProvider, {}, createElement(CustomerAccountSettingsScreen))));
}

async function renderSettings() {
  const view = render(settingsTree());
  await act(async () => {});
  return view;
}

/** A window resized across the desktop line (1024): a new width, the same tree. */
async function resizeTo(view: ReturnType<typeof render>, width: number) {
  screenSize.width = width;
  view.rerender(settingsTree());
  await act(async () => {});
}

async function openDeletePage() {
  fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
  await screen.findByTestId("delete-guide-screen");
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideAccountSettings";
  screenSize.width = 390;
  for (const mock of [nav.back, nav.push, nav.replace, clientPost, clientPatch, mockLogout]) mock.mockClear();
  clientPost.mockResolvedValue({});
  clientPatch.mockResolvedValue(notificationsOff);
  serve();
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
  vi.restoreAllMocks();
  window.localStorage.removeItem(REMEMBERED_SIGN_IN_STORAGE_KEY);
  resetRememberedSignInForTests();
});

describe("Account Settings look A · on the real page", () => {
  it("page > given the mix on a phone > shows the drawn page instead of today's", async () => {
    await renderSettings();
    expect(screen.getByTestId("settings-guide-screen")).toBeTruthy();
  });

  it("haptics > given the web > offers no Haptics switch, since the web has no haptics", async () => {
    await renderSettings();
    expect(screen.getByTestId("settings-guide-screen")).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "Haptics" })).toBeNull();
  });

  it("page > given the mix off > keeps today's page", async () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    await renderSettings();
    expect(screen.queryByTestId("settings-guide-screen")).toBeNull();
  });

  it("page > given a wide screen > keeps today's page", async () => {
    screenSize.width = 1280;
    await renderSettings();
    expect(screen.queryByTestId("settings-guide-screen")).toBeNull();
  });

  it("links > given Back, Terms and a community channel > each goes where today's does", async () => {
    const openURL = vi.spyOn(Linking, "openURL").mockResolvedValue(true);
    await renderSettings();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("link", { name: "Terms of Service" }));
    fireEvent.click(screen.getByRole("link", { name: "X" }));
    expect(nav.back).toHaveBeenCalledTimes(1);
    expect(nav.push).toHaveBeenCalledWith("/terms-of-service");
    expect(openURL).toHaveBeenCalledWith("https://x.com/mygogocash");
  });

  it("email > given the switch tapped > saves it on the server", async () => {
    await renderSettings();
    expect(screen.getByTestId("settings-guide-screen")).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("switch", { name: "Notifications via Email" }).getAttribute("aria-disabled")).not.toBe("true"));
    fireEvent.click(screen.getByRole("switch", { name: "Notifications via Email" }));
    await waitFor(() => expect(clientPatch).toHaveBeenCalledTimes(1));
  });

  it("promotions > given the switch tapped > saves the consent on the server and says so", async () => {
    clientPatch.mockResolvedValue({ ...notificationsOff, marketingInApp: { ...notificationsOff.marketingInApp, enabled: true } });
    await renderSettings();
    const row = () => screen.getByRole("switch", { name: "Promotions and news" });
    await waitFor(() => expect(row().getAttribute("aria-disabled")).not.toBe("true"));
    fireEvent.click(row());
    await waitFor(() => expect(clientPatch).toHaveBeenCalledWith("/notifications/preferences", { marketingInApp: true }, undefined, expect.anything()));
    expect(await screen.findByText("Promotions are on.")).toBeTruthy();
  });

  it("line > given no LINE sender on the server > stays Coming soon", async () => {
    await renderSettings();
    await waitFor(() => expect(screen.getByRole("switch", { name: "Promotions and news" }).getAttribute("aria-disabled")).not.toBe("true"));
    expect(screen.queryByRole("switch", { name: "Notifications via LINE" })).toBeNull();
    expect(screen.getByText("Coming soon")).toBeTruthy();
  });

  it("download > given the sheet > Request data export asks the server and says where the file goes", async () => {
    await renderSettings();
    fireEvent.click(screen.getByRole("button", { name: "Download my data" }));
    expect(screen.getByText("We'll email your data to s***@example.com")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Request data export" }));
    await waitFor(() => expect(clientPost).toHaveBeenCalledWith("/pdpa/data-export", expect.anything(), undefined, expect.anything()));
    expect(await screen.findByText("Request sent. We'll email your data to s***@example.com")).toBeTruthy();
  });

  // #5722 (founder decision, 7 Nov 2026): the drawn page runs the same hook, so
  // a 429 with PDPA_EXPORT_EMAIL_UNCONFIRMED reads the same words here.
  it("download > given a 429 with PDPA_EXPORT_EMAIL_UNCONFIRMED > says the email could not be confirmed", async () => {
    const words =
      "We could not confirm your export email was sent. Check your inbox and spam folder; you can ask again in 24 hours.";
    clientPost.mockRejectedValue(new ApiError(words, 429, "PDPA_EXPORT_EMAIL_UNCONFIRMED"));
    await renderSettings();
    fireEvent.click(screen.getByRole("button", { name: "Download my data" }));
    fireEvent.click(screen.getByRole("button", { name: "Request data export" }));
    expect(await screen.findByText(words)).toBeTruthy();
    expect(screen.queryByText("Could not submit your request. Please try again.")).toBeNull();
  });

  it("delete > given Delete account then DELETE > schedules it with the drawn words and signs out", async () => {
    await renderSettings();
    await openDeletePage();
    fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete account permanently" }));
    await waitFor(() => expect(clientPost).toHaveBeenCalledWith("/user/account-deletion", undefined, undefined, expect.anything()));
    expect(await screen.findByText("Account deletion scheduled. It will be permanently deleted in 30 days.")).toBeTruthy();
    await waitFor(() => expect(mockLogout).toHaveBeenCalledTimes(1));
  });

  // Sign-in B1: the deleted member's first name and sign-in method leave the phone too.
  it("delete > given a member Welcome back remembers > deleting the account forgets them on this phone", async () => {
    rememberMemberOnPhone();
    await renderSettings();
    await openDeletePage();
    fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete account permanently" }));
    await waitFor(() => expect(mockLogout).toHaveBeenCalledTimes(1));
    expect(window.localStorage.getItem(REMEMBERED_SIGN_IN_STORAGE_KEY)).toBeNull();
    expect(await readRememberedSignIn()).toBeNull();
  });

  it("delete > given Cancel on the delete page > back to settings, nothing sent, and the typed word is gone next time", async () => {
    rememberMemberOnPhone();
    await renderSettings();
    await openDeletePage();
    fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByTestId("settings-guide-screen")).toBeTruthy();
    expect(clientPost).not.toHaveBeenCalled();
    await openDeletePage();
    expect((screen.getByLabelText("Type DELETE to confirm") as HTMLInputElement).value).toBe("");
    // Nothing was deleted, so Welcome back still knows them.
    expect(window.localStorage.getItem(REMEMBERED_SIGN_IN_STORAGE_KEY)).not.toBeNull();
  });

  it("delete > given an active GoGoPass > the delete page shows the GoGoPass box", async () => {
    serve({ pass: passActive });
    await renderSettings();
    await openDeletePage();
    expect(screen.getByText("Deleting your account doesn't cancel GoGoPass")).toBeTruthy();
  });

  it("delete > given no GoGoPass > no GoGoPass box", async () => {
    await renderSettings();
    await openDeletePage();
    expect(screen.queryByText("Deleting your account doesn't cancel GoGoPass")).toBeNull();
  });

  it("delete > given a deletion already scheduled > the top card's Keep account cancels it", async () => {
    serve({ scheduledFor: "2026-11-16T10:00:00.000Z" });
    await renderSettings();
    expect(await screen.findByText("Permanently deleted on 16 Nov 2026")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete account" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Keep account" }));
    await waitFor(() => expect(clientPost).toHaveBeenCalledWith("/user/account-deletion/cancel", undefined, undefined, expect.anything()));
    expect(await screen.findByText("Your account will not be deleted.")).toBeTruthy();
  });
});

describe("Account Settings look A · today's parts the drawing left out (owner, 2026-10-18)", () => {
  afterEach(() => {
    delete process.env.EXPO_PUBLIC_ENABLE_GOGOPASS;
  });

  it("gogopass > given GoGoPass in this app > Your Subscription shows and Open GoGoPass goes where today's does", async () => {
    process.env.EXPO_PUBLIC_ENABLE_GOGOPASS = "1";
    await renderSettings();
    expect(screen.getByRole("heading", { name: "Your Subscription" })).toBeTruthy();
    fireEvent.click(screen.getByRole("link", { name: "Open GoGoPass" }));
    expect(nav.push).toHaveBeenCalledWith("/membership");
  });

  it("gogopass > given GoGoPass off in this build > no Your Subscription section", async () => {
    process.env.EXPO_PUBLIC_ENABLE_GOGOPASS = "0";
    await renderSettings();
    expect(screen.queryByRole("heading", { name: "Your Subscription" })).toBeNull();
  });

  it("navigation bar > given the row > it shows today's choice and offers country default, 3 or 5 tabs", async () => {
    await renderSettings();
    fireEvent.click(screen.getByRole("button", { name: "Navigation bar" }));
    const sheet = await screen.findByTestId("settings-guide-navigation-sheet");
    expect(Array.from(sheet.querySelectorAll('[role="radio"]')).map((node) => node.getAttribute("aria-label"))).toEqual([
      "Country default",
      "3 tabs",
      "5 tabs",
    ]);
  });

  it("device rows > given the web build > no Face ID switch (no keychain); device permissions list what today's page lists", async () => {
    await renderSettings();
    expect(screen.queryByRole("switch", { name: "Unlock with Face ID or fingerprint" })).toBeNull();
    expect(await screen.findByRole("heading", { name: "Device permissions" })).toBeTruthy();
    expect(screen.getByTestId("settings-guide-permissions").textContent).toContain("Notifications");
  });
});

/*
 * Slice 1.4: crossing the desktop line swaps the drawn page for today's page.
 * Export and deletion have one owner above that switch, so a typed DELETE, an
 * open confirm step and a deletion in flight are not lost on the way.
 */
describe("Account Settings · deletion across the desktop line", () => {
  it("delete > given DELETE typed on the phone > the wide page keeps the confirm step and the word, and so does the phone again", async () => {
    const view = await renderSettings();
    await openDeletePage();
    fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });

    await resizeTo(view, 1280);
    expect(screen.queryByTestId("delete-guide-screen")).toBeNull();
    expect((screen.getByLabelText("Type DELETE to confirm") as HTMLInputElement).value).toBe("DELETE");
    expect(screen.getByRole("button", { name: "Permanently delete my account" })).toBeTruthy();

    await resizeTo(view, 390);
    expect(await screen.findByTestId("delete-guide-screen")).toBeTruthy();
    expect((screen.getByLabelText("Type DELETE to confirm") as HTMLInputElement).value).toBe("DELETE");
    expect(clientPost).not.toHaveBeenCalled();
  });

  it("delete > given the confirm step opened on the wide page > the phone opens the drawn delete page with the typed letters", async () => {
    screenSize.width = 1280;
    const view = await renderSettings();
    fireEvent.click(screen.getByRole("button", { name: "Request account deletion" }));
    fireEvent.change(await screen.findByLabelText("Type DELETE to confirm"), { target: { value: "DEL" } });

    await resizeTo(view, 390);
    expect(await screen.findByTestId("delete-guide-screen")).toBeTruthy();
    expect((screen.getByLabelText("Type DELETE to confirm") as HTMLInputElement).value).toBe("DEL");
    expect(clientPost).not.toHaveBeenCalled();
  });

  it("delete > given a deletion sent on the phone > the wide page waits on it, sends nothing more, and it finishes once", async () => {
    let finishDeletion: (value: unknown) => void = () => {};
    clientPost.mockImplementation((path: string) =>
      path === "/user/account-deletion"
        ? new Promise((resolve) => {
            finishDeletion = resolve;
          })
        : Promise.resolve({}),
    );
    const view = await renderSettings();
    await openDeletePage();
    fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete account permanently" }));
    await waitFor(() => expect(clientPost).toHaveBeenCalledTimes(1));

    await resizeTo(view, 1280);
    const wideDelete = screen.getByRole("button", { name: "Permanently delete my account" });
    expect(wideDelete.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(wideDelete);
    expect(clientPost).toHaveBeenCalledTimes(1);

    await act(async () => {
      finishDeletion({});
    });
    await waitFor(() => expect(mockLogout).toHaveBeenCalledTimes(1));
    expect(clientPost).toHaveBeenCalledTimes(1);
    expect(await screen.findAllByText(/deletion scheduled/i)).toHaveLength(1);
  });
});

/*
 * #9044 review (CodeRabbit, six Minor findings): one owner now holds export
 * and deletion for both widths, so what a remount used to repair by accident
 * has to hold on its own.
 */
describe("Account Settings · export and deletion with one owner for both widths", () => {
  const scheduledFor = "2026-11-16T10:00:00.000Z";

  /** Profile reads answer in turn; the rest of the page reads as usual. */
  function serveProfileReads(...answers: Array<() => Promise<unknown>>) {
    let reads = 0;
    clientGet.mockImplementation((path: string) => {
      if (path === "/user/profile") {
        const answer = answers[Math.min(reads, answers.length - 1)];
        reads += 1;
        return answer();
      }
      return Promise.resolve(path === "/customer-billing/gogopass" ? passInactive : notificationsOff);
    });
    return { reads: () => reads };
  }

  function signInAs(account: "user-a" | "user-b") {
    session._id = account;
    session.access_token = `backend-${account}`;
  }

  async function openWideConfirmStep(word: string) {
    fireEvent.click(screen.getByRole("button", { name: "Request account deletion" }));
    fireEvent.change(await screen.findByLabelText("Type DELETE to confirm"), { target: { value: word } });
  }

  beforeEach(() => {
    clientGet.mockClear();
  });

  afterEach(() => {
    signInAs("user-a");
    // mockClear in the top beforeEach keeps an implementation; a sign-out held
    // open here must not hold every later test open too.
    mockLogout.mockImplementation(async () => undefined);
  });

  /** The phone's delete page, DELETE typed and sent. */
  async function deleteOnPhone() {
    await openDeletePage();
    fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete account permanently" }));
    await waitFor(() => expect(mockLogout).toHaveBeenCalledTimes(1));
  }

  /** A profile read that answers only when the test says so. */
  function holdProfileRead() {
    let answer: (value: unknown) => void = () => {};
    serveProfileReads(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    return { answer: (value: unknown) => answer(value) };
  }

  it("delete > given the deletion sent but sign-out not finished > Keep account shows the date the server set", async () => {
    clientPost.mockImplementation(async (path: string) =>
      path === "/user/account-deletion" ? { deletionScheduledFor: "2027-01-10T10:00:00.000Z" } : {},
    );
    await renderSettings();
    await deleteOnPhone();
    expect(await screen.findByText("Permanently deleted on 10 Jan 2027")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep account" })).toBeTruthy();
  });

  it("delete > given sign-out still on its way > Keep account already shows the date the server set", async () => {
    clientPost.mockImplementation(async (path: string) =>
      path === "/user/account-deletion" ? { deletionScheduledFor: "2027-01-10T10:00:00.000Z" } : {},
    );
    mockLogout.mockImplementation(() => new Promise(() => {}));
    await renderSettings();
    await deleteOnPhone();
    expect(await screen.findByText("Permanently deleted on 10 Jan 2027")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep account" })).toBeTruthy();
  });

  it("delete > given a profile read from before the deletion lands after it > the date the server set stays", async () => {
    const profile = holdProfileRead();
    clientPost.mockImplementation(async (path: string) =>
      path === "/user/account-deletion" ? { deletionScheduledFor: "2027-01-10T10:00:00.000Z" } : {},
    );
    await renderSettings();
    await deleteOnPhone();
    expect(await screen.findByText("Permanently deleted on 10 Jan 2027")).toBeTruthy();

    await act(async () => {
      profile.answer({});
    });
    expect(screen.getByText("Permanently deleted on 10 Jan 2027")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep account" })).toBeTruthy();
  });

  it("delete > given a profile read from before Keep account lands after it > the date stays gone", async () => {
    const profile = holdProfileRead();
    clientPost.mockImplementation(async (path: string) =>
      path === "/user/account-deletion" ? { deletionScheduledFor: "2027-01-10T10:00:00.000Z" } : {},
    );
    await renderSettings();
    await deleteOnPhone();
    fireEvent.click(await screen.findByRole("button", { name: "Keep account" }));
    expect(await screen.findByText("Your account will not be deleted.")).toBeTruthy();
    expect(screen.queryByText("Permanently deleted on 10 Jan 2027")).toBeNull();

    await act(async () => {
      profile.answer({ deletion_scheduled_for: "2027-01-10T10:00:00.000Z" });
    });
    expect(screen.queryByText("Permanently deleted on 10 Jan 2027")).toBeNull();
    expect(screen.queryByRole("button", { name: "Keep account" })).toBeNull();
  });

  it("delete > given the first profile read failed > crossing the desktop line reads it again and keeps the typed word", async () => {
    const profile = serveProfileReads(
      () => Promise.reject(new Error("offline")),
      () => Promise.resolve({ deletion_scheduled_for: scheduledFor }),
    );
    const view = await renderSettings();
    await openDeletePage();
    fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });

    await resizeTo(view, 1280);
    expect(await screen.findByRole("button", { name: "Keep my account" })).toBeTruthy();
    expect((screen.getByLabelText("Type DELETE to confirm") as HTMLInputElement).value).toBe("DELETE");
    expect(profile.reads()).toBe(2);
  });

  it("delete > given the profile read worked > crossing the desktop line does not read it again", async () => {
    const profile = serveProfileReads(() => Promise.resolve({ deletion_scheduled_for: scheduledFor }));
    const view = await renderSettings();
    await resizeTo(view, 1280);
    await resizeTo(view, 390);
    expect(await screen.findByText("Permanently deleted on 16 Nov 2026")).toBeTruthy();
    expect(profile.reads()).toBe(1);
  });

  it("delete > given another account signs in while the page is open > the first account's date and Keep account go", async () => {
    serve({ scheduledFor });
    const view = await renderSettings();
    expect(await screen.findByText("Permanently deleted on 16 Nov 2026")).toBeTruthy();

    signInAs("user-b");
    view.rerender(settingsTree());
    await act(async () => {});
    expect(screen.queryByText("Permanently deleted on 16 Nov 2026")).toBeNull();
    expect(screen.queryByRole("button", { name: "Keep account" })).toBeNull();
  });

  it("delete > given the profile answer lands after another account signed in > it is not shown, and the read was the first account's", async () => {
    let answerProfile: (value: unknown) => void = () => {};
    serveProfileReads(
      () =>
        new Promise((resolve) => {
          answerProfile = resolve;
        }),
    );
    const view = await renderSettings();
    signInAs("user-b");
    view.rerender(settingsTree());
    await act(async () => {
      answerProfile({ deletion_scheduled_for: scheduledFor });
    });
    expect(screen.queryByText("Permanently deleted on 16 Nov 2026")).toBeNull();
    expect(clientGet).toHaveBeenCalledWith(
      "/user/profile",
      expect.objectContaining({ expectedSessionIdentity: expect.objectContaining({ accountId: "user-a" }) }),
    );
  });

  it("delete > given the confirm step on the wide page > Cancel closes it, sends nothing, and the word is gone next time", async () => {
    screenSize.width = 1280;
    await renderSettings();
    await openWideConfirmStep("DEL");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("Type DELETE to confirm")).toBeNull();
    expect(clientPost).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Request account deletion" }));
    expect(((await screen.findByLabelText("Type DELETE to confirm")) as HTMLInputElement).value).toBe("");
  });

  it("delete > given a deletion on its way from the wide page > Cancel waits for it", async () => {
    clientPost.mockImplementation((path: string) =>
      path === "/user/account-deletion" ? new Promise(() => {}) : Promise.resolve({}),
    );
    screenSize.width = 1280;
    await renderSettings();
    await openWideConfirmStep("DELETE");
    fireEvent.click(screen.getByRole("button", { name: "Permanently delete my account" }));
    await waitFor(() => expect(clientPost).toHaveBeenCalledTimes(1));
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(cancel);
    expect(screen.getByLabelText("Type DELETE to confirm")).toBeTruthy();
  });

  it("words > the wide page's Cancel > reads in Thai and Vietnamese", () => {
    expect(translateCopy("Cancel", "th")).not.toBe("Cancel");
    expect(translateCopy("Cancel", "vi")).not.toBe("Cancel");
  });

  it("delete > given a deletion already set and the confirm step open on the wide page > the phone shows Keep account, and keeping it ends the step", async () => {
    serve({ scheduledFor });
    screenSize.width = 1280;
    const view = await renderSettings();
    await openWideConfirmStep("DEL");

    await resizeTo(view, 390);
    expect(screen.queryByTestId("delete-guide-screen")).toBeNull();
    expect(screen.getByTestId("settings-guide-scheduled")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Keep account" }));
    expect(await screen.findByText("Your account will not be deleted.")).toBeTruthy();
    expect(screen.queryByTestId("delete-guide-screen")).toBeNull();
    expect(screen.getByTestId("settings-guide-screen")).toBeTruthy();
  });

  it("download > given an export on its way > both Download rows stay shut until it settles", async () => {
    let finishExport: (value: unknown) => void = () => {};
    clientPost.mockImplementation((path: string) =>
      path === "/pdpa/data-export"
        ? new Promise((resolve) => {
            finishExport = resolve;
          })
        : Promise.resolve({}),
    );
    const view = await renderSettings();
    fireEvent.click(screen.getByRole("button", { name: "Download my data" }));
    fireEvent.click(screen.getByRole("button", { name: "Request data export" }));
    await waitFor(() => expect(clientPost).toHaveBeenCalledTimes(1));

    await resizeTo(view, 1280);
    await resizeTo(view, 390);
    const download = screen.getByRole("button", { name: "Download my data" });
    expect(download.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(download);
    expect(screen.queryByRole("button", { name: "Request data export" })).toBeNull();

    await openDeletePage();
    expect(screen.getByRole("button", { name: "Download my data first" }).getAttribute("aria-disabled")).toBe("true");

    await act(async () => {
      finishExport({});
    });
    expect(screen.getByRole("button", { name: "Download my data first" }).getAttribute("aria-disabled")).not.toBe("true");
  });

  /*
   * #9048 review (CodeRabbit, two Minor findings): one change to the deletion
   * is on its way to the server at a time, so the server takes Keep and a
   * deletion in the order they were pressed; and keeping the account while a
   * sign-out is still on its way ends the delete step.
   */
  describe("one deletion change on its way at a time", () => {
    function pagesAround({ children }: { children: ReactNode }) {
      return createElement(ThemeProvider, {}, createElement(LocaleProvider, {}, createElement(ToastProvider, {}, children)));
    }

    it("delete > given a deletion on its way > Keep waits for its answer at both widths, then cancels it", async () => {
      let answerDeletion: (value: unknown) => void = () => {};
      clientPost.mockImplementation((path: string) =>
        path === "/user/account-deletion"
          ? new Promise((resolve) => {
              answerDeletion = resolve;
            })
          : Promise.resolve({}),
      );
      mockLogout.mockImplementation(() => new Promise(() => {}));
      serve({ scheduledFor });
      screenSize.width = 1280;
      const view = await renderSettings();
      await openWideConfirmStep("DELETE");
      fireEvent.click(screen.getByRole("button", { name: "Permanently delete my account" }));
      await waitFor(() => expect(clientPost).toHaveBeenCalledTimes(1));

      const wideKeep = screen.getByRole("button", { name: "Keep my account" });
      expect(wideKeep.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(wideKeep);
      await resizeTo(view, 390);
      const phoneKeep = screen.getByRole("button", { name: "Keep account" });
      expect(phoneKeep.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(phoneKeep);
      await act(async () => {});
      expect(clientPost).toHaveBeenCalledTimes(1);

      await act(async () => {
        answerDeletion({ deletionScheduledFor: scheduledFor });
      });
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Keep account" }).getAttribute("aria-disabled")).not.toBe("true"),
      );
      fireEvent.click(screen.getByRole("button", { name: "Keep account" }));
      expect(await screen.findByText("Your account will not be deleted.")).toBeTruthy();
      expect(clientPost.mock.calls.map(([path]) => path)).toEqual(["/user/account-deletion", "/user/account-deletion/cancel"]);
      expect(screen.queryByText("Permanently deleted on 16 Nov 2026")).toBeNull();
    });

    it("delete > given a deletion request that failed > Keep opens again", async () => {
      clientPost.mockImplementation((path: string) =>
        path === "/user/account-deletion" ? Promise.reject(new Error("offline")) : Promise.resolve({}),
      );
      serve({ scheduledFor });
      screenSize.width = 1280;
      await renderSettings();
      await openWideConfirmStep("DELETE");
      fireEvent.click(screen.getByRole("button", { name: "Permanently delete my account" }));
      expect(await screen.findByText("Could not complete your request. Please try again.")).toBeTruthy();

      const keep = screen.getByRole("button", { name: "Keep my account" });
      expect(keep.getAttribute("aria-disabled")).not.toBe("true");
      fireEvent.click(keep);
      expect(await screen.findByText("Your account will not be deleted.")).toBeTruthy();
    });

    it("delete > given Keep my account on its way > the wide page's delete waits for it", async () => {
      let answerCancel: (value: unknown) => void = () => {};
      clientPost.mockImplementation((path: string) =>
        path === "/user/account-deletion/cancel"
          ? new Promise((resolve) => {
              answerCancel = resolve;
            })
          : Promise.resolve({}),
      );
      serve({ scheduledFor });
      screenSize.width = 1280;
      await renderSettings();
      await openWideConfirmStep("DELETE");
      fireEvent.click(screen.getByRole("button", { name: "Keep my account" }));
      await waitFor(() => expect(clientPost).toHaveBeenCalledTimes(1));

      const wideDelete = screen.getByRole("button", { name: "Permanently delete my account" });
      expect(wideDelete.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(wideDelete);
      await act(async () => {});
      expect(clientPost).toHaveBeenCalledTimes(1);

      await act(async () => {
        answerCancel({});
      });
      expect(await screen.findByText("Your account will not be deleted.")).toBeTruthy();
      expect(clientPost).toHaveBeenCalledTimes(1);
      expect(screen.queryByLabelText("Type DELETE to confirm")).toBeNull();
    });

    it("delete > given Keep account pressed while sign-out is on its way > the delete step and its typed word go at both widths", async () => {
      clientPost.mockImplementation(async (path: string) =>
        path === "/user/account-deletion" ? { deletionScheduledFor: "2027-01-10T10:00:00.000Z" } : {},
      );
      mockLogout.mockImplementation(() => new Promise(() => {}));
      const view = await renderSettings();
      await deleteOnPhone();
      fireEvent.click(await screen.findByRole("button", { name: "Keep account" }));
      expect(await screen.findByText("Your account will not be deleted.")).toBeTruthy();
      expect(screen.queryByTestId("delete-guide-screen")).toBeNull();
      expect(screen.getByTestId("settings-guide-screen")).toBeTruthy();
      expect(screen.queryByText("Permanently deleted on 10 Jan 2027")).toBeNull();

      await resizeTo(view, 1280);
      expect(screen.queryByLabelText("Type DELETE to confirm")).toBeNull();
      expect(screen.queryByRole("button", { name: "Keep my account" })).toBeNull();
    });

    // The pages shut the other button; the hook refuses the overlap too, so a
    // replayed or programmatic press cannot slip past a guard that is only visual.
    it("hook > given a deletion on its way > Keep called anyway sends nothing", async () => {
      clientPost.mockImplementation((path: string) =>
        path === "/user/account-deletion" ? new Promise(() => {}) : Promise.resolve({}),
      );
      const { result } = renderHook(() => useAccountDataRights(), { wrapper: pagesAround });
      await act(async () => {
        await result.current.requestAccountDeletion();
      });
      act(() => {
        result.current.setDeletionConfirmText("DELETE");
      });
      act(() => {
        void result.current.requestAccountDeletion();
      });
      await waitFor(() => expect(clientPost).toHaveBeenCalledTimes(1));

      await act(async () => {
        await result.current.cancelScheduledDeletion();
      });
      expect(clientPost).toHaveBeenCalledTimes(1);
    });

    it("hook > given Keep on its way > a deletion called anyway sends nothing", async () => {
      clientPost.mockImplementation((path: string) =>
        path === "/user/account-deletion/cancel" ? new Promise(() => {}) : Promise.resolve({}),
      );
      const { result } = renderHook(() => useAccountDataRights(), { wrapper: pagesAround });
      await act(async () => {
        await result.current.requestAccountDeletion();
      });
      act(() => {
        result.current.setDeletionConfirmText("DELETE");
      });
      act(() => {
        void result.current.cancelScheduledDeletion();
      });
      await waitFor(() => expect(clientPost).toHaveBeenCalledTimes(1));

      await act(async () => {
        await result.current.requestAccountDeletion();
      });
      expect(clientPost).toHaveBeenCalledTimes(1);
    });

    /*
     * #9050 review (CodeRabbit, Minor): two calls from one render read that
     * render's state, so the guards read refs that change at once; and after
     * Keep ends the step during a deletion's sign-out, a new step waits for it.
     */
    async function openConfirmStep() {
      const { result } = renderHook(() => useAccountDataRights(), { wrapper: pagesAround });
      await act(async () => {
        await result.current.requestAccountDeletion();
      });
      act(() => {
        result.current.setDeletionConfirmText("DELETE");
      });
      return result;
    }

    /** The paths posted, once a call that slipped past its guard has had time to post. */
    async function postedPaths() {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      return clientPost.mock.calls.map(([path]) => path);
    }

    /** A sign-out that finishes only when the test says so. */
    function holdSignOut() {
      let finish: () => void = () => {};
      mockLogout.mockImplementation(
        () =>
          new Promise<undefined>((resolve) => {
            finish = () => resolve(undefined);
          }),
      );
      return { finish: () => finish() };
    }

    it("hook > given a deletion and Keep from one render > only the deletion is sent", async () => {
      clientPost.mockImplementation((path: string) =>
        path === "/user/account-deletion" ? new Promise(() => {}) : Promise.resolve({}),
      );
      const result = await openConfirmStep();
      const rights = result.current;
      act(() => {
        void rights.requestAccountDeletion();
        void rights.cancelScheduledDeletion();
      });
      expect(await postedPaths()).toEqual(["/user/account-deletion"]);
    });

    it("hook > given Keep and a deletion from one render > only Keep is sent", async () => {
      clientPost.mockImplementation((path: string) =>
        path === "/user/account-deletion/cancel" ? new Promise(() => {}) : Promise.resolve({}),
      );
      const result = await openConfirmStep();
      const rights = result.current;
      act(() => {
        void rights.cancelScheduledDeletion();
        void rights.requestAccountDeletion();
      });
      expect(await postedPaths()).toEqual(["/user/account-deletion/cancel"]);
    });

    it("hook > given a deletion called twice from one render > one deletion is sent", async () => {
      clientPost.mockImplementation((path: string) =>
        path === "/user/account-deletion" ? new Promise(() => {}) : Promise.resolve({}),
      );
      const result = await openConfirmStep();
      const rights = result.current;
      act(() => {
        void rights.requestAccountDeletion();
        void rights.requestAccountDeletion();
      });
      expect(await postedPaths()).toEqual(["/user/account-deletion"]);
    });

    it("hook > given Keep answered > the next deletion is sent", async () => {
      mockLogout.mockImplementation(async () => undefined);
      const result = await openConfirmStep();
      await act(async () => {
        await result.current.cancelScheduledDeletion();
      });
      await act(async () => {
        await result.current.requestAccountDeletion();
      });
      act(() => {
        result.current.setDeletionConfirmText("DELETE");
      });
      act(() => {
        void result.current.requestAccountDeletion();
      });
      expect(await postedPaths()).toEqual(["/user/account-deletion/cancel", "/user/account-deletion"]);
    });

    it("hook > given a deletion and a close from one render > the step stays while the deletion is on its way", async () => {
      clientPost.mockImplementation((path: string) =>
        path === "/user/account-deletion" ? new Promise(() => {}) : Promise.resolve({}),
      );
      const result = await openConfirmStep();
      const rights = result.current;
      act(() => {
        void rights.requestAccountDeletion();
        rights.closeDeletion();
      });
      expect(result.current.confirmingDeletion).toBe(true);
      expect(result.current.deletionConfirmText).toBe("DELETE");
    });

    it("hook > given Keep ended the step while a deletion's sign-out runs > a new step waits for that sign-out", async () => {
      clientPost.mockImplementation(async (path: string) =>
        path === "/user/account-deletion" ? { deletionScheduledFor: scheduledFor } : {},
      );
      const signOut = holdSignOut();
      const result = await openConfirmStep();
      act(() => {
        void result.current.requestAccountDeletion();
      });
      await waitFor(() => expect(mockLogout).toHaveBeenCalledTimes(1));
      await act(async () => {
        await result.current.cancelScheduledDeletion();
      });
      expect(result.current.confirmingDeletion).toBe(false);

      await act(async () => {
        await result.current.requestAccountDeletion();
      });
      expect(result.current.confirmingDeletion).toBe(false);

      await act(async () => {
        signOut.finish();
      });
      await act(async () => {
        await result.current.requestAccountDeletion();
      });
      expect(result.current.confirmingDeletion).toBe(true);
    });

    it("delete > given Keep account pressed while sign-out is on its way > the phone's Delete account row waits for that sign-out", async () => {
      clientPost.mockImplementation(async (path: string) =>
        path === "/user/account-deletion" ? { deletionScheduledFor: "2027-01-10T10:00:00.000Z" } : {},
      );
      const signOut = holdSignOut();
      await renderSettings();
      await deleteOnPhone();
      fireEvent.click(await screen.findByRole("button", { name: "Keep account" }));
      expect(await screen.findByText("Your account will not be deleted.")).toBeTruthy();

      const deleteRow = screen.getByRole("button", { name: "Delete account" });
      expect(deleteRow.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(deleteRow);
      await act(async () => {});
      expect(screen.queryByTestId("delete-guide-screen")).toBeNull();

      await act(async () => {
        signOut.finish();
      });
      expect(screen.getByRole("button", { name: "Delete account" }).getAttribute("aria-disabled")).not.toBe("true");
      await openDeletePage();
    });
  });
});
