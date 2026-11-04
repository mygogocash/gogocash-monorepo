import { createElement, type ReactNode } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Sign in design B plus B1 (owner, 2026-10-24: "B use the current design +
 * B1"): the invite code on the Sign up tab, LINE first in Thailand, the
 * provider names, and Welcome back for a member who last signed in on this
 * phone. Mounted through the real CustomerAuthScreen, as the design B suite is,
 * so the screen's own rules decide everything.
 */

const flag = vi.hoisted(() => ({ value: "off" as "off" | "on" }));

vi.mock("@mobile/analytics/uiFlags", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/analytics/uiFlags")>();
  return {
    ...actual,
    getUiFlag: (key: string, safeDefault: string | boolean, allowed: readonly (string | boolean)[]) =>
      key === "signin-b1-v1" ? flag.value : actual.getUiFlag(key, safeDefault, allowed),
  };
});

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({
      fontScale: 1,
      height: 844,
      scale: 1,
      width: 390,
    }),
  };
});

vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: vi.fn(() => false),
}));

vi.mock("react-native-reanimated", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useAnimatedProps: (factory: () => unknown) => factory(),
}));

vi.mock("expo-router", async () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  useFocusEffect: (await import("@mobile/test-support/routeFocusStub"))
    .useFocusEffectStub,
  useRouter: () => ({
    back: vi.fn(),
    canGoBack: () => true,
    navigate: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
  }),
  usePathname: () => "/login",
  useLocalSearchParams: () => ({}),
}));

// The email sign-in and the token exchange only: the real ones would leave the machine.
const signInWithEmail = vi.fn();
vi.mock("@mobile/auth/emailPasswordAuth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/auth/emailPasswordAuth")>()),
  signInWithEmail: (...args: unknown[]) => signInWithEmail(...args),
}));
const exchangeFirebaseIdToken = vi.fn();
vi.mock("@mobile/auth/firebaseLogin", () => ({
  exchangeFirebaseIdToken: (...args: unknown[]) => exchangeFirebaseIdToken(...args),
  getFirebaseLoginExchangeErrorKind: () => null,
}));
vi.mock("@mobile/auth/firebaseSocialAuth", () => ({
  isFirebaseSocialProviderId: () => false,
  signInWithSocialProvider: vi.fn(),
  completeFirebaseSocialRedirect: vi.fn().mockResolvedValue(null),
}));

vi.mock("@mobile/components/CustomerMobileBottomNav", () => ({
  CustomerMobileBottomNav: () =>
    createElement("div", { "data-testid": "mock-bottom-nav" }),
}));

vi.mock("@mobile/navigation/CustomerMenuScreen", () => ({
  CustomerMenuScreen: ({ children }: { children: ReactNode }) =>
    createElement("div", { "data-testid": "menu-wrapper" }, children),
}));

import { resetPendingAgeAttestationForTests } from "@mobile/auth/pendingAgeAttestation";
import {
  REMEMBERED_SIGN_IN_STORAGE_KEY,
  readRememberedSignIn,
  resetRememberedSignInForTests,
} from "@mobile/auth/rememberedSignIn";
import { webAccountSettingsPage } from "@mobile/design/webDesignParity";
import { ToastContext } from "@mobile/hooks/useToast";
import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";
import { spendSignInHandoff } from "@mobile/screens/guide/resetLink/signInHandoff";
import { resetRouteFocusForTests } from "@mobile/test-support/routeFocusStub";

const INVITE_QUESTION = "Have an invite code from a friend?";
const KEPT_LINE = "Only your first name and sign-in method are kept on this phone.";
const toastShow = vi.fn();

function renderSignIn(mode: "login" | "register" = "login") {
  return render(
    createElement(
      ToastContext.Provider,
      { value: { show: toastShow } } as never,
      createElement(CustomerAuthScreen, { mode }),
    ),
  );
}

function tab(name: "Sign in" | "Sign up") {
  return within(screen.getByRole("tablist")).getByRole("tab", { name });
}

function sheet() {
  return screen.getByTestId("guide-signin-agree-sheet");
}

function phoneBox() {
  return screen.getByRole("textbox", { name: "Phone number" });
}

function typeValidPhone() {
  fireEvent.change(phoneBox(), { target: { value: "0812346789" } });
}

function acceptOnSheet(verb: "sign in" | "sign up") {
  fireEvent.click(within(sheet()).getByRole("checkbox", { name: "Accept all" }));
  fireEvent.click(within(sheet()).getByRole("button", { name: `Accept and ${verb}` }));
}

