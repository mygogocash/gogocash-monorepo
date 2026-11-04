import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// CustomerProfileScreen pulls in AccountPageShell -> CustomerDesktopHeader ->
// CustomerLocaleRegionControl -> i18n/LocaleProvider, which reaches expo-localization
// (-> expo-modules-core) and the native `expo` global that does not exist under
// happy-dom (`__DEV__ is not defined`). Device locale is not under test, so mock the
// module at the seam — the same pattern customer-auth.render.test.tsx uses.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

// CustomerProfileScreen imports resetObservabilityIdentity from
// @mobile/observability/client, which statically imports @sentry/react-native ->
// the real (Flow-typed) react-native that the render harness aliases away
// everywhere EXCEPT this un-aliased Sentry path (`Cannot find module .../promise/
// setimmediate/es6-extensions`). Observability is not under test and the identity
// reset only runs inside the confirmed-logout handler (never on a render mount), so
// stub the module at the seam — mirroring the expo-localization mock above.
vi.mock("@mobile/observability/client", () => ({
  resetObservabilityIdentity: vi.fn(),
}));

// Wave 3: /profile is now responsive — the rich ProfileInfoPanel renders on desktop
// (useWindowDimensions().width >= mobileShellLayout.desktopBreakpoint, =1024), the hub
// otherwise. Both CustomerProfileScreen AND AccountPageShell read useWindowDimensions,
// so to drive the desktop branch deterministically we mock that ONE react-native export
// (keeping every other export real -> react-native-web), then mutate `viewport.width`
// per-test. Defaults to a mobile width so the existing hub tests are unaffected.
const viewport = { width: 375, height: 812, scale: 2, fontScale: 1 };
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => viewport,
  };
});

import { ToastProvider } from "@mobile/components/Toast";
// Imported AFTER the react-native mock is registered (vi.mock is hoisted, so this
// dynamic import still sees the mocked useWindowDimensions).
const { CustomerProfileScreen } = await import("@mobile/screens/CustomerProfileScreen");

// Wave B (B2) per-screen UX adoption for the account-hub screen. RENDER suite: it
// MOUNTS the screen (react-native -> react-native-web, happy-dom) to prove the hub
// still renders after the additive changes, AND reads the screen source to assert a
// behavior/source signal for each applied Wave A foundation (a silent confirmed
// logout, a useToast copy confirmation reusing an existing translated
// string, and a hitSlop on the sub-44px Copy-Link button). KeyboardAwareScreen and
// Skeleton stays delegated to CustomerAccountResourceState. Pull-to-refresh is
// owned by AccountPageShell so the same outer scroller handles both the gesture
// and active-Profile-tab reselect refresh.
const profileSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../screens/CustomerProfileScreen.tsx"),
  "utf8"
);
// Logout teardown (incl. its haptic moment, which is silent) is centralized in the shared hook.
const logoutSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../auth/useMobileLogout.ts"),
  "utf8"
);

// Mount inside QueryClientProvider (useCustomerAccountResource calls useQuery
// unconditionally — same as the offers screen) and the real ToastProvider (the
// copy affordance calls useToast().show, which throws without a provider). Both
// are the providers AppProviders supplies in the real app.
function renderScreen() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ToastProvider, {}, createElement(CustomerProfileScreen))
    )
  );
}

// Each test starts at the mobile width so the responsive branch is deterministic and
// the desktop test cannot leak its 1440 width into the hub tests.
beforeEach(() => {
  viewport.width = 375;
});

describe("CustomerProfileScreen (render)", () => {
  it("wires the profile resource into the shell refresh contract", () => {
    // The pull re-reads the profile and the card's money (design-guide-profile-refresh drives it).
    expect(profileSource).toContain("onRefresh={refreshProfile}");
    expect(profileSource).toContain("Promise.all([profileResource.retry(), refreshWalletAmount()])");
  });

  it("mounts the account hub without throwing inside a QueryClientProvider", () => {
    expect(() => renderScreen()).not.toThrow();
  });

  it("renders the profile hub rows + logout affordance", () => {
    renderScreen();
    // Log Out appears as the row label + the accessibilityLabel on the same control.
    expect(screen.getAllByText("Log Out").length).toBeGreaterThan(0);
    expect(screen.getByText("Invite your Friends")).toBeTruthy();
    expect(screen.getByText("Copy Link")).toBeTruthy();
    // #1344 — the legal rows are no longer peers in this menu. One parent row
    // fronts them; the four destinations live inside it on /legal-terms.
    expect(screen.getByText("GoGoCash Terms and Conditions")).toBeTruthy();
    expect(screen.queryByText("Terms of Service")).toBeNull();
    expect(screen.queryByText("Privacy Notice")).toBeNull();
    expect(screen.queryByText("Consent Preferences")).toBeNull();
    expect(screen.queryByText("Terms of Use")).toBeNull();
  });
});

