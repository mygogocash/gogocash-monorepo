import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { Platform } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pathnameState = vi.hoisted(() => ({
  pathname: "/",
  callbackUrl: undefined as string | undefined,
}));
const routerPush = vi.hoisted(() => vi.fn());
const routerNavigate = vi.hoisted(() => vi.fn());
const routerReplace = vi.hoisted(() => vi.fn());
/** Every haptic the nav asks for, through the wrapper or straight to expo-haptics. */
const hapticCalls = vi.hoisted(() => [] as string[]);
const authGuardState = vi.hoisted(() => ({
  isAuthed: true,
  ready: true,
}));

vi.mock("expo-router", () => ({
  useRouter: () => ({
    push: routerPush,
    navigate: routerNavigate,
    replace: routerReplace,
    back: vi.fn(),
  }),
  usePathname: () => pathnameState.pathname,
  useLocalSearchParams: () => ({
    callbackUrl: pathnameState.callbackUrl,
  }),
}));

// Navigation is silent in the haptic language (owner, 2026-10-22). Every
// wrapper method records, and so does every expo-haptics export: the tab bar
// used to call `Haptics.selectionAsync()` directly, beside the wrapper.
vi.mock("@mobile/lib/haptics", () => {
  const record = (name: string) =>
    vi.fn(async (...args: unknown[]) => {
      hapticCalls.push(`haptics.${name}(${args.filter((arg) => typeof arg === "string").join(",")})`);
    });
  return {
    haptics: Object.fromEntries(
      ["attention", "error", "impact", "moment", "press", "selection", "success"].map((name) => [name, record(name)]),
    ),
  };
});

vi.mock("expo-haptics", () => {
  const record = (name: string) =>
    vi.fn(async () => {
      hapticCalls.push(`expo-haptics.${name}`);
    });
  return {
    impactAsync: record("impactAsync"),
    notificationAsync: record("notificationAsync"),
    performAndroidHapticsAsync: record("performAndroidHapticsAsync"),
    selectionAsync: record("selectionAsync"),
  };
});

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => authGuardState,
}));

import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";

/**
 * Tap a tab as a phone would. The render harness is react-native-web, where
 * `Platform.OS` is "web" and a native-only raw haptic call would be skipped;
 * the press runs as iOS so such a call cannot hide from this suite.
 */
function tapOnPhone(tab: HTMLElement) {
  const platform = Platform as { OS: string };
  const web = platform.OS;
  platform.OS = "ios";
  try {
    fireEvent.click(tab);
  } finally {
    platform.OS = web;
  }
}

function findTab(label: string): HTMLElement {
  // The selected-state treatment crossfades two visual label layers. Both are
  // hidden from accessibility; the pressable remains the single semantic tab.
  const text = screen.getAllByText(label)[0];
  const button = text.closest('[role="button"]') as HTMLElement | null;
  if (!button) {
    throw new Error(`No button for tab ${label}`);
  }
  return button;
}

