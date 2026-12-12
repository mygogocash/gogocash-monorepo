import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * D3 (the founder, 12 Dec 2026): "Above the layout switch, keep typing."
 * Personal Information draws design H's page below 1024 wide and today's page
 * from 1024 up. An open change-password, change-email or change-phone pop-up,
 * and what is typed in it, outlasts a fold, an unfold or a rotation across that
 * line, in either direction. A new account still starts with no pop-up, and a
 * pop-up closed and opened again still starts empty. A late answer from a
 * pop-up already closed cannot close the one opened since, and the page swap
 * still asks the password hook to look for its owner again.
 */
const nav = vi.hoisted(() => ({ push: vi.fn() }));
const screenSize = vi.hoisted(() => ({ width: 390 }));
const harness = vi.hoisted(() => ({
  emailChange: null as unknown,
  password: null as unknown,
  /** The password hook as the screen calls it: its arguments are recorded. */
  passwordHook: vi.fn(),
  phoneChange: null as unknown,
  sendSms: vi.fn(),
  session: {} as Record<string, unknown>,
}));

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
    useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: nav.push, replace: vi.fn() }),
  };
});

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => harness.session,
}));

// Test data has no Firebase user and no live account, so the real hooks hide all three pop-ups.
vi.mock("@mobile/screens/guide/profileInfo/useProfileInfoPassword", () => ({
  useProfileInfoPassword: (...args: unknown[]) => harness.passwordHook(...args),
}));
vi.mock("@mobile/screens/guide/profileInfo/useProfileInfoEmailChange", () => ({
  useProfileInfoEmailChange: () => harness.emailChange,
}));
vi.mock("@mobile/screens/guide/profileInfo/useProfileInfoPhoneChange", () => ({
  useProfileInfoPhoneChange: () => harness.phoneChange,
}));

// The phone pop-up owns its code sender; the render suite never loads Firebase.
vi.mock("@mobile/auth/useFirebasePhoneRecaptcha", () => ({
  useFirebasePhoneRecaptcha: () => ({ recaptchaModal: null, sendPhoneOtpWithRecaptcha: harness.sendSms }),
}));

// Both Change switches on for this file only; design-guide-profile-info-model.test.ts pins the real ones.
vi.mock("@mobile/screens/guide/profileInfo/profileInfoGuideModel", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/screens/guide/profileInfo/profileInfoGuideModel")>();
  return { ...actual, PROFILE_INFO_CHANGE_READY: { email: true, phone: true } };
});

import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import { CustomerProfileDetailScreen } from "@mobile/screens/CustomerProfileDetailScreen";
import type { EmailChangeFlow } from "@mobile/screens/guide/profileInfo/emailChangeFlow";
import type { ProfileInfoEmailChangeActions } from "@mobile/screens/guide/profileInfo/ProfileInfoEmailChangeSheet";
import type { ProfileInfoPasswordActions } from "@mobile/screens/guide/profileInfo/ProfileInfoPasswordSheet";
import type { PhoneChangeFlow, PhoneChangeOutcome } from "@mobile/screens/guide/profileInfo/phoneChangeFlow";
import type { ProfileInfoPhoneChangeActions } from "@mobile/screens/guide/profileInfo/ProfileInfoPhoneChangeSheet";

const ACCOUNT_A = { _id: "account-a", access_token: "account-a-token" };
const ACCOUNT_B = { _id: "account-b", access_token: "account-b-token" };

function passwordActions() {
  return {
    change: vi.fn().mockResolvedValue(true),
    confirmCurrent: vi.fn().mockResolvedValue("ok"),
    onForgot: vi.fn(),
  } satisfies ProfileInfoPasswordActions;
}

function emailFlow() {
  return {
    confirmWithCode: vi.fn(async () => ({ ok: true as const })),
    confirmWithPassword: vi.fn(async () => ({ ok: true as const })),
    finish: vi.fn(async () => ({ ok: true as const })),
    hasPassword: vi.fn(() => false),
    sendCurrentCode: vi.fn(async () => ({ ok: true as const })),
    sendNewCode: vi.fn(async () => ({ ok: true as const })),
  } satisfies EmailChangeFlow;
}

function emailActions(flow: EmailChangeFlow) {
  return {
    canUsePassword: true,
    currentEmail: "member@example.com",
    onChanged: vi.fn(),
    onRefreshed: vi.fn(),
    start: vi.fn(() => flow),
  } satisfies ProfileInfoEmailChangeActions;
}

function phoneFlow() {
  return {
    confirmCurrentCode: vi.fn(async () => ({ ok: true as const })),
    finish: vi.fn(async () => ({ ok: true as const })),
    sendCurrentCode: vi.fn(async () => ({ ok: true as const })),
    sendNewCode: vi.fn(async () => ({ ok: true as const })),
    sentTo: vi.fn(() => "+66 ••• ••• 6789"),
  } satisfies PhoneChangeFlow;
}