function inviteQuestion() {
  return screen.queryByRole("button", { name: new RegExp(`^${INVITE_QUESTION.replace("?", "\\?")}`) });
}

function providerOrder(): string[] {
  return screen
    .getAllByTestId(/^guide-signin-way-/)
    .map((row) => row.getAttribute("data-testid")!.replace("guide-signin-way-", ""));
}

function remember(entry: { name: string | null; method: string }) {
  window.localStorage.setItem(REMEMBERED_SIGN_IN_STORAGE_KEY, JSON.stringify(entry));
}

function storedMemory(): unknown {
  const raw = window.localStorage.getItem(REMEMBERED_SIGN_IN_STORAGE_KEY);
  return raw === null ? null : JSON.parse(raw);
}

/** Let the device memory read land, so "nothing shows" is a real answer. */
async function settleMemory() {
  await act(async () => {
    await readRememberedSignIn();
  });
}

function isBefore(first: HTMLElement, second: HTMLElement): boolean {
  return Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
}

beforeEach(() => {
  flag.value = "off";
  toastShow.mockReset();
  signInWithEmail.mockReset();
  exchangeFirebaseIdToken.mockReset();
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideSignIn";
  window.localStorage.clear();
  window.sessionStorage.clear();
  resetRouteFocusForTests();
  resetPendingAgeAttestationForTests();
  resetRememberedSignInForTests();
});

