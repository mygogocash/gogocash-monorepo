import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Linking } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// CustomerAccountSettingsScreen renders through AccountPageShell ->
// CustomerDesktopHeader -> CustomerLocaleRegionControl -> i18n/LocaleProvider, which
// reaches expo-localization (-> expo-modules-core) and the native `expo` global that
// does not exist under happy-dom (`__DEV__ is not defined`). Device locale is not
// under test, so mock the module at the seam — the same pattern the other screen
// render tests use.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

// #1665: SubscriptionSection can mount ManageSubscriptionRow (native-only).
// The billing hook's import chain reaches expo-crypto's native module, so mock
// the hook at the seam. On this web render the row never mounts (the web
// Customer Center client reports unsupported), so the mock is never invoked —
// customer-account-settings-manage.render.test.tsx covers the row itself.
vi.mock("@mobile/billing/useGoGoPassPurchase", () => ({
  useGoGoPassPurchase: vi.fn(),
}));

const clientPost = vi.fn();
const clientGet = vi.fn();
const clientPatch = vi.fn();
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({
    get: clientGet,
    post: clientPost,
    patch: clientPatch,
  }),
  resetSharedMobileApiClientForTests: () => {},
}));

const requestPushRegistration = vi.hoisted(() => vi.fn());
const unregisterPushDevice = vi.hoisted(() => vi.fn());
const peekPushPermission = vi.hoisted(() =>
  vi.fn(async (): Promise<"granted" | "denied" | "undetermined" | "unsupported" | "disabled"> => "granted"),
);
vi.mock("@mobile/push/pushRegistration", () => ({
  requestCurrentPlatformPushRegistration: requestPushRegistration,
  unregisterCurrentPlatformPushDevice: unregisterPushDevice,
  peekCurrentPlatformPushPermissionStatus: peekPushPermission,
}));

const openAppSettings = vi.hoisted(() =>
  vi.fn(async () => ({ ok: true as const, method: "linking_open_settings" as const })),
);
vi.mock("@mobile/lib/openAppSettings", () => ({
  openAppSettings,
}));

const peekOsGrantStatuses = vi.hoisted(() =>
  vi.fn(async () => ({
    notifications: null,
    media: null,
    usageAccess: null,
    tracking: null,
  })),
);
vi.mock("@mobile/consent/peekOsGrantStatuses", () => ({
  peekOsGrantStatuses,
}));

const trackPushPermissionRequested = vi.hoisted(() => vi.fn());
const trackPushPermissionGranted = vi.hoisted(() => vi.fn());
const trackPushPermissionDenied = vi.hoisted(() => vi.fn());
const trackPushOpenSettings = vi.hoisted(() => vi.fn());
vi.mock("@mobile/push/pushPermissionTelemetry", () => ({
  trackPushPermissionRequested,
  trackPushPermissionGranted,
  trackPushPermissionDenied,
  trackPushOpenSettings,
}));

// Server-truth notification preferences: default the shared GET to "email
// available but OFF" (a member who has never opted in), which is what the
// backend actually reports for an absent preference row.
const emailOffState = {
  email: { enabled: false, available: true, comingSoon: false },
  line: { enabled: false, available: false, comingSoon: true },
  push: { enabled: false, available: true, comingSoon: false },
};

const mockLogout = vi.fn().mockResolvedValue(undefined);
vi.mock("@mobile/auth/useMobileLogout", () => ({
  useMobileLogout: () => ({ logout: mockLogout, pending: false }),
}));

const activeSession = vi.hoisted(() => ({
  _id: "user-a",
  access_token: "backend-user-a",
  email: "seeker@example.com",
  provider: undefined as string | undefined,
  has_email_password: undefined as boolean | undefined,
}));
const sessionState = vi.hoisted(() => ({
  current: activeSession as
    | typeof activeSession
    | {
        _id: string;
        access_token: string;
        email: string;
      },
}));
const getSession = vi.fn(async () => sessionState.current);
const getSessionStore = vi.fn(async () => ({ getSession }));
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: () => getSessionStore(),
  resetSharedSessionStoreForTests: () => {},
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => activeSession,
}));

const sessionLogins = vi.hoisted(() => ({ ids: ["firebase-user-a"] }));
vi.mock("@mobile/auth/session", async () => {
  const actual = await vi.importActual<typeof import("@mobile/auth/session")>(
    "@mobile/auth/session",
  );
  return {
    ...actual,
    resolveMobileSessionFirebaseIds: () => sessionLogins.ids,
  };
});

// Change-password seam — the section dynamic-imports the module, so mocking it
// keeps firebase/auth out of the render suite while exercising the UI wiring.
const hasEmailPasswordCredential = vi.fn(() => false);
const changeEmailPassword = vi.fn();
const confirmEmailPassword = vi.fn();
const sendEmailPasswordReset = vi.fn();
vi.mock("@mobile/auth/emailPasswordAuth", () => ({
  getEmailPasswordCredentialOwner: () =>
    hasEmailPasswordCredential()
      ? Promise.resolve({
          email: activeSession.email,
          uid: "firebase-user-a",
        })
      : Promise.resolve(null),
  hasEmailPasswordCredential: () => hasEmailPasswordCredential(),
  changeEmailPassword: (...args: unknown[]) => changeEmailPassword(...args),
  confirmEmailPassword: (...args: unknown[]) => confirmEmailPassword(...args),
  sendEmailPasswordReset: (...args: unknown[]) =>
    sendEmailPasswordReset(...args),
}));

import { ApiError } from "@mobile/api/client";
import { CustomerAccountSettingsScreen } from "@mobile/screens/CustomerAccountSettingsScreen";
import { ToastProvider } from "@mobile/components/Toast";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import {
  authEmailNoticeMessages,
  authSendErrorMessages,
  toastErrorMessages,
} from "@mobile/i18n/toastMessages";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";
import {
  REMEMBERED_SIGN_IN_STORAGE_KEY,
  readRememberedSignIn,
  resetRememberedSignInForTests,
} from "@mobile/auth/rememberedSignIn";
import { holdAnimationCallbacks } from "@mobile/test-support/reanimatedStub";

/** Sign-in B1: what Welcome back remembers on this phone. */
function rememberMemberOnPhone() {
  globalThis.localStorage.setItem(
    REMEMBERED_SIGN_IN_STORAGE_KEY,
    JSON.stringify({ method: "line", name: "Nida" }),
  );
  resetRememberedSignInForTests();
}

// Wave B (B2) per-screen UX pass for the account-settings screen. RENDER suite: it
// MOUNTS the screen (react-native -> react-native-web, happy-dom) to prove it still
// renders, which is the meaningful regression guard here.
//
// This is the rare screen where NO Wave A foundation has an adoption point, and the
// test documents why with a source-signal check that the screen stayed dependency-free
// of the interaction primitives (so a future reviewer sees the skip was deliberate,
// not forgotten):
//   - KeyboardAwareScreen: SKIPPED — the page's only TextInput (the account
//     deletion confirmation) lives inside the AccountPageShell ScrollView, so a
//     nested keyboard-aware scroll is not adopted (it would fight the shell's own
//     scroll). The change-password fields live in the guide pop-up (triage D4).
//   - haptics.impact (setting change): SKIPPED — the Line/Email toggles are display-only
//     "Coming soon" placeholders. They render a real react-native Switch for web parity,
//     but each is permanently `disabled` with no state setter, so there is no setting
//     change to confirm.
//   - haptics.success (save): SKIPPED — the only save-like control is the subscription
//     button, which is permanently `disabled`.
//   - useToast: ADOPTED — the PDPA "Request data export / account deletion" actions confirm via toast.
//   - Skeleton + RefreshControl: SKIPPED — the screen renders a static fixture, not a
//     backend/fixture resource behind a loading state.
//   - hitSlop: SKIPPED — the only chevron is the back row, whose Pressable target is the
//     full 48px row (>= 44px), so its tap target already meets the minimum.
const settingsSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../screens/CustomerAccountSettingsScreen.tsx",
  ),
  "utf8",
);

