import { createElement } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * D3 (the founder, 12 Dec 2026): "Above the layout switch, keep typing."
 * Account Settings draws look A below 1024 wide and today's page from 1024 up.
 * Both open the same change-password pop-up. An open pop-up, what is typed in
 * it and a save on its way outlast a fold, an unfold or a rotation across that
 * line, in either direction. A pop-up closed and opened again still starts
 * empty, also when it is opened again while still sliding out (#9036), and
 * another account still gets no pop-up. A crossing still asks Firebase again
 * after a look that found no owner, as the page swap did, and never after one
 * that found it.
 */
const screenSize = vi.hoisted(() => ({ width: 390 }));
const ACCOUNT_A = { _id: "user-a", access_token: "backend-user-a", email: "seeker@example.com" };
const harness = vi.hoisted(() => ({ session: { _id: "user-a", access_token: "backend-user-a", email: "seeker@example.com" } }));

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
    useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  };
});

vi.mock("@mobile/billing/useGoGoPassPurchase", () => ({ useGoGoPassPurchase: vi.fn() }));

const clientGet = vi.hoisted(() => vi.fn());
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ get: clientGet, patch: vi.fn(async () => ({})), post: vi.fn(async () => ({})) }),
  resetSharedMobileApiClientForTests: () => {},
}));

vi.mock("@mobile/push/pushRegistration", () => ({
  peekCurrentPlatformPushPermissionStatus: vi.fn(async () => "granted"),
  requestCurrentPlatformPushRegistration: vi.fn(async () => "registered"),
  unregisterCurrentPlatformPushDevice: vi.fn(async () => true),
}));

vi.mock("@mobile/auth/useMobileLogout", () => ({
  useMobileLogout: () => ({ logout: vi.fn(async () => undefined), pending: false }),
}));

vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({ getSession: async () => harness.session }),
  resetSharedSessionStoreForTests: () => {},
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => harness.session,
}));

vi.mock("@mobile/auth/session", async () => {
  const actual = await vi.importActual<typeof import("@mobile/auth/session")>("@mobile/auth/session");
  return { ...actual, resolveMobileSessionFirebaseIds: () => ["firebase-user-a"] };
});

// The pop-up's Firebase seam: the hook loads this module lazily, so the render suite never loads Firebase.
const firebase = vi.hoisted(() => ({
  changeEmailPassword: vi.fn(),
  confirmEmailPassword: vi.fn(),
  /** False while Firebase has not restored its signed-in user (a cold start): the owner lookup finds nobody. */
  restored: true,
}));
vi.mock("@mobile/auth/emailPasswordAuth", () => ({
  changeEmailPassword: (...args: unknown[]) => firebase.changeEmailPassword(...args),
  confirmEmailPassword: (...args: unknown[]) => firebase.confirmEmailPassword(...args),
  getEmailPasswordCredentialOwner: async () => (firebase.restored ? { email: harness.session.email, uid: "firebase-user-a" } : null),
  hasEmailPasswordCredential: async () => true,
  sendEmailPasswordReset: vi.fn(async () => undefined),
}));

import { ToastProvider } from "@mobile/components/Toast";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { CustomerAccountSettingsScreen } from "@mobile/screens/CustomerAccountSettingsScreen";
import { holdAnimationCallbacks } from "@mobile/test-support/reanimatedStub";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

const notificationsOff = {
  email: { available: true, comingSoon: false, enabled: false },
  line: { available: false, comingSoon: true, enabled: false },
  marketingInApp: { available: true, comingSoon: false, enabled: false },
  push: { available: true, comingSoon: false, enabled: false },
};

function settingsTree() {
  return createElement(ThemeProvider, {}, createElement(LocaleProvider, {}, createElement(ToastProvider, {}, createElement(CustomerAccountSettingsScreen))));
}

async function renderSettings() {
  const view = render(settingsTree());
  await act(async () => {});
  const redraw = async () => {
    view.rerender(settingsTree());
    await act(async () => {});
  };
  return {
    /** A fold, an unfold or a rotation: the window takes this width and the page draws again. */
    async resizeTo(width: number) {
      screenSize.width = width;
      await redraw();
    },
    /** Another account is signed in now, and the page draws again. */
    async signInAs(session: typeof ACCOUNT_A) {
      harness.session = session;
      await redraw();
    },
  };
}

const sheet = () => screen.getByTestId("profile-info-password-sheet");
const sheetOrNull = () => screen.queryByTestId("profile-info-password-sheet");

/** The page's own Change password: look A's row or today's button. Step 2's save button has the same name. */
async function openPassword() {
  const buttons = await screen.findAllByRole("button", { name: "Change password" });
  const open = sheetOrNull();
  const launcher = buttons.find((button) => !open?.contains(button));
  await act(async () => {
    fireEvent.click(launcher as HTMLElement);
  });
}

function type(testID: string, value: string) {
  fireEvent.change(screen.getByTestId(testID), { target: { value } });
}

function valueOf(testID: string) {
  return (screen.getByTestId(testID) as HTMLInputElement).value;
}

/** Settle first: a react-native-web button reads `disabled` from a passive effect (#2219). */
async function press(testID: string) {
  await act(async () => {});
  await act(async () => {
    fireEvent.click(screen.getByTestId(testID));
  });
}

async function close() {
  await act(async () => {
    fireEvent.click(within(sheet()).getByRole("button", { name: "Close" }));
  });
}