function phoneActions(flow: PhoneChangeFlow) {
  return {
    currentPhone: "+66812346789",
    onChanged: vi.fn(),
    onRefreshed: vi.fn(),
    start: vi.fn(() => flow),
  } satisfies ProfileInfoPhoneChangeActions;
}

function renderInfo() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = () =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(FavoriteBrandsProvider, {}, createElement(ToastProvider, {}, createElement(CustomerProfileDetailScreen, { mode: "info" }))),
    );
  const view = render(tree());
  const redraw = () => {
    act(() => {
      view.rerender(tree());
    });
  };
  return {
    /** A fold, an unfold or a rotation: the window takes this width and the page draws again. */
    resizeTo(width: number) {
      screenSize.width = width;
      redraw();
    },
    /** Another account is signed in now, and the page draws again. */
    signInAs(session: Record<string, unknown>) {
      harness.session = session;
      redraw();
    },
  };
}

/** Settle first: a react-native-web button reads `disabled` from a passive effect (#2219). */
async function press(testID: string) {
  await act(async () => {});
  await act(async () => {
    fireEvent.click(screen.getByTestId(testID));
  });
}

function type(testID: string, value: string) {
  fireEvent.change(screen.getByTestId(testID), { target: { value } });
}

function valueOf(testID: string) {
  return (screen.getByTestId(testID) as HTMLInputElement).value;
}

function openFrom(rowTestID: string, name: string) {
  fireEvent.click(within(screen.getByTestId(rowTestID)).getByRole("button", { name }));
}

