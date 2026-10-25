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
 * Sign in, design B (owner picked 2026-10-09, canvas "หน้าเข้าสู่ระบบ" B1–B3):
 * a clean page, and the 2 required ticks on a sheet that opens when the member
 * signs in (phone or any other way). Mounted through the real
 * CustomerAuthScreen so the screen's own rules decide everything.
 */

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

// The reset send only: the real one would leave the machine.
const sendEmailPasswordReset = vi.fn();
vi.mock("@mobile/auth/emailPasswordAuth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/auth/emailPasswordAuth")>()),
  sendEmailPasswordReset: (...args: unknown[]) =>
    sendEmailPasswordReset(...args),
}));

vi.mock("@mobile/components/CustomerMobileBottomNav", () => ({
  CustomerMobileBottomNav: () =>
    createElement("div", { "data-testid": "mock-bottom-nav" }),
}));

vi.mock("@mobile/navigation/CustomerMenuScreen", () => ({
  CustomerMenuScreen: ({ children }: { children: ReactNode }) =>
    createElement("div", { "data-testid": "menu-wrapper" }, children),
}));

// The icon stub drops colour; this probe writes the code step's chat icon colour onto the element.
vi.mock("@mobile/theme/icons", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/theme/icons")>();
  const { View } = await import("react-native");
  function ChatCircleDots({ color }: { color?: string }) {
    return createElement(View as never, {
      dataSet: { color, icon: "ChatCircleDots" },
    });
  }
  return { ...actual, ChatCircleDots };
});

import { resetPendingAgeAttestationForTests } from "@mobile/auth/pendingAgeAttestation";
import { webAuthPage } from "@mobile/design/webDesignParity";
import { ToastContext } from "@mobile/hooks/useToast";
import { authEmailNoticeMessages } from "@mobile/i18n/toastMessages";
import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";
import { holdAnimationCallbacks } from "@mobile/test-support/reanimatedStub";
import {
  handOverToSignIn,
  peekSignInHandoff,
  spendSignInHandoff,
} from "@mobile/screens/guide/resetLink/signInHandoff";
import { resetRouteFocusForTests } from "@mobile/test-support/routeFocusStub";

const PRIVACY_LABEL =
  "I have read and understand Privacy Notice and Terms of Service";
const AGE_LABEL = webAuthPage.ageAttestationLabel;
const NOTE = "Next, we'll ask you to tick 2 terms to accept";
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

function typeValidPhone() {
  fireEvent.change(screen.getByRole("textbox", { name: "Phone number" }), {
    target: { value: "0812346789" },
  });
}

function isDisabled(element: HTMLElement): boolean {
  return element.getAttribute("aria-disabled") === "true";
}

function sheet() {
  return screen.getByTestId("guide-signin-agree-sheet");
}

function passwordField(): HTMLElement {
  return screen.getByLabelText("Password");
}

function emailBox(): HTMLInputElement {
  return screen.getByRole("textbox", {
    name: "Email address",
  }) as HTMLInputElement;
}

/** Email sign-in with an address typed, then "Forgot password?". */
function openResetStep() {
  renderSignIn();
  fireEvent.click(screen.getByRole("link", { name: "Use email instead" }));
  fireEvent.change(emailBox(), { target: { value: "malee@example.com" } });
  fireEvent.click(screen.getByRole("link", { name: "Forgot password?" }));
}

function tab(name: "Sign in" | "Sign up") {
  return within(screen.getByRole("tablist")).getByRole("tab", { name });
}

/** Sign in with a number, tick both on the sheet, accept: the code step opens. */
function reachCodeStep() {
  renderSignIn();
  typeValidPhone();
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  fireEvent.click(
    within(sheet()).getByRole("checkbox", { name: "Accept all" }),
  );
  fireEvent.click(
    within(sheet()).getByRole("button", { name: "Accept and sign in" }),
  );
}

beforeEach(() => {
  toastShow.mockReset();
  sendEmailPasswordReset.mockReset().mockResolvedValue(undefined);
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideSignIn";
  resetRouteFocusForTests();
  resetPendingAgeAttestationForTests();
});