// The screen now consumes useToast() (PDPA actions), so mount inside a ToastProvider — the same
// pattern the other useToast-backed screen render tests use.
const renderScreen = () =>
  render(
    createElement(
      ThemeProvider,
      {},
      createElement(
        LocaleProvider,
        {},
        createElement(
          ToastProvider,
          {},
          createElement(CustomerAccountSettingsScreen),
        ),
      ),
    ),
  );

// #2219 — mount, then let the server-preference read settle INSIDE act(). The
// push button is a react-native-web Pressable, which commits its `disabled` and
// `onPress` into the press responder from a passive effect. A findByRole(...)
// resolves the moment the DOM commits and RTL then waits only one setTimeout(0);
// under a busy event loop (CI, coverage) that timer fires before React's deferred
// effect flush, so a click landing there is dropped as still-disabled. Settling
// inside act() flushes render + effects first, so the click always reaches onPress.
const renderScreenSettled = async () => {
  renderScreen();
  await act(async () => {});
};

beforeEach(() => {
  sessionState.current = activeSession;
  getSession.mockReset();
  getSession.mockImplementation(async () => sessionState.current);
  getSessionStore.mockReset();
  getSessionStore.mockImplementation(async () => ({ getSession }));
  mockLogout.mockClear();
});

describe("CustomerAccountSettingsScreen (render)", () => {
  beforeEach(() => {
    clientPost.mockReset();
    clientGet.mockReset();
    clientGet.mockResolvedValue(emailOffState);
    clientPatch.mockReset();
    clientPatch.mockResolvedValue(emailOffState);
    requestPushRegistration.mockReset();
    requestPushRegistration.mockResolvedValue("registered");
    unregisterPushDevice.mockReset();
    unregisterPushDevice.mockResolvedValue(true);
    peekPushPermission.mockReset();
    peekPushPermission.mockResolvedValue("granted");
    openAppSettings.mockReset();
    openAppSettings.mockResolvedValue({
      ok: true,
      method: "linking_open_settings",
    });
    peekOsGrantStatuses.mockReset();
    peekOsGrantStatuses.mockResolvedValue({
      notifications: null,
      media: null,
      usageAccess: null,
      tracking: null,
    });
    trackPushPermissionRequested.mockReset();
    trackPushPermissionGranted.mockReset();
    trackPushPermissionDenied.mockReset();
    trackPushOpenSettings.mockReset();
    process.env.EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS = "1";
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("mounts without throwing", () => {
    expect(() => renderScreen()).not.toThrow();
  });

  it("renders the subscription, notification, community, and PDPA data-rights sections", () => {
    renderScreen();
    // Section titles (the topbar title duplicates "Account Settings").
    expect(screen.getAllByText("Account Settings").length).toBeGreaterThan(0);
    expect(screen.getByText("Appearance")).toBeTruthy();
    expect(screen.getByText("System default")).toBeTruthy();
    expect(screen.getByText("Light")).toBeTruthy();
    expect(screen.getByText("Dark")).toBeTruthy();
    expect(screen.getByText("Your Subscription")).toBeTruthy();
    expect(
      screen.getByText("Receive Notifications about Updates"),
    ).toBeTruthy();
    expect(screen.getByText("Join our Community")).toBeTruthy();
    // PDPA data rights (web parity): export + deletion actions.
    expect(screen.getByText("Request data export")).toBeTruthy();
    expect(screen.getByText("Request account deletion")).toBeTruthy();
  });

  // Behaviour change (email notifications shipped): the email channel now has a
  // real Resend transport and a real per-user opt-in, so ONLY the LINE row keeps
  // the Coming-soon badge. This assertion was previously `toBe(2)`.
  it("renders both notification rows, with Coming soon on LINE only", () => {
    renderScreen();
    expect(screen.getByText("Notifications via Line")).toBeTruthy();
    expect(screen.getByText("Notifications via Email")).toBeTruthy();
    expect(screen.getAllByText("Coming soon").length).toBe(1);
  });

  // react-native-web's Switch renders a real <input type="checkbox" role="switch">,
  // so the meaningful assertions are the input's checked/disabled properties.
  const emailSwitch = () =>
    screen.getByLabelText("Notifications via Email") as HTMLInputElement;
  const lineSwitch = () =>
    screen.getByLabelText("Notifications via Line") as HTMLInputElement;

  it("email toggle > given the server reports opted-out > then the switch starts OFF and enabled", async () => {
    renderScreen();

    await waitFor(() => {
      expect(clientGet).toHaveBeenCalledWith("/notifications/preferences", {
        expectedSessionIdentity: {
          accessToken: "backend-user-a",
          accountId: "user-a",
        },
      });
    });
    await waitFor(() => {
      expect(emailSwitch().disabled).toBe(false);
    });
    expect(emailSwitch().checked).toBe(false);
  });

  it("email toggle > given a tap > then it PATCHes the opt-in and reflects the confirmed state", async () => {
    clientPatch.mockResolvedValue({
      email: { enabled: true, available: true, comingSoon: false },
      line: { enabled: false, available: false, comingSoon: true },
    });
    renderScreen();

    await waitFor(() => {
      expect(emailSwitch().disabled).toBe(false);
    });
    fireEvent.click(emailSwitch());

    await waitFor(() => {
      expect(clientPatch).toHaveBeenCalledWith(
        "/notifications/preferences",
        { email: true },
        undefined,
        {
          expectedSessionIdentity: {
            accessToken: "backend-user-a",
            accountId: "user-a",
          },
        },
      );
    });
    await waitFor(() => {
      expect(emailSwitch().checked).toBe(true);
    });
  });

  // #1866 — the email toggle was the only save on this screen that succeeded in
  // silence. Every other save here confirms (password -> passwordChanged, PDPA
  // -> its own toast), and only the FAILURE path toasted, so a member who
  // toggled and saw nothing could not tell a stored preference from a dropped
  // one. The switch position alone is not the confirmation: it flips
  // optimistically before the PATCH resolves.
  it("email toggle > given the PATCH succeeds > then it confirms the saved choice", async () => {
    clientPatch.mockResolvedValue({
      email: { enabled: true, available: true, comingSoon: false },
      line: { enabled: false, available: false, comingSoon: true },
    });
    renderScreen();

    await waitFor(() => {
      expect(emailSwitch().disabled).toBe(false);
    });
    fireEvent.click(emailSwitch());

    await waitFor(() => {
      expect(screen.getByText("Email notifications are on.")).toBeTruthy();
    });
  });

  // The confirmation must quote the SERVER, not the tap. If the backend stored
  // something other than what was asked for (verification lapsed between the
  // read and the write, a clamp, a partial payload coerced to false), echoing
  // the request would tell the member their choice was saved while the switch
  // next to the toast says the opposite.
  it("email toggle > given the server stores a different value > then the confirmation reports the server's", async () => {
    clientPatch.mockResolvedValue({
      email: { enabled: false, available: true, comingSoon: false },
      line: { enabled: false, available: false, comingSoon: true },
    });
    renderScreen();

    await waitFor(() => {
      expect(emailSwitch().disabled).toBe(false);
    });
    // The member asks for ON.
    fireEvent.click(emailSwitch());

    await waitFor(() => {
      expect(screen.getByText("Email notifications are off.")).toBeTruthy();
    });
    expect(screen.queryByText("Email notifications are on.")).toBeNull();
    expect(emailSwitch().checked).toBe(false);
  });

  it("email toggle > given the PATCH fails > then it rolls back and toasts", async () => {
    clientPatch.mockRejectedValue(new Error("backend down"));
    renderScreen();

    await waitFor(() => {
      expect(emailSwitch().disabled).toBe(false);
    });
    fireEvent.click(emailSwitch());

    await waitFor(() => {
      expect(
        screen.getByText(toastErrorMessages.submitRequestFailed),
      ).toBeTruthy();
    });
    expect(emailSwitch().checked).toBe(false);
  });

  it("email toggle > given the address is unverified > then the switch stays disabled with a note", async () => {
    clientGet.mockResolvedValue({
      email: { enabled: false, available: false, comingSoon: false },
      line: { enabled: false, available: false, comingSoon: true },
    });
    renderScreen();

    expect(
      await screen.findByText(
        "Verify your email address to receive email notifications.",
      ),
    ).toBeTruthy();
    expect(emailSwitch().disabled).toBe(true);
  });

  it("email toggle > given the preference read fails > then the switch stays OFF and disabled (fail safe)", async () => {
    clientGet.mockRejectedValue(new Error("network"));
    renderScreen();

    await waitFor(() => {
      expect(clientGet).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(emailSwitch().disabled).toBe(true);
    });
    expect(emailSwitch().checked).toBe(false);
    expect(clientPatch).not.toHaveBeenCalled();
  });

  it("LINE row > given no transport exists > then its switch stays disabled", async () => {
    renderScreen();

    await waitFor(() => {
      expect(clientGet).toHaveBeenCalled();
    });
    expect(lineSwitch().disabled).toBe(true);
  });

  it("push opt-in > never prompts on launch and waits for the explicit action", async () => {
    renderScreen();

    expect(
      await screen.findByRole("button", { name: "Turn on notifications" }),
    ).toBeTruthy();
    expect(requestPushRegistration).not.toHaveBeenCalled();
    expect(peekPushPermission).not.toHaveBeenCalled();
    expect(screen.getByText("Notifications are off.")).toBeTruthy();
  });

  it("push opt-in > shows a primer before the first OS permission request", async () => {
    peekPushPermission.mockResolvedValue("undetermined");
    clientPatch.mockResolvedValue({
      ...emailOffState,
      push: { enabled: true, available: true, comingSoon: false },
    });
    await renderScreenSettled();

    fireEvent.click(
      screen.getByRole("button", { name: "Turn on notifications" }),
    );

    expect(await screen.findByText("Turn on notifications?")).toBeTruthy();
    expect(
      screen.getByText(
        "GoGoCash uses notifications to tell you when cashback and rewards update. You can change this anytime.",
      ),
    ).toBeTruthy();
    expect(requestPushRegistration).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    await waitFor(() => {
      expect(requestPushRegistration).toHaveBeenCalledWith("en");
    });
    expect(trackPushPermissionRequested).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Notifications are on.")).toBeTruthy();
    expect(trackPushPermissionGranted).toHaveBeenCalledTimes(1);
  });

  it("push opt-in > dismissing the primer does not request the OS permission", async () => {
    peekPushPermission.mockResolvedValue("undetermined");
    await renderScreenSettled();

    fireEvent.click(
      screen.getByRole("button", { name: "Turn on notifications" }),
    );
    expect(await screen.findByText("Turn on notifications?")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Not now" }));

    await waitFor(() => {
      expect(screen.queryByText("Turn on notifications?")).toBeNull();
    });
    expect(requestPushRegistration).not.toHaveBeenCalled();
    expect(trackPushPermissionRequested).not.toHaveBeenCalled();
  });

  it("push opt-in > a first device can opt in when reachability is not established yet", async () => {
    clientGet.mockResolvedValue({
      ...emailOffState,
      push: { enabled: false, available: false, comingSoon: false },
    });
    renderScreen();

    expect(
      await screen.findByRole("button", { name: "Turn on notifications" }),
    ).toBeTruthy();
    expect(
      screen.queryByText("Notifications are not available in this app version."),
    ).toBeNull();
    expect(requestPushRegistration).not.toHaveBeenCalled();
  });

  it("push opt-in > exposes an accessible loading state while registration is pending", async () => {
    let resolveRegistration: ((value: string) => void) | undefined;
    requestPushRegistration.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRegistration = resolve;
        }),
    );
    await renderScreenSettled();

    fireEvent.click(
      screen.getByRole("button", { name: "Turn on notifications" }),
    );
    // Peek resolves before registration; wait for the intentional request.
    await waitFor(() => {
      expect(requestPushRegistration).toHaveBeenCalledTimes(1);
    });

    const pending = await screen.findByRole("button", {
      name: "Turning on notifications…",
    });
    expect(pending.hasAttribute("disabled")).toBe(true);
    // #2219 — resolving without awaiting left this render alive into the next
    // test, so the denial copy (or a missing retry) appeared at random.
    resolveRegistration?.("denied");
    expect(
      await screen.findByText(
        "Notifications are blocked in your device or browser settings.",
      ),
    ).toBeTruthy();
  });

  it("push opt-in > permission denial on web keeps Retry (Open Settings is native-only)", async () => {
    requestPushRegistration.mockResolvedValue("denied");
    await renderScreenSettled();

    fireEvent.click(
      screen.getByRole("button", { name: "Turn on notifications" }),
    );

    expect(
      await screen.findByText(
        "Notifications are blocked in your device or browser settings.",
      ),
    ).toBeTruthy();
    // Render suite is react-native-web — Open Settings is native-only.
    expect(
      screen.getByRole("button", { name: "Retry notifications" }),
    ).toBeTruthy();
    expect(clientPatch).not.toHaveBeenCalledWith(
      "/notifications/preferences",
      { push: true },
      undefined,
      expect.anything(),
    );
    expect(openAppSettings).not.toHaveBeenCalled();
  });

  it("push opt-in > already-denied OS state stays opted out without re-requesting", async () => {
    peekPushPermission.mockResolvedValue("denied");
    await renderScreenSettled();

    fireEvent.click(
      screen.getByRole("button", { name: "Turn on notifications" }),
    );

    expect(
      await screen.findByText(
        "Notifications are blocked in your device or browser settings.",
      ),
    ).toBeTruthy();
    expect(requestPushRegistration).not.toHaveBeenCalled();
    expect(trackPushPermissionDenied).toHaveBeenCalledWith({
      isReprompt: true,
    });
  });

  it("push opt-in > registration failure remains opted out with a useful retry state", async () => {
    requestPushRegistration.mockResolvedValue("failed");
    await renderScreenSettled();

    fireEvent.click(
      screen.getByRole("button", { name: "Turn on notifications" }),
    );

    expect(
      await screen.findByText(
        "Could not turn on notifications. Check your connection and try again.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Retry notifications" }),
    ).toBeTruthy();
  });

  it("push opt-in > unsupported browsers get an explicit unsupported state", async () => {
    requestPushRegistration.mockResolvedValue("unsupported");
    await renderScreenSettled();

    fireEvent.click(
      screen.getByRole("button", { name: "Turn on notifications" }),
    );

    expect(
      await screen.findByText(
        "This device or browser does not support push notifications.",
      ),
    ).toBeTruthy();
  });

  it("push opt-in > registers first, then persists push_enabled and reports enabled", async () => {
    clientPatch.mockResolvedValue({
      ...emailOffState,
      push: { enabled: true, available: true, comingSoon: false },
    });
    await renderScreenSettled();

    fireEvent.click(
      screen.getByRole("button", { name: "Turn on notifications" }),
    );

    await waitFor(() => {
      expect(requestPushRegistration).toHaveBeenCalledWith("en");
      expect(clientPatch).toHaveBeenCalledWith(
        "/notifications/preferences",
        { push: true },
        undefined,
        expect.anything(),
      );
    });
    expect(requestPushRegistration.mock.invocationCallOrder[0]).toBeLessThan(
      clientPatch.mock.invocationCallOrder[0],
    );
    expect(await screen.findByText("Notifications are on.")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Turn off notifications" }),
    ).toBeTruthy();
  });

  it("push opt-in > preference failure remains opted out after registration", async () => {
    clientPatch.mockRejectedValue(new Error("backend down"));
    await renderScreenSettled();

    fireEvent.click(
      screen.getByRole("button", { name: "Turn on notifications" }),
    );

    expect(
      await screen.findByText(
        "Could not turn on notifications. Check your connection and try again.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Retry notifications" }),
    ).toBeTruthy();
  });

  it("push opt-in > the client rollout flag exposes a disabled state without prompting", async () => {
    process.env.EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS = "0";
    renderScreen();

    expect(
      await screen.findByText(
        "Notifications are not available in this app version.",
      ),
    ).toBeTruthy();
    expect(requestPushRegistration).not.toHaveBeenCalled();
  });

  it("push opt-out > persists the opt-out and reports disabled", async () => {
    clientGet.mockResolvedValue({
      ...emailOffState,
      push: { enabled: true, available: true, comingSoon: false },
    });
    clientPatch.mockResolvedValue(emailOffState);
    await renderScreenSettled();

    fireEvent.click(
      screen.getByRole("button", { name: "Turn off notifications" }),
    );

    await waitFor(() =>
      expect(clientPatch).toHaveBeenCalledWith(
        "/notifications/preferences",
        { push: false },
        undefined,
        expect.anything(),
      ),
    );
    expect(await screen.findByText("Notifications are off.")).toBeTruthy();
  });

  it("pdpa export > given a successful POST /pdpa/data-export > then toasts with masked session email", async () => {
    clientPost.mockResolvedValue({
      requestId: "req-1",
      status: "sent",
      delivery: "attachment",
    });

    renderScreen();
    fireEvent.click(screen.getByText("Request data export"));

    await waitFor(() => {
      expect(clientPost).toHaveBeenCalledWith(
        "/pdpa/data-export",
        { locale: "en" },
        undefined,
        {
          expectedSessionIdentity: {
            accessToken: "backend-user-a",
            accountId: "user-a",
          },
        },
      );
    });
    await waitFor(() => {
      expect(screen.getByText(/Request submitted/)).toBeTruthy();
      expect(screen.getByText(/s\*\*\*@example\.com/)).toBeTruthy();
    });
  });

  it("pdpa export > given API failure > then keeps the user and shows an error toast", async () => {
    clientPost.mockRejectedValue(new Error("upstream failed"));

    renderScreen();
    fireEvent.click(screen.getByText("Request data export"));

    await waitFor(() => {
      expect(clientPost).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(
        screen.getByText(toastErrorMessages.submitRequestFailed),
      ).toBeTruthy();
    });
    expect(screen.getByText("Request data export")).toBeTruthy();
  });

  // #5722 (founder decision, 7 Nov 2026): the export email may have been
  // delivered. The failed request (503) and a request within 24 hours (429)
  // both carry PDPA_EXPORT_EMAIL_UNCONFIRMED, and the member reads these words.
  it.each([503, 429])(
    "pdpa export > given a %s with PDPA_EXPORT_EMAIL_UNCONFIRMED > then the member reads that the email could not be confirmed",
    async (status) => {
      const words =
        "We could not confirm your export email was sent. Check your inbox and spam folder; you can ask again in 24 hours.";
      clientPost.mockRejectedValue(new ApiError(words, status, "PDPA_EXPORT_EMAIL_UNCONFIRMED"));

      renderScreen();
      fireEvent.click(screen.getByText("Request data export"));

      expect(await screen.findByText(words)).toBeTruthy();
      expect(screen.queryByText(toastErrorMessages.submitRequestFailed)).toBeNull();
    },
  );
});