beforeEach(() => {
  vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideAccountSettings";
  screenSize.width = 390;
  harness.session = ACCOUNT_A;
  firebase.restored = true;
  firebase.changeEmailPassword.mockReset().mockResolvedValue(undefined);
  firebase.confirmEmailPassword.mockReset().mockResolvedValue(undefined);
  clientGet.mockReset().mockImplementation(async (path: string) => {
    if (path === "/user/profile") return {};
    return notificationsOff;
  });
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
  vi.unstubAllEnvs();
});

describe("Account Settings · the change-password pop-up across the desktop line (D3)", () => {
  it("password > given the pop-up open on the phone with the current password typed > the wide page keeps it, and so does the phone again", async () => {
    const page = await renderSettings();
    await openPassword();
    type("profile-info-password-current", "old-secret");

    await page.resizeTo(1280);
    expect(screen.queryByTestId("settings-guide-screen")).toBeNull();
    expect(sheet()).toBeTruthy();
    expect(valueOf("profile-info-password-current")).toBe("old-secret");

    await page.resizeTo(390);
    expect(screen.getByTestId("settings-guide-screen")).toBeTruthy();
    expect(valueOf("profile-info-password-current")).toBe("old-secret");
  });

  it("password > given step 2 with the new password typed twice > the wide page and back keeps step 2 and both boxes, with no second sign-in", async () => {
    const page = await renderSettings();
    await openPassword();
    type("profile-info-password-current", "old-secret");
    await press("profile-info-password-confirm");
    type("profile-info-password-new", "brand-new-pw");
    type("profile-info-password-again", "brand-new-pw");

    await page.resizeTo(1280);
    await page.resizeTo(390);

    expect(screen.queryByTestId("profile-info-password-current")).toBeNull();
    expect(valueOf("profile-info-password-new")).toBe("brand-new-pw");
    expect(valueOf("profile-info-password-again")).toBe("brand-new-pw");
    expect(firebase.confirmEmailPassword).toHaveBeenCalledTimes(1);
  });

  it("password > given the pop-up opened on the wide page > the phone keeps it and what was typed", async () => {
    screenSize.width = 1280;
    const page = await renderSettings();
    await openPassword();
    type("profile-info-password-current", "old-secret");

    await page.resizeTo(390);

    expect(screen.getByTestId("settings-guide-screen")).toBeTruthy();
    expect(valueOf("profile-info-password-current")).toBe("old-secret");
  });

  it("password > given a save on its way from the phone > the wide page keeps the pop-up until the answer, which closes it once", async () => {
    let finishSave = () => {};
    firebase.changeEmailPassword.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishSave = resolve;
        }),
    );
    const page = await renderSettings();
    await openPassword();
    type("profile-info-password-current", "old-secret");
    await press("profile-info-password-confirm");
    type("profile-info-password-new", "brand-new-pw");
    type("profile-info-password-again", "brand-new-pw");
    await press("profile-info-password-save");

    await page.resizeTo(1280);
    expect(sheet()).toBeTruthy();

    await act(async () => {
      finishSave();
    });
    expect(await screen.findByText(/Password updated/)).toBeTruthy();
    expect(sheetOrNull()).toBeNull();
    expect(firebase.changeEmailPassword).toHaveBeenCalledTimes(1);
  });

  it("password > given the pop-up carried to the wide page > Close there closes it, and the phone shows no pop-up", async () => {
    const page = await renderSettings();
    await openPassword();
    await page.resizeTo(1280);
    expect(sheet()).toBeTruthy();

    await close();
    expect(sheetOrNull()).toBeNull();

    await page.resizeTo(390);
    expect(sheetOrNull()).toBeNull();
  });

  it("password > given the pop-up closed after typing > opened again it starts empty", async () => {
    await renderSettings();
    await openPassword();
    type("profile-info-password-current", "old-secret");
    await close();

    await openPassword();

    expect(valueOf("profile-info-password-current")).toBe("");
  });

  it("password > given the pop-up closed on the phone and opened on the wide page while still sliding out > it opens fresh at step 1 (#9036)", async () => {
    const page = await renderSettings();
    await openPassword();
    type("profile-info-password-current", "old-secret");

    const flush = holdAnimationCallbacks();
    await close();
    await page.resizeTo(1280);
    await openPassword();
    act(() => flush());
    await act(async () => {});

    expect(sheet()).toBeTruthy();
    expect(valueOf("profile-info-password-current")).toBe("");
  });

  it("account > given the pop-up open with a password typed > another account's page shows no pop-up", async () => {
    const page = await renderSettings();
    await openPassword();
    type("profile-info-password-current", "old-secret");

    await page.signInAs({ _id: "user-b", access_token: "backend-user-b", email: "other@example.com" });

    expect(screen.getByTestId("settings-guide-screen")).toBeTruthy();
    expect(sheetOrNull()).toBeNull();
  });

  it("lookup > given Firebase had not restored its user when the phone page first looked > the wide page asks again and offers Change password", async () => {
    firebase.restored = false;
    const page = await renderSettings();
    expect(screen.queryByRole("button", { name: "Change password" })).toBeNull();

    firebase.restored = true;
    await page.resizeTo(1280);

    expect(await screen.findByRole("button", { name: "Change password" })).toBeTruthy();
  });

  it("lookup > given an owner found and the pop-up open with a password typed > a crossing does not ask again, so a look that would miss now cannot close it", async () => {
    const page = await renderSettings();
    await openPassword();
    type("profile-info-password-current", "old-secret");

    firebase.restored = false;
    await page.resizeTo(1280);
    await act(async () => {});

    expect(sheet()).toBeTruthy();
    expect(valueOf("profile-info-password-current")).toBe("old-secret");
  });
});