afterEach(() => {
  spendSignInHandoff();
  vi.unstubAllEnvs();
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
  resetPendingAgeAttestationForTests();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("Sign in · design B (2 ticks on a sheet)", () => {
  it("page > given the mix is on > shows the drawn page: no tick boxes, the note, round sign-in options, no bottom bar", () => {
    renderSignIn();

    expect(screen.getByTestId("guide-signin-screen")).toBeTruthy();
    expect(tab("Sign in").getAttribute("aria-selected")).toBe("true");
    expect(tab("Sign up").getAttribute("aria-selected")).toBe("false");
    expect(screen.getByText("Welcome back")).toBeTruthy();
    expect(screen.getByText("Phone number")).toBeTruthy();
    expect(screen.getByText(NOTE)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Use email instead" }),
    ).toBeTruthy();
    expect(screen.getByText("Other ways to sign in")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Continue with LINE" }),
    ).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByTestId("mock-bottom-nav")).toBeNull();
  });

  // B1 (owner, 2026-10-24): the guide's words are sentence case.
  it("words > given the page and the country sheet > they read in sentence case", () => {
    renderSignIn();

    const box = screen.getByRole("textbox", { name: "Phone number" });
    expect(box.getAttribute("placeholder")).toBe("Phone number");
    expect(screen.queryByText("Phone Number")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^Change country/ }));
    const countrySheet = screen.getByTestId("guide-signin-country-sheet");
    expect(within(countrySheet).getByText("Select country")).toBeTruthy();
    expect(within(countrySheet).queryByText("Select Country")).toBeNull();
  });

  it("sign in > given a valid number and no ticks > opens the sheet and sends nothing", () => {
    renderSignIn();
    typeValidPhone();

    const signIn = screen.getByRole("button", { name: "Sign in" });
    expect(isDisabled(signIn)).toBe(false);
    fireEvent.click(signIn);

    expect(within(sheet()).getByText("Before you sign in")).toBeTruthy();
    expect(
      within(sheet()).getByText("Please tick both to sign in"),
    ).toBeTruthy();
    expect(
      within(sheet()).getByRole("checkbox", { name: PRIVACY_LABEL }),
    ).toBeTruthy();
    expect(
      within(sheet()).getByRole("checkbox", { name: AGE_LABEL }),
    ).toBeTruthy();
    expect(
      isDisabled(
        within(sheet()).getByRole("button", { name: "Accept and sign in" }),
      ),
    ).toBe(true);
    expect(
      screen.queryByRole("textbox", { name: "Verification code" }),
    ).toBeNull();
  });

  it("sheet > given one box ticked > Accept and sign in stays off", () => {
    renderSignIn();
    typeValidPhone();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    fireEvent.click(
      within(sheet()).getByRole("checkbox", { name: PRIVACY_LABEL }),
    );

    expect(
      isDisabled(
        within(sheet()).getByRole("button", { name: "Accept and sign in" }),
      ),
    ).toBe(true);
  });

  it("sheet > given Accept all then Accept and sign in > the held sign-in goes through to the code step", () => {
    renderSignIn();
    typeValidPhone();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    fireEvent.click(
      within(sheet()).getByRole("checkbox", { name: "Accept all" }),
    );
    const accept = within(sheet()).getByRole("button", {
      name: "Accept and sign in",
    });
    expect(isDisabled(accept)).toBe(false);
    fireEvent.click(accept);

    expect(screen.queryByTestId("guide-signin-agree-sheet")).toBeNull();
    expect(
      screen.getByRole("textbox", { name: "Verification code" }),
    ).toBeTruthy();
  });

  it("sheet > given Accept all twice > both boxes are off again", () => {
    renderSignIn();
    typeValidPhone();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const all = within(sheet()).getByRole("checkbox", { name: "Accept all" });
    fireEvent.click(all);
    fireEvent.click(all);

    expect(
      within(sheet())
        .getByRole("checkbox", { name: PRIVACY_LABEL })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      within(sheet())
        .getByRole("checkbox", { name: AGE_LABEL })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("sheet > given Close > nothing is sent and the page stays", () => {
    renderSignIn();
    typeValidPhone();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    fireEvent.click(within(sheet()).getByRole("button", { name: "Close" }));

    expect(screen.queryByTestId("guide-signin-agree-sheet")).toBeNull();
    expect(
      screen.queryByRole("textbox", { name: "Verification code" }),
    ).toBeNull();
    expect(screen.getByTestId("guide-signin-screen")).toBeTruthy();
  });

  // Review (2026-10-23): Close used to drop the held sign-in and the sheet in
  // one update, so the sheet every member sees vanished instead of sliding out.
  it("sheet > given Close > the sheet slides out before it goes", () => {
    renderSignIn();
    typeValidPhone();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const flush = holdAnimationCallbacks();

    fireEvent.click(within(sheet()).getByRole("button", { name: "Close" }));

    expect(screen.getByTestId("guide-signin-agree-sheet")).toBeTruthy();
    act(() => flush());
    expect(screen.queryByTestId("guide-signin-agree-sheet")).toBeNull();
  });

  it("other ways > given the providers > each is its own full-width row like the Sign in button, saying Continue with it (owner, 2026-10-18)", () => {
    renderSignIn();
    const rows = screen.getAllByTestId(/^guide-signin-way-/);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const style = getComputedStyle(row);
      expect(style.height).toBe("52px");
      expect(style.flexDirection).toBe("row");
      expect(row.textContent).toMatch(/^Continue with /);
    }
    expect(screen.getByTestId("guide-signin-way-line").textContent).toBe("Continue with LINE");
  });

  it("other ways > given no ticks > a sign-in option asks on the sheet first", () => {
    renderSignIn();

    fireEvent.click(screen.getByRole("button", { name: "Continue with LINE" }));

    expect(within(sheet()).getByText("Before you sign in")).toBeTruthy();
  });

  it("note > given both boxes already ticked > the note goes and sign in skips the sheet", () => {
    renderSignIn();
    typeValidPhone();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    fireEvent.click(
      within(sheet()).getByRole("checkbox", { name: "Accept all" }),
    );
    fireEvent.click(within(sheet()).getByRole("button", { name: "Close" }));

    expect(screen.queryByText(NOTE)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(screen.queryByTestId("guide-signin-agree-sheet")).toBeNull();
    expect(
      screen.getByRole("textbox", { name: "Verification code" }),
    ).toBeTruthy();
  });

  it("code > after accepting > shows the drawn code page: back, centred title, number, change link, Next off, green countdown", () => {
    reachCodeStep();

    expect(screen.getByTestId("guide-signin-code-screen")).toBeTruthy();
    expect(screen.queryByTestId("guide-signin-screen")).toBeNull();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Enter the verification code" }),
    ).toBeTruthy();
    expect(screen.getByText("We sent a 6-digit code by SMS to")).toBeTruthy();
    expect(screen.getByTestId("guide-signin-code-phone").textContent).toContain(
      "6789",
    );
    expect(
      screen.getByRole("link", { name: "Change phone number" }),
    ).toBeTruthy();
    expect(screen.getByTestId("guide-signin-code-boxes")).toBeTruthy();
    expect(isDisabled(screen.getByRole("button", { name: "Next" }))).toBe(true);
    expect(screen.getByTestId("guide-signin-resend-wait").textContent).toMatch(
      /^Resend code in 00:5\d$/,
    );
    expect(screen.queryByText("Other ways to sign in")).toBeNull();
    expect(screen.queryByTestId("mock-bottom-nav")).toBeNull();
  });

  it("code > given the code page > the chat icon on its disc is the Home menu icon green #00AA80", () => {
    reachCodeStep();

    const icon = screen
      .getByTestId("guide-signin-code-screen")
      .querySelector('[data-icon="ChatCircleDots"]');
    expect(icon?.getAttribute("data-color")).toBe("#00AA80");
  });

  it("code > given a wrong full code > shows the wrong-code message", () => {
    reachCodeStep();

    fireEvent.change(
      screen.getByRole("textbox", { name: "Verification code" }),
      { target: { value: "111111" } },
    );

    expect(screen.getByText(webAuthPage.otp.errorAria)).toBeTruthy();
    expect(
      screen.getByTestId("guide-signin-code-boxes").getAttribute("data-error"),
    ).toBe("true");
  });

  it("code > given Back > returns to the sign-in page", () => {
    reachCodeStep();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(screen.queryByTestId("guide-signin-code-screen")).toBeNull();
    expect(screen.getByTestId("guide-signin-screen")).toBeTruthy();
  });

  it("code > given the countdown ran out > Resend code becomes a link", () => {
    vi.useFakeTimers({
      now: new Date("2026-10-09T08:00:00Z"),
      shouldAdvanceTime: false,
    });
    try {
      reachCodeStep();
      expect(screen.queryByRole("link", { name: "Resend code" })).toBeNull();

      act(() => {
        vi.advanceTimersByTime(61_000);
      });

      expect(screen.getByRole("link", { name: "Resend code" })).toBeTruthy();
      expect(screen.queryByTestId("guide-signin-resend-wait")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("switch > given Sign up tapped > the greeting, button and other-ways line say sign up", () => {
    renderSignIn();

    fireEvent.click(tab("Sign up"));

    expect(tab("Sign up").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Get started earning cashback")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign up" })).toBeTruthy();
    expect(screen.getByText("Other ways to sign up")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  });

  it("switch > given the Sign up page > opens on the Sign up tab", () => {
    renderSignIn("register");

    expect(screen.getByTestId("guide-signin-screen")).toBeTruthy();
    expect(tab("Sign up").getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("switch > given the Sign up tab > the sheet and the code page say sign up", () => {
    renderSignIn();
    fireEvent.click(tab("Sign up"));
    typeValidPhone();

    fireEvent.click(screen.getByRole("button", { name: "Sign up" }));
    expect(within(sheet()).getByText("Before you sign up")).toBeTruthy();
    fireEvent.click(
      within(sheet()).getByRole("checkbox", { name: "Accept all" }),
    );
    fireEvent.click(
      within(sheet()).getByRole("button", { name: "Accept and sign up" }),
    );

    expect(
      within(screen.getByTestId("guide-signin-code-screen")).getByText(
        "Sign up",
      ),
    ).toBeTruthy();
  });

  it("email > given Use email instead > the same page swaps the phone box for email and password", () => {
    renderSignIn();

    fireEvent.click(screen.getByRole("link", { name: "Use email instead" }));

    expect(screen.getByTestId("guide-signin-screen")).toBeTruthy();
    expect(tab("Sign in").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("textbox", { name: "Email address" })).toBeTruthy();
    expect(passwordField().getAttribute("autocomplete")).toBe(
      "current-password",
    );
    expect(screen.getByRole("link", { name: "Forgot password?" })).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Use phone number instead" }),
    ).toBeTruthy();
    expect(screen.getByText("Other ways to sign in")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Phone number" })).toBeNull();
    expect(screen.queryByText("Sign in with email")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("email > given the Sign up tab > it becomes email sign-up: no Forgot password, the button says Sign up", () => {
    renderSignIn();
    fireEvent.click(tab("Sign up"));

    fireEvent.click(screen.getByRole("link", { name: "Use email instead" }));

    expect(tab("Sign up").getAttribute("aria-selected")).toBe("true");
    expect(passwordField().getAttribute("autocomplete")).toBe("new-password");
    expect(screen.queryByRole("link", { name: "Forgot password?" })).toBeNull();
    expect(screen.getByRole("button", { name: "Sign up" })).toBeTruthy();
    expect(screen.getByText("Other ways to sign up")).toBeTruthy();
  });

  it("email > given the tab is switched on the email page > sign-in and sign-up swap there too", () => {
    renderSignIn("register");
    fireEvent.click(screen.getByRole("link", { name: "Use email instead" }));
    expect(passwordField().getAttribute("autocomplete")).toBe("new-password");

    fireEvent.click(tab("Sign in"));

    expect(passwordField().getAttribute("autocomplete")).toBe(
      "current-password",
    );
    expect(screen.getByRole("link", { name: "Forgot password?" })).toBeTruthy();
  });

  it("email > given email and password but no ticks > the sheet asks first, then the sign-in goes ahead", () => {
    renderSignIn();
    fireEvent.click(screen.getByRole("link", { name: "Use email instead" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
      target: { value: "malee@example.com" },
    });
    fireEvent.change(passwordField(), { target: { value: "secret-pass" } });

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(sheet()).toBeTruthy();
    expect(toastShow).not.toHaveBeenCalled();

    fireEvent.click(
      within(sheet()).getByRole("checkbox", { name: "Accept all" }),
    );
    fireEvent.click(
      within(sheet()).getByRole("button", { name: "Accept and sign in" }),
    );

    // Fixtures builds answer the real email sign-in with this notice.
    expect(toastShow).toHaveBeenCalledTimes(1);
  });

  it("email > given an empty box > the button stays off", () => {
    renderSignIn();
    fireEvent.click(screen.getByRole("link", { name: "Use email instead" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
      target: { value: "malee@example.com" },
    });

    expect(isDisabled(screen.getByRole("button", { name: "Sign in" }))).toBe(
      true,
    );
  });

  it("email > given the eye > shows, then hides, the password", () => {
    renderSignIn();
    fireEvent.click(screen.getByRole("link", { name: "Use email instead" }));
    expect(passwordField().getAttribute("type")).toBe("password");

    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(passwordField().getAttribute("type")).not.toBe("password");

    fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
    expect(passwordField().getAttribute("type")).toBe("password");
  });

  it("email > given Use phone number instead > back to the phone box", () => {
    renderSignIn();
    fireEvent.click(screen.getByRole("link", { name: "Use email instead" }));

    fireEvent.click(
      screen.getByRole("link", { name: "Use phone number instead" }),
    );

    expect(screen.getByRole("textbox", { name: "Phone number" })).toBeTruthy();
  });

  it("reset > given Forgot password > opens the drawn reset step with the typed email and no other sign-in ways", () => {
    openResetStep();

    expect(screen.getByTestId("guide-signin-reset-screen")).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Reset your password" }),
    ).toBeTruthy();
    expect(emailBox().value).toBe("malee@example.com");
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByTestId("guide-signin-way-google")).toBeNull();
    expect(screen.queryByLabelText("Password")).toBeNull();
  });

  it("reset > given Back > returns to email sign-in with the email kept", () => {
    openResetStep();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(screen.getByTestId("guide-signin-screen")).toBeTruthy();
    expect(screen.getByLabelText("Password")).toBeTruthy();
    expect(emailBox().value).toBe("malee@example.com");
  });

  it("reset > given Send reset link > shows the sent step with the masked address and the 5-minute wait, then Back to sign in", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api-staging.gogocash.co");
    openResetStep();

    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));

    await waitFor(() => {
      expect(screen.getByTestId("guide-signin-reset-sent")).toBeTruthy();
    });
    expect(sendEmailPasswordReset).toHaveBeenCalledWith("malee@example.com");
    expect(screen.getByTestId("guide-signin-reset-sent").textContent).toBe(
      `${authEmailNoticeMessages.resetEmailSentToLabel} m***@example.com`,
    );
    expect(screen.getByTestId("guide-signin-reset-wait").textContent).toMatch(
      /in (05:00|04:59)$/,
    );

    // Same race as #2219: the sent step's button can still be settling when
    // the click lands right after an async wait, and CI dropped it. Let React
    // finish first; the assertion is unchanged.
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Back to sign in" }));
    expect(screen.getByLabelText("Password")).toBeTruthy();
  });

  it("handoff > given Sign in from the reset-link page > email sign-in opens with the address filled, once", () => {
    handOverToSignIn({ email: "malee@example.com", then: "signIn" });
    const first = renderSignIn();

    expect(emailBox().value).toBe("malee@example.com");
    expect(screen.getByLabelText("Password")).toBeTruthy();
    expect(peekSignInHandoff()).toBeNull();

    first.unmount();
    renderSignIn();
    expect(screen.getByRole("textbox", { name: "Phone number" })).toBeTruthy();
  });

  it("handoff > given Request a new link from an old link > Forgot password opens with the address and the link goes out", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api-staging.gogocash.co");
    handOverToSignIn({ email: "malee@example.com", then: "newLink" });
    renderSignIn();

    await waitFor(() => {
      expect(screen.getByTestId("guide-signin-reset-sent")).toBeTruthy();
    });
    expect(sendEmailPasswordReset).toHaveBeenCalledTimes(1);
    expect(sendEmailPasswordReset).toHaveBeenCalledWith("malee@example.com");
  });

  it("switch > given the mix is off > keeps today's page with the boxes on it", () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    renderSignIn();

    expect(screen.queryByTestId("guide-signin-screen")).toBeNull();
    expect(screen.getByRole("checkbox", { name: PRIVACY_LABEL })).toBeTruthy();
  });
});
