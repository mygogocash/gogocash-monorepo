import { createElement, type ReactNode } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Where the "Shopping in" chip lives (owner pick A1, 2026-10-24): the top of
 * the live sign-in page (design B) on both tabs but not the code step, and the
 * first-launch onboarding opposite Skip. One runtime UI flag, default off,
 * turns it on in both places.
 */

const h = vi.hoisted(() => ({ flag: true }));

vi.mock("@mobile/analytics/uiFlags", () => ({
  getUiFlag: (_key: string, safeDefault: unknown) => safeDefault,
  useUiFlag: (key: string, safeDefault: unknown) =>
    key === "signin-shopping-country-chip-v1" ? h.flag : safeDefault,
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

vi.mock("expo-image", () => ({ Image: () => null }));

// As onboarding-screen.render.test: the cards' asset requires do not load here.
vi.mock("@mobile/onboarding/onboardingCards", async () => {
  const { ONBOARDING_CARD_COPY } =
    await import("@mobile/onboarding/onboardingCopy");
  return {
    ONBOARDING_CARDS: ONBOARDING_CARD_COPY.map((card) => ({
      ...card,
      art:
        card.id === "brands"
          ? "cluster"
          : card.id === "payouts"
            ? "stack"
            : "golink",
      logos: [],
    })),
  };
});

import { resetPendingAgeAttestationForTests } from "@mobile/auth/pendingAgeAttestation";
import { ToastContext } from "@mobile/hooks/useToast";
import { OnboardingScreen } from "@mobile/onboarding/OnboardingScreen";
import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";
import { resetRouteFocusForTests } from "@mobile/test-support/routeFocusStub";

const CHIP = /^Shopping in .+\. Change country$/;

function renderSignIn(mode: "login" | "register" = "login") {
  return render(
    createElement(
      ToastContext.Provider,
      { value: { show: vi.fn() } } as never,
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

beforeEach(() => {
  h.flag = true;
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideSignIn";
  resetRouteFocusForTests();
  resetPendingAgeAttestationForTests();
});

afterEach(() => {
  vi.unstubAllEnvs();
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
  resetPendingAgeAttestationForTests();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("Shopping in chip · sign in (design B)", () => {
  it("given the flag on > the Sign in tab shows the chip, and it opens the sheet", () => {
    renderSignIn();
    expect(screen.getByTestId("guide-signin-screen")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: CHIP }));
    expect(screen.getByTestId("shopping-country-sheet")).toBeTruthy();
    expect(screen.getByText("Where do you shop?")).toBeTruthy();
  });

  it("given the flag on > the Sign up tab shows the chip too", () => {
    renderSignIn();
    fireEvent.click(tab("Sign up"));
    expect(tab("Sign up").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: CHIP })).toBeTruthy();
  });

  it("given the flag on and email sign-in > the chip stays", () => {
    renderSignIn("register");
    fireEvent.click(screen.getByRole("link", { name: "Use email instead" }));
    expect(screen.getByRole("button", { name: CHIP })).toBeTruthy();
  });

  it("given the code step > no chip", () => {
    renderSignIn();
    fireEvent.change(screen.getByRole("textbox", { name: "Phone Number" }), {
      target: { value: "0812346789" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    fireEvent.click(
      within(sheet()).getByRole("checkbox", { name: "Accept all" }),
    );
    fireEvent.click(
      within(sheet()).getByRole("button", { name: "Accept and sign in" }),
    );
    expect(screen.getByTestId("guide-signin-code-root")).toBeTruthy();
    expect(screen.queryByRole("button", { name: CHIP })).toBeNull();
  });

  it("given the flag off > no chip on either tab", () => {
    h.flag = false;
    renderSignIn();
    expect(screen.getByTestId("guide-signin-screen")).toBeTruthy();
    expect(screen.queryByRole("button", { name: CHIP })).toBeNull();
    fireEvent.click(tab("Sign up"));
    expect(screen.queryByRole("button", { name: CHIP })).toBeNull();
  });
});

describe("Shopping in chip · first-launch onboarding", () => {
  it("given the flag on > the chip sits in the top row with Skip, and opens the sheet", () => {
    render(<OnboardingScreen onFinish={vi.fn()} />);
    const row = screen.getByTestId("onboarding-top-row");
    const button = within(row).getByRole("button", { name: CHIP });
    expect(within(row).getByTestId("onboarding-skip")).toBeTruthy();
    fireEvent.click(button);
    expect(screen.getByTestId("shopping-country-sheet")).toBeTruthy();
  });

  it("given the flag on > Skip still finishes the intro", () => {
    const onFinish = vi.fn();
    render(<OnboardingScreen onFinish={onFinish} />);
    fireEvent.click(screen.getByTestId("onboarding-skip"));
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it("given the flag off > no chip, and Skip stays", () => {
    h.flag = false;
    render(<OnboardingScreen onFinish={vi.fn()} />);
    expect(screen.queryByRole("button", { name: CHIP })).toBeNull();
    expect(screen.getByTestId("onboarding-skip")).toBeTruthy();
  });
});
