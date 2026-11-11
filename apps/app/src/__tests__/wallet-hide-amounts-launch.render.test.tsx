import { type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The money card's eye (founder request 9 Nov 2026, option A), review F1 on
 * #5929: the root layout reads the stored choice at launch
 * (`void hydrateHideAmounts()` in app/_layout.tsx). It is the only read that
 * runs before a screen mounts; without it a member who hid amounts sees the
 * real figures flash on every cold start (the Profile card reads
 * `session.wallet` synchronously while the wallet loads). So this imports the
 * real layout module, mounts nothing, and expects the stored "hidden" to be in
 * memory already.
 */

// The layout's other module-scope side effects (host redirects, mini-app
// logins, referral capture) and its provider tree, replaced as in
// root-error-boundary.render.test.tsx: importing the module must not log in,
// redirect or render anything.
const passthrough = ({ children }: { children?: ReactNode }) => children ?? null;
vi.mock("@mobile/observability/client", () => ({ captureHandledException: vi.fn() }));
vi.mock("@mobile/auth/CanonicalWebHostRedirect", () => ({ CanonicalWebHostRedirect: () => null }));
vi.mock("@mobile/auth/canonicalWebOrigin", () => ({ redirectWebAliasToCanonicalHost: vi.fn() }));
vi.mock("@mobile/auth/lineLogin", () => ({ redirectLineAuthReturnToCallbackRoute: vi.fn() }));
vi.mock("@mobile/auth/lineMiniApp", () => ({
  lockLineMiniAppViewport: vi.fn(),
  startLineMiniAppAutoLogin: vi.fn(async () => undefined),
  startLineMiniAppSessionKeepAlive: vi.fn(),
}));
vi.mock("@mobile/auth/minipaySiwe", () => ({ startMiniPaySiweAutoLogin: vi.fn(async () => undefined) }));
vi.mock("@mobile/auth/telegramMiniApp", () => ({
  startTelegramMiniAppAutoLogin: vi.fn(async () => undefined),
}));
vi.mock("@mobile/auth/pendingReferral", () => ({
  setReferralLandAnalytics: vi.fn(),
  setReferralLandRecorder: vi.fn(),
  startReferralCapture: vi.fn(),
}));
vi.mock("@mobile/auth/referralLinkOpen", () => ({ reportReferralLinkOpen: vi.fn() }));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: false, ready: true }),
}));
vi.mock("@mobile/analytics/events", () => ({ trackReferralInviteLanded: vi.fn() }));
vi.mock("@mobile/lib/hapticsPreference", () => ({ hydrateHapticsPreference: vi.fn(async () => undefined) }));
vi.mock("@mobile/security/imageDownloadDeterrent", () => ({ startImageDownloadDeterrent: vi.fn() }));
vi.mock("@mobile/components/CustomerDesktopRouteChrome", () => ({
  CustomerDesktopRouteChrome: passthrough,
}));
vi.mock("@mobile/providers/AppProviders", () => ({ AppProviders: passthrough }));
vi.mock("@mobile/webmcp/WebMcpRoot", () => ({ WebMcpRoot: () => null }));
vi.mock("@mobile/widgets/HomeWidgetBridge", () => ({ HomeWidgetBridge: () => null }));
vi.mock("@mobile/theme/ThemeProvider", () => ({
  ThemedStatusBar: () => null,
  useThemeColors: () => ({}),
}));

/** The device key, spelled out: wallet-hide-amounts.test.ts pins the module's constant to it. */
const STORE_KEY = "gogocash.hideAmounts.v1";

/** Let the store reads that a module started at import time finish (localStorage answers within microtasks). */
const settle = () => new Promise<void>((done) => setTimeout(done, 50));

beforeEach(() => {
  globalThis.localStorage.removeItem(STORE_KEY);
  // A cold start: every module, the preference's in-memory choice included, loads fresh.
  vi.resetModules();
});
afterEach(() => {
  globalThis.localStorage.removeItem(STORE_KEY);
});

describe("hide amounts > read at launch by the root layout", () => {
  it("given hidden stored > when the root layout module loads, before any screen mounts > then amounts are already hidden", async () => {
    globalThis.localStorage.setItem(STORE_KEY, "hidden");
    await import("../../app/_layout");
    const { areAmountsHidden } = await import("@mobile/wallet/hideAmounts");
    await vi.waitFor(() => expect(areAmountsHidden()).toBe(true));
  });

  it("given nothing stored > when the root layout module loads > then amounts stay shown", async () => {
    await import("../../app/_layout");
    const { areAmountsHidden } = await import("@mobile/wallet/hideAmounts");
    await settle();
    expect(areAmountsHidden()).toBe(false);
  });

  it("control: given hidden stored > when only the preference module loads > then nothing has read the store yet, so the layout's call is what reads it", async () => {
    globalThis.localStorage.setItem(STORE_KEY, "hidden");
    const { areAmountsHidden } = await import("@mobile/wallet/hideAmounts");
    await settle();
    expect(areAmountsHidden()).toBe(false);
  });
});