describe("CustomerAccountSettingsScreen — push OS consent (#2650) source signals", () => {
  it("wires native Open Settings + AppState resume after deny", () => {
    expect(settingsSource).toContain('openAppSettings({ surface: "notifications" })');
    expect(settingsSource).toContain("pushPermissionCopy.openSettings");
    expect(settingsSource).toContain('AppState.addEventListener("change"');
    expect(settingsSource).toContain("PushPermissionPrimer");
    expect(settingsSource).toContain("peekCurrentPlatformPushPermissionStatus");
    expect(settingsSource).toContain("trackPushOpenSettings");
    // Web cannot open OS notification settings — keep Retry there.
    expect(settingsSource).toContain('Platform.OS === "web"');
  });

  it("does not prompt push from cold-start layout paths", () => {
    expect(settingsSource).not.toContain("cookies");
  });
});

describe("CustomerAccountSettingsScreen — Wave B foundations deliberately not applicable (source signals)", () => {
  // The screen's own TextInput is the account-deletion confirmation; the
  // change-password fields moved into the guide pop-up (slice 1.4 triage D4,
  // 11 Dec 2026). It still does NOT adopt a standalone KeyboardAwareScreen —
  // the whole page already lives inside the AccountPageShell ScrollView, so the
  // field stays reachable when the keyboard is up without a second scroll
  // container fighting the shell's.
  it("keeps its text input inside the AccountPageShell scroll (no nested KeyboardAwareScreen)", () => {
    expect(settingsSource).toContain("TextInput");
    expect(settingsSource).not.toContain("KeyboardAwareScreen");
  });

  // Superseded (email notifications shipped): the email Switch is now a REAL
  // setting change wired to PATCH /notifications/preferences, so the old
  // "display-only, no setter" signal no longer describes the screen. What still
  // holds — and is worth pinning — is that the LINE row has no setter.
  it("wires the email toggle to the backend and leaves LINE without a setter", () => {
    expect(settingsSource).toContain("<Switch");
    expect(settingsSource).toContain("onValueChange");
    expect(settingsSource).toContain("createNotificationsApi");
    expect(settingsSource).not.toContain("setIsLineEnabled");
  });

  it("still dims a switch while it is genuinely disabled so it READS as disabled", () => {
    // User report 2026-07-10: a functionally disabled switch rendered at full
    // strength (dark mode even showed a live mint on-track) invites taps that do
    // nothing. The dimming now applies conditionally — only when disabled.
    expect(settingsSource).toMatch(/switchDisabled:[\s\S]*?opacity: 0\.5/);
    expect(settingsSource).toMatch(
      /style=\{disabled \? styles\.switchDisabled : undefined\}/,
    );
  });

  it("uses the web LINE brand logo for the Line notification row (not a generic chat bubble)", () => {
    // Web parity: the Line row uses the ported LineAppIcon SVG, not the phosphor MessageCircle bubble.
    expect(settingsSource).toContain("LineAppIcon");
    expect(settingsSource).not.toContain("MessageCircle");
  });

  it("renders Join-our-Community cards as the web banner images (not flat color + text glyph)", () => {
    // Web parity: each card is the baked PNG banner from assets/account-settings-community/<id>.png.
    expect(settingsSource).toContain("account-settings-community/facebook.png");
    expect(settingsSource).toContain("communityBanners");
    expect(settingsSource).toContain("<Image");
    // The old flat-color + letter-glyph approach is gone.
    expect(settingsSource).not.toContain("communityBrandStyles");
    expect(settingsSource).not.toContain("communityGlyph");
  });

  // Country selector (2026-07-10): the screen lives at the /language route yet
  // carried no language or region UI — the only picker was the desktop header
  // globe. This section gives settings muscle-memory a home for both.
  describe("language & country section", () => {
    it("renders both languages and the active country", () => {
      globalThis.localStorage?.clear();
      renderScreen();

      expect(screen.getByText("Language & Country")).toBeTruthy();
      expect(screen.getByText("English")).toBeTruthy();
      expect(screen.getByText("ไทย")).toBeTruthy();
      expect(screen.getByLabelText("Change country").textContent).toContain(
        "Thailand",
      );
    });

    /*
     * #1428 — the header named both settings at once and neither control said
     * which it was, so the flag list and the flag row read as one ambiguous
     * group. Both labels were already in the catalogs with Thai, so this is a
     * labelling fix, not new copy.
     */
    it("labels the language control and the country control separately", () => {
      globalThis.localStorage?.clear();
      renderScreen();

      expect(screen.getByText("Language")).toBeTruthy();
      expect(screen.getByText("Country")).toBeTruthy();
      // The section header stays — the sub-labels sit under it, not instead of it.
      expect(screen.getByText("Language & Country")).toBeTruthy();
    });

    it("given a tap on ไทย > then the Thai locale persists", () => {
      globalThis.localStorage?.clear();
      renderScreen();

      fireEvent.click(screen.getByText("ไทย"));

      expect(globalThis.localStorage.getItem("gogocash.locale")).toBe("th");
    });

    it("given a country pick via the row > then the region sheet opens and the choice persists", () => {
      globalThis.localStorage?.clear();
      renderScreen();

      fireEvent.click(screen.getByLabelText("Change country"));
      fireEvent.click(screen.getByText("Singapore"));

      expect(globalThis.localStorage.getItem("gogocash.region")).toBe("SG");
      expect(screen.getByLabelText("Change country").textContent).toContain(
        "Singapore",
      );
    });
  });
});

