import { createElement, type ReactNode } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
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

vi.mock("@mobile/components/CustomerMobileBottomNav", () => ({
  CustomerMobileBottomNav: () =>
    createElement("div", { "data-testid": "mock-bottom-nav" }),
}));

vi.mock("@mobile/navigation/CustomerMenuScreen", () => ({
  CustomerMenuScreen: ({ children }: { children: ReactNode }) =>
    createElement("div", { "data-testid": "menu-wrapper" }, children),
}));

import { resetPendingAgeAttestationForTests } from "@mobile/auth/pendingAgeAttestation";
import { webAuthPage } from "@mobile/design/webDesignParity";
import { ToastContext } from "@mobile/hooks/useToast";
import { resetConsentPromptBlockersForTests } from "@mobile/pdpa/consentPromptBlockers";
import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";
import { resetRouteFocusForTests } from "@mobile/test-support/routeFocusStub";

const PRIVACY_LABEL =
  "I have read and understand Privacy Notice and Terms of Service";
const AGE_LABEL = webAuthPage.ageAttestationLabel;
const NOTE = "Next, we'll ask you to tick 2 terms to accept";

function renderSignIn(mode: "login" | "register" = "login") {
  return render(
    createElement(
      ToastContext.Provider,
      { value: { show: vi.fn() } } as never,
      createElement(CustomerAuthScreen, { mode, presentation: "legacy" }),
    ),
  );
}

function typeValidPhone() {
  fireEvent.change(screen.getByRole("textbox", { name: "Phone Number" }), {
    target: { value: "0812346789" },
  });
}

function isDisabled(element: HTMLElement): boolean {
  return element.getAttribute("aria-disabled") === "true";
}

function sheet() {
  return screen.getByTestId("guide-signin-agree-sheet");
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
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideSignIn";
  resetConsentPromptBlockersForTests();
  resetRouteFocusForTests();
  resetPendingAgeAttestationForTests();
});

afterEach(() => {
  delete process.env.EXPO_PUBLIC_DESIGN_MIX;
  resetPendingAgeAttestationForTests();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("Sign in · design B (2 ticks on a sheet)", () => {
  it("page > given the mix is on > shows the drawn page: no tick boxes, the note, round sign-in options, no bottom bar", () => {
    renderSignIn();

    expect(screen.getByTestId("guide-signin-screen")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeTruthy();
    expect(screen.getByText("Get started earning cashback")).toBeTruthy();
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

  it("scope > given Sign up > keeps today's page (only Sign in was drawn)", () => {
    renderSignIn("register");

    expect(screen.queryByTestId("guide-signin-screen")).toBeNull();
    expect(screen.getByRole("checkbox", { name: PRIVACY_LABEL })).toBeTruthy();
  });

  it("switch > given the mix is off > keeps today's page with the boxes on it", () => {
    delete process.env.EXPO_PUBLIC_DESIGN_MIX;
    renderSignIn();

    expect(screen.queryByTestId("guide-signin-screen")).toBeNull();
    expect(screen.getByRole("checkbox", { name: PRIVACY_LABEL })).toBeTruthy();
  });
});