describe("CustomerMobileBottomNav selection (#992)", () => {
  beforeEach(() => {
    pathnameState.pathname = "/";
    pathnameState.callbackUrl = undefined;
    routerPush.mockClear();
    routerNavigate.mockClear();
    routerReplace.mockClear();
    hapticCalls.length = 0;
    authGuardState.isAuthed = true;
    authGuardState.ready = true;
    delete process.env.EXPO_PUBLIC_ENABLE_GOLINK;
    delete process.env.EXPO_PUBLIC_GOLINK_COMING_SOON;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /*
   * #1408 supersedes #1334's reading of "equal gap".
   *
   * #1334 measured from the safe area, so a 34pt home indicator produced 50px
   * below against 16px at the sides — which is what #1408 reported as
   * "noticeably larger underneath". The pill now sits AT the safe-area boundary:
   * a literal 16px physical gap is impossible on an indicator device without
   * putting the pill underneath it, so the inset is a floor, not an addition.
   */
  it("layout > given an iOS bottom safe area > sits at the boundary instead of 16px above it (#1408)", () => {
    render(createElement(CustomerMobileBottomNav, { bottomInset: 34 }));

    const navPill = findTab("Home").parentElement;
    const navWrap = navPill?.parentElement;

    expect(navWrap?.style.paddingBottom).toBe("34px");
    expect(navWrap?.style.paddingLeft).toBe("16px");
    expect(navWrap?.style.paddingRight).toBe("16px");
  });

  it("layout > given no safe area > then every edge really is 16px", () => {
    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    const navWrap = findTab("Home").parentElement?.parentElement;

    expect(navWrap?.style.paddingBottom).toBe("16px");
    expect(navWrap?.style.paddingLeft).toBe("16px");
    expect(navWrap?.style.paddingRight).toBe("16px");
  });

  it("login > given callbackUrl=/profile > then Profile is selected, not Wallet", () => {
    pathnameState.pathname = "/login";
    pathnameState.callbackUrl = "/profile";

    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    expect(findTab("Profile").getAttribute("aria-selected")).toBe("true");
    expect(findTab("Wallet").getAttribute("aria-selected")).not.toBe("true");
  });

  it("login > given callbackUrl=/wallet > then Wallet is selected", () => {
    pathnameState.pathname = "/login";
    pathnameState.callbackUrl = "/wallet";

    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    expect(findTab("Wallet").getAttribute("aria-selected")).toBe("true");
    expect(findTab("Profile").getAttribute("aria-selected")).not.toBe("true");
  });

  it("login > given no callbackUrl > then no tab is selected (Wallet emphasize alone is not selected)", () => {
    pathnameState.pathname = "/login";

    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    expect(findTab("Wallet").getAttribute("aria-selected")).not.toBe("true");
    expect(findTab("Profile").getAttribute("aria-selected")).not.toBe("true");
    expect(findTab("Home").getAttribute("aria-selected")).not.toBe("true");
  });

  it("override > given activeRouteId=home on a non-home path > prefers the override", () => {
    pathnameState.pathname = "/brands";

    render(
      createElement(CustomerMobileBottomNav, {
        activeRouteId: "home",
        bottomInset: 0,
      }),
    );

    expect(findTab("Home").getAttribute("aria-selected")).toBe("true");
  });

  it("feedback > given a different enabled destination > navigates with no haptic of any kind", () => {
    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    tapOnPhone(findTab("Quest"));

    expect(hapticCalls).toEqual([]);
    expect(routerNavigate).toHaveBeenCalledWith("/quest");
  });

  it("feedback > given Wallet tapped from another tab > reveals with no haptic of any kind", () => {
    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    tapOnPhone(findTab("Wallet"));

    expect(hapticCalls).toEqual([]);
  });

  it("feedback > given the current destination is reselected > does not emit a false state-change cue", () => {
    const onActiveTabPress = vi.fn();
    render(
      createElement(CustomerMobileBottomNav, {
        bottomInset: 0,
        onActiveTabPress,
      }),
    );

    tapOnPhone(findTab("Home"));

    expect(hapticCalls).toEqual([]);
    expect(onActiveTabPress).toHaveBeenCalledTimes(1);
    expect(onActiveTabPress).toHaveBeenCalledWith("home");
    expect(routerPush).not.toHaveBeenCalled();
    expect(routerNavigate).not.toHaveBeenCalled();
  });

  it("reselect > given Wallet itself is already open > skips the reveal and delegates to the page", () => {
    pathnameState.pathname = "/wallet";
    const onActiveTabPress = vi.fn();

    render(
      createElement(CustomerMobileBottomNav, {
        bottomInset: 0,
        onActiveTabPress,
      }),
    );

    tapOnPhone(findTab("Wallet"));

    expect(onActiveTabPress).toHaveBeenCalledWith("wallet");
    expect(routerPush).not.toHaveBeenCalled();
    expect(routerNavigate).not.toHaveBeenCalled();
    expect(hapticCalls).toEqual([]);
  });

  it("reselect > given a Quest subpage is open > navigates to the Quest root instead of refreshing the subpage", () => {
    pathnameState.pathname = "/quest/history";
    const onActiveTabPress = vi.fn();

    render(
      createElement(CustomerMobileBottomNav, {
        bottomInset: 0,
        onActiveTabPress,
      }),
    );

    tapOnPhone(findTab("Quest"));

    expect(onActiveTabPress).not.toHaveBeenCalled();
    expect(routerNavigate).toHaveBeenCalledWith("/quest");
    expect(hapticCalls).toEqual([]);
  });

  /*
   * The auth screen renders this nav too, and resolveBottomNavActiveRouteId
   * reads the callbackUrl there — so the tab you are signing in for renders as
   * selected, which invites a re-tap. router.push never dedupes, so without a
   * guard each re-tap stacks another identical /login behind the current one.
   */
  it("login > given the tab already being signed in for is re-tapped > does not stack another login", () => {
    pathnameState.pathname = "/login";
    pathnameState.callbackUrl = "/wallet";
    authGuardState.isAuthed = false;

    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    fireEvent.click(findTab("Wallet"));

    expect(routerPush).not.toHaveBeenCalled();
    expect(routerNavigate).not.toHaveBeenCalled();
    expect(routerReplace).not.toHaveBeenCalled();
  });

  /*
   * Swallowing every protected tap on /login would fix the stacking by making
   * the other tab dead. Switching which tab you are signing in for is a real
   * intent — it has to still work, just without deepening the stack.
   */
  it("login > given a different protected tab is tapped > swaps the callback in place instead of stacking", () => {
    pathnameState.pathname = "/login";
    pathnameState.callbackUrl = "/wallet";
    authGuardState.isAuthed = false;

    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    fireEvent.click(findTab("Profile"));

    expect(routerPush).not.toHaveBeenCalled();
    expect(routerNavigate).not.toHaveBeenCalled();
    expect(routerReplace).toHaveBeenCalledWith("/login?callbackUrl=%2Fprofile");
  });

  /*
   * Guards the `protectedTarget !== href` half of the stacking check. While the
   * session is still hydrating the guard resolves to the tab itself, not a
   * login redirect, so the tap must still navigate — broadening the check to
   * "any protected target" would strand a hydrating user on /login.
   */
  it("login > given the session is still hydrating > still navigates instead of absorbing the tap", () => {
    pathnameState.pathname = "/login";
    pathnameState.callbackUrl = "/wallet";
    authGuardState.isAuthed = false;
    authGuardState.ready = false;

    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    fireEvent.click(findTab("Profile"));

    expect(routerNavigate).toHaveBeenCalledWith("/profile");
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it("feedback > given an authenticated Profile destination > navigates with no haptic of any kind", () => {
    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    tapOnPhone(findTab("Profile"));

    expect(hapticCalls).toEqual([]);
    expect(routerNavigate).toHaveBeenCalledWith("/profile");
  });

  it("feedback > given a logged-out Profile destination > redirects without a false selection cue", () => {
    authGuardState.isAuthed = false;

    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    tapOnPhone(findTab("Profile"));

    expect(hapticCalls).toEqual([]);
    expect(routerPush).toHaveBeenCalledWith("/login?callbackUrl=%2Fprofile");
  });

  it("feedback > given Profile is tapped during logged-out session hydration > queues navigation without a false selection cue", () => {
    authGuardState.isAuthed = false;
    authGuardState.ready = false;

    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    tapOnPhone(findTab("Profile"));

    expect(hapticCalls).toEqual([]);
    expect(routerNavigate).toHaveBeenCalledWith("/profile");
  });
});