const openPassword = () => openFrom("profile-info-password-row", "Change password");
const openEmailChange = () => openFrom("profile-info-email-row", "Change email");
const openPhoneChange = () => openFrom("profile-info-phone-row", "Change phone number");

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideProfileInfo";
  screenSize.width = 390;
  nav.push.mockReset();
  harness.sendSms.mockReset();
  harness.session = ACCOUNT_A;
  harness.password = passwordActions();
  harness.passwordHook.mockReset().mockImplementation(() => harness.password);
  harness.emailChange = emailActions(emailFlow());
  harness.phoneChange = phoneActions(phoneFlow());
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("Personal Information · pop-ups across the desktop line (D3)", () => {
  it("password > given the pop-up open with the current password typed > 1280 wide keeps it over today's page, and back on the phone it is still there", () => {
    const page = renderInfo();
    openPassword();
    type("profile-info-password-current", "old-secret");

    page.resizeTo(1280);
    expect(screen.queryByTestId("profile-info-guide-screen")).toBeNull();
    expect(screen.getByTestId("profile-info-password-sheet")).toBeTruthy();
    expect(valueOf("profile-info-password-current")).toBe("old-secret");

    page.resizeTo(390);
    expect(screen.getByTestId("profile-info-guide-screen")).toBeTruthy();
    expect(valueOf("profile-info-password-current")).toBe("old-secret");
  });

  it("password > given step 2 with the new password typed twice > the wide page and back keeps step 2 and both boxes, with no second sign-in", async () => {
    const password = harness.password as ReturnType<typeof passwordActions>;
    const page = renderInfo();
    openPassword();
    type("profile-info-password-current", "old-secret");
    await press("profile-info-password-confirm");
    type("profile-info-password-new", "secret12");
    type("profile-info-password-again", "secret12");

    page.resizeTo(1280);
    page.resizeTo(390);

    expect(screen.queryByTestId("profile-info-password-current")).toBeNull();
    expect(valueOf("profile-info-password-new")).toBe("secret12");
    expect(valueOf("profile-info-password-again")).toBe("secret12");
    expect(password.confirmCurrent).toHaveBeenCalledTimes(1);
  });

  it("password > given the page first drawn 1280 wide > narrowed, a pop-up opened on the phone outlasts widening again", () => {
    screenSize.width = 1280;
    const page = renderInfo();
    expect(screen.queryByTestId("profile-info-guide-screen")).toBeNull();

    page.resizeTo(390);
    openPassword();
    type("profile-info-password-current", "old-secret");
    page.resizeTo(1280);

    expect(valueOf("profile-info-password-current")).toBe("old-secret");
  });

  it("password > given the pop-up carried 1280 wide > Close there closes it, and the phone shows no pop-up", async () => {
    const page = renderInfo();
    openPassword();
    page.resizeTo(1280);

    await act(async () => {
      fireEvent.click(within(screen.getByTestId("profile-info-password-sheet")).getByRole("button", { name: "Close" }));
    });
    expect(screen.queryByTestId("profile-info-password-sheet")).toBeNull();

    page.resizeTo(390);
    expect(screen.queryByTestId("profile-info-password-sheet")).toBeNull();
  });

  it("email > given a code sent to the current address and typed > the wide page and back keeps the pop-up and its code, with no second email", async () => {
    const actions = harness.emailChange as ReturnType<typeof emailActions>;
    const page = renderInfo();
    openEmailChange();
    await press("profile-info-email-change-send-current");
    type("profile-info-email-change-current-code", "123456");

    page.resizeTo(1280);
    expect(screen.getByTestId("profile-info-email-change-sheet")).toBeTruthy();
    page.resizeTo(390);

    expect(valueOf("profile-info-email-change-current-code")).toBe("123456");
    expect(actions.start).toHaveBeenCalledTimes(1);
    expect(actions.start.mock.results[0]?.value.sendCurrentCode).toHaveBeenCalledTimes(1);
  });

  it("phone > given a code sent to the current number and typed > the wide page and back keeps the pop-up and its code, with no second text", async () => {
    const actions = harness.phoneChange as ReturnType<typeof phoneActions>;
    const page = renderInfo();
    openPhoneChange();
    await press("profile-info-phone-change-send-current");
    type("profile-info-phone-change-current-code", "123456");

    page.resizeTo(1280);
    expect(screen.getByTestId("profile-info-phone-change-sheet")).toBeTruthy();
    page.resizeTo(390);

    expect(valueOf("profile-info-phone-change-current-code")).toBe("123456");
    expect(actions.start).toHaveBeenCalledTimes(1);
    expect(actions.start.mock.results[0]?.value.sendCurrentCode).toHaveBeenCalledTimes(1);
  });

  it("account > given the password pop-up open with a password typed > a new account's page starts with no pop-up", () => {
    const page = renderInfo();
    openPassword();
    type("profile-info-password-current", "old-secret");

    page.signInAs(ACCOUNT_B);

    expect(screen.getByTestId("profile-info-guide-screen")).toBeTruthy();
    expect(screen.queryByTestId("profile-info-password-sheet")).toBeNull();
  });

  it("password > given the pop-up closed after typing > opened again it starts empty", async () => {
    renderInfo();
    openPassword();
    type("profile-info-password-current", "old-secret");
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("profile-info-password-sheet")).getByRole("button", { name: "Close" }));
    });

    openPassword();

    expect(valueOf("profile-info-password-current")).toBe("");
  });

  // On `main` the one-width row already failed: the page's own flag closed whichever phone pop-up was open.
  // The crossing row failed only once the host outlived the crossing.
  it.each([
    ["then the wide page and back", true],
    ["and no crossing", false],
  ])("phone > given a refresh still on its way when the pop-up was closed, %s > the late answer cannot close the pop-up opened since, or lose its code", async (_when, crossing) => {
    let answerLate = () => {};
    // The first opening's code request answers only after that pop-up is closed: the device's number was out of date (#3665).
    const lateFlow: PhoneChangeFlow = {
      ...phoneFlow(),
      sendCurrentCode: () =>
        new Promise<PhoneChangeOutcome>((resolve) => {
          answerLate = () => resolve({ backTo: null, message: "refreshed", ok: false, refreshed: true });
        }),
    };
    const flows: PhoneChangeFlow[] = [lateFlow];
    const actions = { ...phoneActions(phoneFlow()), start: vi.fn(() => flows.shift() ?? phoneFlow()) };
    harness.phoneChange = actions;
    const page = renderInfo();
    openPhoneChange();
    await press("profile-info-phone-change-send-current");
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("profile-info-phone-change-sheet")).getByRole("button", { name: "Close" }));
    });
    expect(screen.queryByTestId("profile-info-phone-change-sheet")).toBeNull();

    if (crossing) {
      page.resizeTo(1280);
      page.resizeTo(390);
    }
    openPhoneChange();
    await press("profile-info-phone-change-send-current");
    type("profile-info-phone-change-current-code", "654321");
    await act(async () => {
      answerLate();
    });

    expect(actions.onRefreshed).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("profile-info-phone-change-sheet")).toBeTruthy();
    expect(valueOf("profile-info-phone-change-current-code")).toBe("654321");
  });

  it("lookup > given the page first drawn 1280 wide > narrowed, the host tells the password hook which page shows, so a look that found nobody is made again", () => {
    screenSize.width = 1280;
    const page = renderInfo();
    expect(harness.passwordHook).toHaveBeenLastCalledWith(expect.anything(), false);

    page.resizeTo(390);

    expect(harness.passwordHook).toHaveBeenLastCalledWith(expect.anything(), true);
  });
});