describe("CustomerProfileScreen — Wave B foundations adopted (source signals)", () => {
  it("a confirmed logout is silent: the signedOut moment, never a success (owner, 2026-10-24)", () => {
    // The screen drives logout through the shared hook, which names the moment.
    expect(profileSource).toContain("useMobileLogout");
    expect(logoutSource).toContain('from "@mobile/lib/hapticMoment"');
    expect(logoutSource).toContain('playHaptic("signedOut")');
    expect(logoutSource).not.toContain('from "@mobile/lib/haptics"');
  });

  it("shows a toast confirmation on copy, reusing an existing translated string", () => {
    expect(profileSource).toContain('from "@mobile/hooks/useToast"');
    expect(profileSource).toContain("useToast(");
    expect(profileSource).toContain(".show(");
    // Reuse the existing catalog string (key walletTransactionsCopied) so Thai
    // resolves via reverse-lookup — no new mobile-only copy is invented here.
    expect(profileSource).toContain('tc("Copied to clipboard")');
  });

  it("gives the Copy-Link button a real 44px tap target", () => {
    /*
     * It used to be a 24px pill with a hitSlop standing in for the missing height. The row
     * stacked on 2026-08-14 (founder call, option C), so the button runs full width and can
     * simply BE 44 — a measured target rather than an invisible one.
     */
    expect(profileSource).toMatch(/inviteCopyButtonWide:[\s\S]*?minHeight: 44/);
  });

  it("renders the profile hub from session fields when the backend resource is not ready", () => {
    expect(profileSource).toContain("isProfileResourceBlocking");
    expect(profileSource).toContain("hasSession");
    expect(profileSource).toContain("session?.access_token");
  });
});

describe("CustomerProfileScreen — responsive desktop panel (render)", () => {
  it("renders Personal Information (no cashback frame) at desktop width (>= 1024)", () => {
    // #1158 — financial frame left ProfileInfoPanel; desktop profile shows personal
    // info only. Cashback breakdown lives on MyCashBack Setup when linked.
    viewport.width = 1440;
    renderScreen();

    expect(screen.getByText("Personal Information")).toBeTruthy();
    expect(screen.queryByText("Linked My Cashback")).toBeNull();
    expect(screen.queryByText("BALANCE BREAKDOWN")).toBeNull();
  });

  it("renders the hub (not the desktop panel) at mobile width", () => {
    // Counterpart guard: at the default mobile width the hub renders and the desktop-only
    // personal-info panel is absent — proving the branch is width-driven, not always-on.
    viewport.width = 375;
    renderScreen();

    expect(screen.getByText("Invite your Friends")).toBeTruthy();
    // Hub still lists Personal Information as a menu row; the cashback frame must not mount.
    expect(screen.queryByText("Linked My Cashback")).toBeNull();
    expect(screen.queryByText("BALANCE BREAKDOWN")).toBeNull();
  });
});

describe("CustomerProfileScreen GoGoPass rollout flag (render)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('hub > given EXPO_PUBLIC_ENABLE_GOGOPASS="0" > then the GoGoPass menu row is gone but neighbours stay', () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "0");
    renderScreen();
    expect(screen.queryByText("GoGoPass")).toBeNull();
    // The rows around the filtered item must be untouched (no over-filtering).
    expect(screen.getByText("GoGoTrack")).toBeTruthy();
    expect(screen.getByText("Missing Orders")).toBeTruthy();
  });

  it("hub > given the flag unset > then the GoGoPass row still renders (default unchanged)", () => {
    delete process.env.EXPO_PUBLIC_ENABLE_GOGOPASS;
    renderScreen();
    expect(screen.getByText("GoGoPass")).toBeTruthy();
  });
});