afterEach(() => {
  spendSignInHandoff();
  vi.unstubAllEnvs();
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
  resetPendingAgeAttestationForTests();
  resetRememberedSignInForTests();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("Sign in B1 · invite code on the Sign up tab", () => {
  it("invite > given the Sign up tab > the question sits under the phone number, before the button", () => {
    renderSignIn();
    fireEvent.click(tab("Sign up"));

    const question = inviteQuestion();
    expect(question).toBeTruthy();
    expect(isBefore(phoneBox(), question!)).toBe(true);
    expect(isBefore(question!, screen.getByRole("button", { name: "Sign up" }))).toBe(true);
  });

  it("invite > given the Sign up page > the question shows from the start", () => {
    renderSignIn("register");

    expect(inviteQuestion()).toBeTruthy();
  });

  it("invite > given the Sign in tab > no invite question", () => {
    renderSignIn();

    expect(screen.getByTestId("guide-signin-screen")).toBeTruthy();
    expect(inviteQuestion()).toBeNull();
  });

  it("invite > given the code step > no invite question beside the six digits", () => {
    renderSignIn();
    fireEvent.click(tab("Sign up"));
    typeValidPhone();
    fireEvent.click(screen.getByRole("button", { name: "Sign up" }));
    acceptOnSheet("sign up");

    expect(screen.getByRole("textbox", { name: "Verification code" })).toBeTruthy();
    expect(inviteQuestion()).toBeNull();
  });

  it("invite > given email sign-up > no invite question (it belongs under the phone number)", () => {
    renderSignIn();
    fireEvent.click(tab("Sign up"));
    fireEvent.click(screen.getByRole("link", { name: "Use email instead" }));

    expect(inviteQuestion()).toBeNull();
  });

  it("invite > given the question opened > the code box takes the guide's own 52 box, radius 12 at 1px", () => {
    renderSignIn();
    fireEvent.click(tab("Sign up"));
    fireEvent.click(inviteQuestion()!);

    const box = screen.getByRole("textbox", { name: "Your friend's invite code" });
    const style = getComputedStyle(box);
    expect(style.height).toBe("52px");
    expect(style.borderTopLeftRadius).toBe("12px");
    expect(style.borderTopWidth).toBe("1px");
    // Its hint is the same quiet grey as the phone box's, not typed-looking ink.
    const hint = (input: HTMLElement) => input.style.getPropertyValue("--placeholderTextColor");
    expect(hint(box)).not.toBe("");
    expect(hint(box)).toBe(hint(phoneBox()));
  });

  it("invite > given the flag off > the question is still there (an invite must not go missing)", () => {
    flag.value = "off";
    renderSignIn("register");

    expect(inviteQuestion()).toBeTruthy();
  });
});

describe("Sign in B1 · LINE first in Thailand", () => {
  function todaysOrder(): string[] {
    flag.value = "off";
    const view = renderSignIn();
    const order = providerOrder();
    view.unmount();
    return order;
  }

  it("order > given the flag on and Thailand > LINE is the first way", () => {
    window.localStorage.setItem("gogocash.region", "TH");
    const today = todaysOrder();
    flag.value = "on";
    renderSignIn();

    expect(providerOrder()[0]).toBe("line");
    expect(providerOrder()).toEqual(["line", ...today.filter((id) => id !== "line")]);
  });

  it("order > given the flag on and Vietnam > today's order is kept", () => {
    window.localStorage.setItem("gogocash.region", "VN");
    const today = todaysOrder();
    flag.value = "on";
    renderSignIn();

    expect(providerOrder()).toEqual(today);
  });

  it("order > given the flag off and Thailand > today's order, LINE not moved", () => {
    window.localStorage.setItem("gogocash.region", "TH");
    renderSignIn();

    expect(providerOrder()[0]).not.toBe("line");
  });
});

describe("Sign in B1 · provider names", () => {
  it.each(["off", "on"] as const)(
    "names > given the flag %s > every way shows its provider's name and is announced Continue with it",
    (state) => {
      flag.value = state;
      renderSignIn();

      for (const row of screen.getAllByTestId(/^guide-signin-way-/)) {
        const name = row.getAttribute("aria-label")?.replace(/^Continue with /, "");
        expect(name).toBeTruthy();
        expect(row.getAttribute("aria-label")).toBe(`Continue with ${name}`);
        expect(row.textContent).toContain(name);
      }
    },
  );
});

describe("Sign in B1 · Welcome back", () => {
  it("welcome > given the flag on and a member remembered on this phone > the Sign in tab opens on Welcome back", async () => {
    flag.value = "on";
    remember({ name: "Nida", method: "line" });
    renderSignIn();

    expect(await screen.findByRole("heading", { name: "Welcome back, Nida" })).toBeTruthy();
    expect(tab("Sign in").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("guide-signin-welcome-avatar").textContent).toBe("N");
    expect(screen.getByText("You last signed in with LINE.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue with LINE" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Use another way" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Not Nida? Use another account" })).toBeTruthy();
    expect(screen.getByText(KEPT_LINE)).toBeTruthy();
    // The header's small "Welcome back" line steps aside for the heading, so it is said once.
    expect(screen.queryByText("Welcome back")).toBeNull();
    expect(screen.queryByText(/Face ID/)).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Phone number" })).toBeNull();
    expect(screen.queryByText("Other ways to sign in")).toBeNull();
  });

  it("welcome > given the Sign up tab > Welcome back stays off it, and comes back on Sign in", async () => {
    flag.value = "on";
    remember({ name: "Nida", method: "line" });
    renderSignIn();
    await screen.findByRole("heading", { name: "Welcome back, Nida" });

    fireEvent.click(tab("Sign up"));
    expect(screen.queryByRole("heading", { name: "Welcome back, Nida" })).toBeNull();
    expect(phoneBox()).toBeTruthy();

    fireEvent.click(tab("Sign in"));
    expect(screen.getByRole("heading", { name: "Welcome back, Nida" })).toBeTruthy();
  });

  it("welcome > given the Sign up page > it opens on the sign-up form, not Welcome back", async () => {
    flag.value = "on";
    remember({ name: "Nida", method: "line" });
    renderSignIn("register");
    await settleMemory();

    expect(screen.queryByRole("heading", { name: "Welcome back, Nida" })).toBeNull();
    expect(phoneBox()).toBeTruthy();
  });

  it("welcome > given the flag off > today's form, even with a member remembered", async () => {
    flag.value = "off";
    remember({ name: "Nida", method: "line" });
    renderSignIn();
    await settleMemory();

    expect(screen.queryByRole("heading", { name: "Welcome back, Nida" })).toBeNull();
    expect(screen.queryByTestId("guide-signin-welcome")).toBeNull();
    expect(phoneBox()).toBeTruthy();
  });

  it("welcome > given nothing remembered > today's form", async () => {
    flag.value = "on";
    renderSignIn();
    await settleMemory();

    expect(screen.queryByTestId("guide-signin-welcome")).toBeNull();
    expect(phoneBox()).toBeTruthy();
  });

  it("welcome > given no name was kept > it says Welcome back and Not you", async () => {
    flag.value = "on";
    remember({ name: null, method: "google" });
    renderSignIn();

    expect(await screen.findByTestId("guide-signin-welcome")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Welcome back" })).toBeTruthy();
    expect(screen.getByText("You last signed in with Google.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Not you? Use another account" })).toBeTruthy();
  });

  it("welcome > given Continue with LINE and no ticks > the sheet asks first, then LINE's own sign-in starts", async () => {
    flag.value = "on";
    remember({ name: "Nida", method: "line" });
    renderSignIn();
    await screen.findByRole("heading", { name: "Welcome back, Nida" });

    fireEvent.click(screen.getByRole("button", { name: "Continue with LINE" }));
    expect(within(sheet()).getByText("Before you sign in")).toBeTruthy();
    expect(toastShow).not.toHaveBeenCalled();

    acceptOnSheet("sign in");

    // Fixtures builds answer a provider sign-in with this notice: the tap reached LINE's handler.
    await waitFor(() =>
      expect(toastShow).toHaveBeenCalledWith(webAccountSettingsPage.notifications.comingSoonLabel),
    );
  });

  it("welcome > given phone last time > Continue with phone number shows the phone form", async () => {
    flag.value = "on";
    remember({ name: "Nida", method: "phone" });
    renderSignIn();
    expect(await screen.findByText("You last signed in with your phone number.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Continue with phone number" }));

    expect(screen.queryByTestId("guide-signin-welcome")).toBeNull();
    expect(phoneBox()).toBeTruthy();
    expect(tab("Sign in").getAttribute("aria-selected")).toBe("true");
  });

  it("welcome > given email last time > Continue with email shows the email sign-in form", async () => {
    flag.value = "on";
    remember({ name: "Nida", method: "email" });
    renderSignIn();
    expect(await screen.findByText("You last signed in with your email.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));

    expect(screen.queryByTestId("guide-signin-welcome")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Email address" })).toBeTruthy();
    expect(screen.getByLabelText("Password").getAttribute("autocomplete")).toBe("current-password");
  });

  it("welcome > given Use another way > the normal form, the remembered member kept", async () => {
    flag.value = "on";
    remember({ name: "Nida", method: "line" });
    renderSignIn();
    await screen.findByRole("heading", { name: "Welcome back, Nida" });

    fireEvent.click(screen.getByRole("link", { name: "Use another way" }));

    expect(screen.queryByTestId("guide-signin-welcome")).toBeNull();
    expect(phoneBox()).toBeTruthy();
    expect(screen.getByText("Other ways to sign in")).toBeTruthy();
    expect(storedMemory()).toEqual({ method: "line", name: "Nida" });
  });

  it("welcome > given Not Nida > the remembered member is forgotten and the normal form shows", async () => {
    flag.value = "on";
    remember({ name: "Nida", method: "line" });
    renderSignIn();
    await screen.findByRole("heading", { name: "Welcome back, Nida" });

    fireEvent.click(screen.getByRole("link", { name: "Not Nida? Use another account" }));

    expect(screen.queryByTestId("guide-signin-welcome")).toBeNull();
    expect(phoneBox()).toBeTruthy();
    await waitFor(() => expect(storedMemory()).toBeNull());
    expect(await readRememberedSignIn()).toBeNull();
  });
});

describe("Sign in B1 · remembering on sign-in", () => {
  async function signInByDemoCode() {
    renderSignIn();
    typeValidPhone();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    acceptOnSheet("sign in");
    fireEvent.change(screen.getByRole("textbox", { name: "Verification code" }), {
      target: { value: "123456" },
    });
    await act(async () => {});
    const next = screen.queryByRole("button", { name: "Next" });
    if (next && next.getAttribute("aria-disabled") !== "true") {
      fireEvent.click(next);
    }
  }

  it("remember > given the flag on and a phone sign-in > the method is kept on the phone, with no name to keep", async () => {
    flag.value = "on";
    await signInByDemoCode();

    await waitFor(() => expect(storedMemory()).toEqual({ method: "phone", name: null }));
  });

  it("remember > given the flag off and a phone sign-in > nothing is kept", async () => {
    flag.value = "off";
    await signInByDemoCode();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(storedMemory()).toBeNull();
  });

  it("remember > given the flag on and an email sign-in > only the first name and email are kept", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    vi.stubEnv("EXPO_PUBLIC_API_URL", "http://localhost:8080");
    vi.stubEnv("EXPO_PUBLIC_FRONTEND_URL", "http://localhost:8081");
    flag.value = "on";
    signInWithEmail.mockResolvedValue({ idToken: "id-token" });
    exchangeFirebaseIdToken.mockResolvedValue({
      _id: "user-a",
      access_token: "header.payload.signature",
      email: "nida@example.com",
      is_new_user: false,
      provider: "firebase",
      username: "Nida Somchai",
    });
    renderSignIn();
    fireEvent.click(screen.getByRole("link", { name: "Use email instead" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
      target: { value: "nida@example.com" },
    });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret-pass" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    acceptOnSheet("sign in");

    await waitFor(() => expect(storedMemory()).toEqual({ method: "email", name: "Nida" }));
    expect(JSON.stringify(storedMemory())).not.toContain("example.com");
  });
});