// The toast a sent deletion shows. Matched whole: the date the server returns
// also shows the "Deletion scheduled" card now (#9044 review).
const DELETION_SCHEDULED_TOAST =
  "Deletion scheduled. Your account will be permanently removed in 30 days.";

// Google Play launch blocker (2026-07-11): the deletion button was a no-op
// toast. Founder-decided semantics: 30-day soft delete via the real backend.
describe("account deletion (Play policy)", () => {
  beforeEach(() => {
    clientGet.mockReset();
    clientGet.mockImplementation(async (path: string) =>
      path === "/customer-billing/gogopass"
        ? {
            allowedProductIds: ["gogopass_monthly"],
            appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
            enabled: true,
            entitlementId: "gogopass",
            isActive: false,
            status: "none",
          }
        : emailOffState,
    );
  });

  /*
   * #1429 — a two-tap guard that a mis-tap can pass is not a guard.
   *
   * The confirm used to be a second press of the SAME button in the SAME
   * position, so an accidental double tap, a fat-finger while scrolling, or a
   * curious tap to see what happens all landed on the same irreversible
   * outcome as a deliberate decision — and it takes the member's cashback
   * balance and history with it. The gate now requires typing DELETE, which no
   * mis-tap can produce.
   */
  it("#1429 > given the confirm step is armed > then a typed confirmation is required and the request is blocked", async () => {
    clientPost.mockClear();
    renderScreen();

    fireEvent.click(screen.getByText("Request account deletion"));

    const field = await screen.findByLabelText("Type DELETE to confirm");
    expect(field).toBeTruthy();

    // The destructive control is present but inert until the word matches.
    const confirm = screen.getByText("Permanently delete my account");
    fireEvent.click(confirm);
    expect(clientPost).not.toHaveBeenCalled();
  });

  it("#1429 > given a near-miss confirmation > then it still refuses to delete", async () => {
    clientPost.mockClear();
    renderScreen();

    fireEvent.click(screen.getByText("Request account deletion"));
    const field = await screen.findByLabelText("Type DELETE to confirm");

    for (const attempt of ["delete", "DELET", "DELETE ME", " "]) {
      fireEvent.change(field, { target: { value: attempt } });
      fireEvent.click(screen.getByText("Permanently delete my account"));
    }

    expect(clientPost).not.toHaveBeenCalled();
  });

  it("#1429 > given DELETE is typed > then the deletion proceeds", async () => {
    clientPost.mockClear();
    clientPost.mockResolvedValue({
      deletionScheduledFor: "2026-08-10T00:00:00.000Z",
    });
    renderScreen();

    fireEvent.click(screen.getByText("Request account deletion"));
    const field = await screen.findByLabelText("Type DELETE to confirm");
    fireEvent.change(field, { target: { value: "DELETE" } });
    fireEvent.click(screen.getByText("Permanently delete my account"));

    expect(await screen.findByText(DELETION_SCHEDULED_TOAST)).toBeTruthy();
  });

  it("given a single tap > then it arms a confirm step and fires no request", async () => {
    clientPost.mockClear();
    renderScreen();

    fireEvent.click(screen.getByText("Request account deletion"));

    // #1429 — arming now reveals a typed gate rather than a second tap target.
    expect(await screen.findByLabelText("Type DELETE to confirm")).toBeTruthy();
    expect(clientPost).not.toHaveBeenCalled();
  });

  it("given an active GoGoPass > then warns that account deletion does not cancel billing before confirmation", async () => {
    clientGet.mockImplementation(async (path: string) =>
      path === "/customer-billing/gogopass"
        ? {
            allowedProductIds: ["gogopass_monthly"],
            appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
            enabled: true,
            entitlementId: "gogopass",
            isActive: true,
            managementUrl:
              "https://play.google.com/store/account/subscriptions",
            status: "active",
          }
        : emailOffState,
    );
    renderScreen();

    fireEvent.click(screen.getByText("Request account deletion"));

    expect(
      await screen.findByText(
        /Deleting your GoGoCash account does not cancel App Store, Google Play, or web subscription billing/,
      ),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", {
          name: "Manage subscription before deleting",
        })
        .getAttribute("href"),
    ).toBe("/membership");
    expect(await screen.findByLabelText("Type DELETE to confirm")).toBeTruthy();
    expect(clientPost).not.toHaveBeenCalled();
  });

  it("given an active GoGoPass while the sales flag is off > then opens the provider management URL directly", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "0");
    const managementUrl = "https://play.google.com/store/account/subscriptions";
    const openUrl = vi.spyOn(Linking, "openURL").mockResolvedValue(true);
    clientGet.mockImplementation(async (path: string) =>
      path === "/customer-billing/gogopass"
        ? {
            allowedProductIds: ["gogopass_monthly"],
            appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
            enabled: true,
            entitlementId: "gogopass",
            isActive: true,
            managementUrl,
            status: "active",
          }
        : emailOffState,
    );

    try {
      renderScreen();
      fireEvent.click(screen.getByText("Request account deletion"));
      fireEvent.click(
        await screen.findByText("Manage subscription before deleting"),
      );

      expect(openUrl).toHaveBeenCalledWith(managementUrl);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("given subscription status cannot be verified > then warns instead of assuming no active billing", async () => {
    clientGet.mockImplementation(async (path: string) => {
      if (path === "/customer-billing/gogopass") {
        throw new Error("billing status unavailable");
      }
      return emailOffState;
    });
    renderScreen();

    fireEvent.click(screen.getByText("Request account deletion"));

    expect(
      await screen.findByText(
        /We could not verify whether GoGoPass billing is active/,
      ),
    ).toBeTruthy();
    expect(await screen.findByLabelText("Type DELETE to confirm")).toBeTruthy();
  });

  it("given the GoGoPass sales flag and provider are disabled > still warns before deletion", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "0");
    clientGet.mockImplementation(async (path: string) =>
      path === "/customer-billing/gogopass"
        ? {
            enabled: false,
            managementUrl:
              "https://play.google.com/store/account/subscriptions",
            status: "disabled",
          }
        : emailOffState,
    );

    try {
      renderScreen();
      fireEvent.click(screen.getByText("Request account deletion"));

      expect(
        await screen.findByText(
          /We could not verify whether GoGoPass billing is active/,
        ),
      ).toBeTruthy();
      expect(clientGet).toHaveBeenCalledWith("/customer-billing/gogopass", {
        expectedSessionIdentity: {
          accessToken: "backend-user-a",
          accountId: "user-a",
        },
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("given secure session storage fails > then resets the preflight so the customer can retry", async () => {
    getSessionStore.mockRejectedValueOnce(
      new Error("secure storage unavailable"),
    );
    renderScreen();

    fireEvent.click(screen.getByText("Request account deletion"));

    expect(
      await screen.findByText(
        "Could not submit your request. Please try again.",
      ),
    ).toBeTruthy();

    // The toast is emitted before the finally block clears the preflight. Wait
    // for the pending label to reset so a coverage-slowed retry is not swallowed.
    const retryButtonLabel = await screen.findByText(
      "Request account deletion",
    );
    fireEvent.click(retryButtonLabel);
    expect(await screen.findByLabelText("Type DELETE to confirm")).toBeTruthy();
  });

  it("given tap + confirm > then POSTs /user/account-deletion and signs out", async () => {
    clientPost.mockClear();
    mockLogout.mockClear();
    clientPost.mockResolvedValue({
      deletionScheduledFor: "2026-08-10T00:00:00.000Z",
    });
    rememberMemberOnPhone();
    renderScreen();

    fireEvent.click(screen.getByText("Request account deletion"));
    // #1429 — confirming is now typing DELETE, not tapping the same spot twice.
    fireEvent.change(await screen.findByLabelText("Type DELETE to confirm"), {
      target: { value: "DELETE" },
    });
    fireEvent.click(screen.getByText("Permanently delete my account"));

    expect(await screen.findByText(DELETION_SCHEDULED_TOAST)).toBeTruthy();
    expect(clientPost).toHaveBeenCalledWith(
      "/user/account-deletion",
      undefined,
      undefined,
      {
        expectedSessionIdentity: {
          accessToken: "backend-user-a",
          accountId: "user-a",
        },
      },
    );
    expect(mockLogout).toHaveBeenCalledWith({
      expectedAccessToken: "backend-user-a",
    });
    // Sign-in B1: the deleted member's first name and method leave the phone too.
    expect(
      globalThis.localStorage.getItem(REMEMBERED_SIGN_IN_STORAGE_KEY),
    ).toBeNull();
    expect(await readRememberedSignIn()).toBeNull();
  });

  it("does not log out B when A's deletion response arrives after an account switch", async () => {
    let resolveDeletion: (() => void) | undefined;
    clientPost.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDeletion = () =>
            resolve({
              deletionScheduledFor: "2026-08-10T00:00:00.000Z",
            });
        }),
    );
    renderScreen();

    fireEvent.click(screen.getByText("Request account deletion"));
    // #1429 — confirming is now typing DELETE, not tapping the same spot twice.
    fireEvent.change(await screen.findByLabelText("Type DELETE to confirm"), {
      target: { value: "DELETE" },
    });
    fireEvent.click(screen.getByText("Permanently delete my account"));
    await waitFor(() => {
      expect(clientPost).toHaveBeenCalledWith(
        "/user/account-deletion",
        undefined,
        undefined,
        {
          expectedSessionIdentity: {
            accessToken: "backend-user-a",
            accountId: "user-a",
          },
        },
      );
    });
    sessionState.current = {
      _id: "user-b",
      access_token: "backend-user-b",
      email: "new@example.com",
    };
    getSession.mockImplementation(async () => sessionState.current);
    resolveDeletion?.();

    await waitFor(() => {
      expect(screen.getByText(DELETION_SCHEDULED_TOAST)).toBeTruthy();
    });
    expect(mockLogout).not.toHaveBeenCalled();
  });

  it("given the backend rejects > then shows the shared error toast and stays signed in", async () => {
    clientPost.mockClear();
    mockLogout.mockClear();
    clientPost.mockRejectedValue(new Error("boom"));
    rememberMemberOnPhone();
    renderScreen();

    fireEvent.click(screen.getByText("Request account deletion"));
    // #1429 — confirming is now typing DELETE, not tapping the same spot twice.
    fireEvent.change(await screen.findByLabelText("Type DELETE to confirm"), {
      target: { value: "DELETE" },
    });
    fireEvent.click(screen.getByText("Permanently delete my account"));

    expect(
      await screen.findByText(
        "Could not complete your request. Please try again.",
      ),
    ).toBeTruthy();
    expect(mockLogout).not.toHaveBeenCalled();
    // Nothing was deleted, so Welcome back still knows them.
    expect(
      globalThis.localStorage.getItem(REMEMBERED_SIGN_IN_STORAGE_KEY),
    ).not.toBeNull();
    globalThis.localStorage.removeItem(REMEMBERED_SIGN_IN_STORAGE_KEY);
  });

  /**
   * `POST /user/account-deletion/cancel` existed server-side, guarded on
   * `anonymized_at: null` so it cannot resurrect a purged account — and nothing
   * in the app ever called it. The 30-day grace window was real but unreachable,
   * so a member who changed their mind had to open a support ticket.
   *
   * That also inverted the symmetry the Privacy Center already applies to
   * consent, where the in-file comment notes that easy-to-grant and
   * hard-to-withdraw is the asymmetry PDPA prohibits. Deletion was one tap plus
   * a typed word; undoing it was an email.
   */
  describe("cancel a scheduled deletion", () => {
    const profileWithPendingDeletion = {
      _id: "user-a",
      provider: "password",
      deletion_requested_at: "2026-08-01T00:00:00.000Z",
      deletion_scheduled_for: "2026-08-31T00:00:00.000Z",
    };

    const routeGet = (profile: unknown) => {
      clientGet.mockImplementation(async (path: string) => {
        if (path === "/user/profile") return profile;
        return emailOffState;
      });
    };

    it("given a pending deletion > then the scheduled date and a cancel action are shown", async () => {
      routeGet(profileWithPendingDeletion);
      renderScreen();

      expect(await screen.findByText(/Deletion scheduled/)).toBeTruthy();
      expect(screen.getByText("Keep my account")).toBeTruthy();
    });

    it("given no pending deletion > then no cancel action is offered", async () => {
      routeGet({ _id: "user-a", provider: "password" });
      renderScreen();

      // Wait for the profile read to settle before asserting an absence. It
      // is the section owner's read (#9044 review).
      await waitFor(() => {
        expect(clientGet).toHaveBeenCalledWith("/user/profile", {
          expectedSessionIdentity: {
            accessToken: "backend-user-a",
            accountId: "user-a",
          },
        });
      });
      expect(screen.queryByText("Keep my account")).toBeNull();
    });

    it("given the cancel action > then it POSTs the cancel route and clears the notice", async () => {
      routeGet(profileWithPendingDeletion);
      clientPost.mockClear();
      clientPost.mockResolvedValue({ cancelled: true });
      renderScreen();

      fireEvent.click(await screen.findByText("Keep my account"));

      await waitFor(() => {
        expect(clientPost).toHaveBeenCalledWith(
          "/user/account-deletion/cancel",
          undefined,
          undefined,
          {
            expectedSessionIdentity: {
              accessToken: "backend-user-a",
              accountId: "user-a",
            },
          },
        );
      });
      // The notice must clear without a reload, or the member cannot tell it worked.
      await waitFor(() => {
        expect(screen.queryByText("Keep my account")).toBeNull();
      });
      // Cancelling must never sign the member out — that is the delete path.
      expect(mockLogout).not.toHaveBeenCalled();
    });

    it("given the cancel request fails > then the notice stays so the member can retry", async () => {
      routeGet(profileWithPendingDeletion);
      clientPost.mockClear();
      clientPost.mockRejectedValue(new Error("network"));
      renderScreen();

      fireEvent.click(await screen.findByText("Keep my account"));

      expect(
        await screen.findByText(
          "Could not complete your request. Please try again.",
        ),
      ).toBeTruthy();
      expect(screen.getByText("Keep my account")).toBeTruthy();
    });
  });

  it("public deletion URL > given Play's Data safety form > then the /account-deletion route exists", () => {
    const route = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../../app/account-deletion.tsx",
      ),
      "utf8",
    );
    expect(route).toContain("account");
    expect(settingsSource).not.toContain(
      "this build has no backend wired here",
    );
  });
});

describe("CustomerAccountSettingsScreen GoGoPass rollout flag (render)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('given EXPO_PUBLIC_ENABLE_GOGOPASS="0" > then the Stripe subscription card hides, other sections stay', () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "0");
    renderScreen();
    expect(screen.queryByText("Your Subscription")).toBeNull();
    expect(screen.queryByText("Open GoGoPass")).toBeNull();
    // Neighbouring sections are untouched.
    expect(
      screen.getByText("Receive Notifications about Updates"),
    ).toBeTruthy();
    expect(screen.getByText("Join our Community")).toBeTruthy();
  });

  it("given the flag unset > then the subscription card still renders (default unchanged)", () => {
    delete process.env.EXPO_PUBLIC_ENABLE_GOGOPASS;
    renderScreen();
    expect(screen.getByText("Your Subscription")).toBeTruthy();
  });
});

// Self-service password change (email-lockout recovery): the pair to the
// auth-screen "Forgot password?" link. Only shown for members who actually have
// a Firebase email/password credential to change. It asks for the current
// password first at every width (slice 1.4 triage D4, 11 Dec 2026): this page
// opens the phone's two-step pop-up, and nothing here sets a password in one step.
describe("CustomerAccountSettingsScreen change-password (render)", () => {
  beforeEach(() => {
    hasEmailPasswordCredential.mockReset().mockReturnValue(true);
    changeEmailPassword.mockReset().mockResolvedValue(undefined);
    confirmEmailPassword.mockReset().mockResolvedValue(undefined);
    sendEmailPasswordReset.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    activeSession.provider = undefined;
    activeSession.has_email_password = undefined;
    vi.unstubAllEnvs();
  });

  /** Opens the pop-up and passes step 1 with the given current password. */
  const passStepOne = async (current: string) => {
    fireEvent.click(await screen.findByRole("button", { name: "Change password" }));
    fireEvent.change(screen.getByTestId("profile-info-password-current"), {
      target: { value: current },
    });
    fireEvent.click(screen.getByTestId("profile-info-password-confirm"));
  };

  /** Types the same new password into both step 2 boxes. */
  const fillNewPassword = async (password: string) => {
    fireEvent.change(await screen.findByTestId("profile-info-password-new"), {
      target: { value: password },
    });
    fireEvent.change(screen.getByTestId("profile-info-password-again"), {
      target: { value: password },
    });
  };

  const passwordSheet = () => screen.getByTestId("profile-info-password-sheet");

  it("given a phone/social-only account > then the password section is hidden", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    hasEmailPasswordCredential.mockReturnValue(false);
    renderScreen();

    // Give the async credential probe a tick; it must resolve to "hidden".
    await waitFor(() => expect(hasEmailPasswordCredential).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Change password" })).toBeNull();
    expect(screen.queryByPlaceholderText("New password")).toBeNull();
  });

  it("given an email/password account > then the page offers no one-step change", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    renderScreen();

    expect(await screen.findByRole("button", { name: "Change password" })).toBeTruthy();
    expect(screen.queryByPlaceholderText("New password")).toBeNull();
    expect(screen.queryByPlaceholderText("Confirm new password")).toBeNull();
    expect(screen.queryByRole("button", { name: "Update password" })).toBeNull();
    expect(screen.queryByTestId("profile-info-password-sheet")).toBeNull();
  });

  it("given an email/password account > then it checks the current password before it sets the new one", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    renderScreen();

    await passStepOne("old-secret");
    await waitFor(() => {
      expect(confirmEmailPassword).toHaveBeenCalledWith("old-secret", "firebase-user-a");
    });
    fireEvent.change(await screen.findByTestId("profile-info-password-new"), {
      target: { value: "brand-new-pw" },
    });
    fireEvent.change(screen.getByTestId("profile-info-password-again"), {
      target: { value: "brand-new-pw" },
    });
    fireEvent.click(screen.getByTestId("profile-info-password-save"));

    await waitFor(() => {
      expect(changeEmailPassword).toHaveBeenCalledWith("brand-new-pw", "firebase-user-a");
    });
    expect(confirmEmailPassword.mock.invocationCallOrder[0]).toBeLessThan(
      changeEmailPassword.mock.invocationCallOrder[0],
    );
    expect(await screen.findByText(/Password updated/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId("profile-info-password-sheet")).toBeNull());
  });

  it("given a wrong current password > then it stays on step 1 and never sets a password", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    confirmEmailPassword.mockRejectedValue(
      Object.assign(new Error("wrong password"), { code: "auth/wrong-password" }),
    );
    renderScreen();

    await passStepOne("not-it");
    expect(await screen.findByText("Incorrect password")).toBeTruthy();
    expect(screen.queryByTestId("profile-info-password-new")).toBeNull();
    expect(changeEmailPassword).not.toHaveBeenCalled();
  });

  it("given a LINE email without an in-place Firebase password session > then it offers a reset email", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    hasEmailPasswordCredential.mockReturnValue(false);
    sendEmailPasswordReset.mockReset().mockResolvedValue(undefined);
    activeSession.provider = "line";
    activeSession.has_email_password = true;
    renderScreen();

    const sendReset = await screen.findByRole("button", {
      name: "Send a password reset email",
    });
    fireEvent.click(sendReset);
    await waitFor(() => {
      expect(sendEmailPasswordReset).toHaveBeenCalledWith("seeker@example.com");
    });
  });

  it("given mismatched confirmation > then it warns and never calls Firebase", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    renderScreen();

    await passStepOne("old-secret");
    fireEvent.change(await screen.findByTestId("profile-info-password-new"), {
      target: { value: "brand-new-pw" },
    });
    fireEvent.change(screen.getByTestId("profile-info-password-again"), {
      target: { value: "different-pw" },
    });
    fireEvent.click(screen.getByTestId("profile-info-password-save"));

    expect(await screen.findByText(/Passwords don.t match/)).toBeTruthy();
    expect(changeEmailPassword).not.toHaveBeenCalled();
  });

  // CodeRabbit on #9028: both steps put a password box first in the same place,
  // so the new password box kept the eye of the current one and arrived unmasked.
  it("given the current password shown > then step 2 still starts with the new password hidden", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    renderScreen();

    fireEvent.click(await screen.findByRole("button", { name: "Change password" }));
    fireEvent.change(screen.getByTestId("profile-info-password-current"), {
      target: { value: "old-secret" },
    });
    fireEvent.click(within(passwordSheet()).getByRole("button", { name: "Show password" }));
    expect(screen.getByTestId("profile-info-password-current").getAttribute("type")).not.toBe(
      "password",
    );
    fireEvent.click(screen.getByTestId("profile-info-password-confirm"));

    const next = await screen.findByTestId("profile-info-password-new");
    expect(next.getAttribute("type")).toBe("password");
    expect(screen.getByTestId("profile-info-password-again").getAttribute("type")).toBe("password");
    expect(within(passwordSheet()).queryByRole("button", { name: "Hide password" })).toBeNull();
  });

  // CodeRabbit on #9028: closed while a save was still out and opened again,
  // the pop-up was closed by the first save's late answer, losing the new attempt.
  it("given the pop-up reopened while an earlier save was out > then that save's answer leaves the new one open", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    let finishSave = () => {};
    changeEmailPassword.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishSave = resolve;
        }),
    );
    renderScreen();

    await passStepOne("old-secret");
    await fillNewPassword("brand-new-pw");
    fireEvent.click(screen.getByTestId("profile-info-password-save"));
    await waitFor(() => expect(changeEmailPassword).toHaveBeenCalledTimes(1));

    fireEvent.click(within(passwordSheet()).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByTestId("profile-info-password-sheet")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    fireEvent.change(await screen.findByTestId("profile-info-password-current"), {
      target: { value: "typing-again" },
    });

    await act(async () => {
      finishSave();
    });
    // The first save did land, so its notice still shows.
    expect(await screen.findByText(/Password updated/)).toBeTruthy();
    await act(async () => {});

    expect(screen.getByTestId("profile-info-password-sheet")).toBeTruthy();
    expect(
      (screen.getByTestId("profile-info-password-current") as HTMLInputElement).value,
    ).toBe("typing-again");
  });

  // CodeRabbit on #9028 (architecture note): opened again while it still slid
  // out, the pop-up was the same one, so the first save's late answer could
  // still close it. Each opening now gets its own steps.
  it("given the pop-up reopened while still sliding out, with a save out > then that save's answer leaves a fresh pop-up open", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    let finishSave = () => {};
    changeEmailPassword.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishSave = resolve;
        }),
    );
    renderScreen();

    await passStepOne("old-secret");
    await fillNewPassword("brand-new-pw");
    fireEvent.click(screen.getByTestId("profile-info-password-save"));
    await waitFor(() => expect(changeEmailPassword).toHaveBeenCalledTimes(1));

    // Close, then open again before the slide out ends, with the page's own
    // button (step 2's save button has the same name).
    const flush = holdAnimationCallbacks();
    fireEvent.click(within(passwordSheet()).getByRole("button", { name: "Close" }));
    const launcher = screen
      .getAllByRole("button", { name: "Change password" })
      .find((button) => !passwordSheet().contains(button));
    fireEvent.click(launcher as HTMLElement);
    act(() => flush());

    await act(async () => {
      finishSave();
    });
    // The first save did land, so its notice still shows.
    expect(await screen.findByText(/Password updated/)).toBeTruthy();
    await act(async () => {});

    // Still open, and fresh: step 1, empty, ready to type.
    expect(passwordSheet()).toBeTruthy();
    const current = screen.getByTestId("profile-info-password-current") as HTMLInputElement;
    expect(current.value).toBe("");
    fireEvent.change(current, { target: { value: "typing-again" } });
    expect(
      (screen.getByTestId("profile-info-password-current") as HTMLInputElement).value,
    ).toBe("typing-again");
  });

  // CodeRabbit on #9028: the pop-up's notices went to the page, under the
  // pop-up's native modal, where they could expire unseen. They show above it.
  it("given the save fails > then the error shows on the pop-up, which stays open", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    changeEmailPassword.mockRejectedValue(
      Object.assign(new Error("offline"), { code: "auth/network-request-failed" }),
    );
    renderScreen();

    await passStepOne("old-secret");
    await fillNewPassword("brand-new-pw");
    fireEvent.click(screen.getByTestId("profile-info-password-save"));

    const notice = await within(passwordSheet()).findByTestId("toast-above-sheet");
    expect(within(notice).getByText(authSendErrorMessages.generic)).toBeTruthy();
    expect(screen.getByTestId("profile-info-password-new")).toBeTruthy();
  });

  it("given Forgot password on the pop-up > then the reset notice shows on the pop-up", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    renderScreen();

    fireEvent.click(await screen.findByRole("button", { name: "Change password" }));
    fireEvent.click(screen.getByTestId("profile-info-password-forgot"));

    await waitFor(() => expect(sendEmailPasswordReset).toHaveBeenCalledWith("seeker@example.com"));
    const notice = await within(passwordSheet()).findByTestId("toast-above-sheet");
    expect(within(notice).getByText(authEmailNoticeMessages.resetEmailSent)).toBeTruthy();
  });

  it("source > the page never calls Firebase's password change itself, only through the two-step hook", () => {
    expect(settingsSource).toContain("useProfileInfoPassword(");
    expect(settingsSource).not.toMatch(/changeEmailPassword\(/);
  });
});

describe("CustomerAccountSettingsScreen change-password, the token's password login (#3664 review)", () => {
  beforeEach(() => {
    hasEmailPasswordCredential.mockReset().mockReturnValue(true);
    changeEmailPassword.mockReset().mockResolvedValue(undefined);
    sendEmailPasswordReset.mockReset().mockResolvedValue(undefined);
    activeSession.provider = "password";
    activeSession.has_email_password = true;
  });

  afterEach(() => {
    sessionLogins.ids = ["firebase-user-a"];
    activeSession.provider = undefined;
    activeSession.has_email_password = undefined;
    vi.unstubAllEnvs();
  });

  it("given the device's Firebase password user is the token's passwordLoginId, not its firebaseId > then the card shows and no reset link is offered", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    sessionLogins.ids = ["firebase-user-old", "firebase-user-a"];
    renderScreen();

    expect(await screen.findByRole("button", { name: "Change password" })).toBeTruthy();
    await waitFor(() =>
      expect(hasEmailPasswordCredential.mock.calls.length).toBeGreaterThanOrEqual(2),
    );
    await act(async () => {});
    expect(
      screen.queryByRole("button", { name: "Send a password reset email" }),
    ).toBeNull();
  });

  it("given the device's Firebase password user is neither login > then no card, and the reset link is offered", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    sessionLogins.ids = ["firebase-user-old"];
    renderScreen();

    expect(
      await screen.findByRole("button", { name: "Send a password reset email" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Change password" })).toBeNull();
  });
});
