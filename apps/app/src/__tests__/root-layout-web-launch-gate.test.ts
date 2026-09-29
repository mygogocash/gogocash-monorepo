import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// app/_layout.tsx runs its launch handoffs at module scope. The web-only ones
// (Mini App auto-logins, LINE keep-alive and viewport lock, alias-host and LINE
// return redirects, image download deterrent) must run on web exactly as before
// and be skipped on native, while referral capture and EAS Observe run on both.

const calls: string[] = [];
const startWebLaunchHandoffs = vi.fn(() => {
  calls.push("webLaunchHandoffs");
});
const setReferralLandAnalytics = vi.fn(() => {
  calls.push("setReferralLandAnalytics");
});
const setReferralLandRecorder = vi.fn(() => {
  calls.push("setReferralLandRecorder");
});
const startReferralCapture = vi.fn(() => {
  calls.push("startReferralCapture");
});
const observeConfigure = vi.fn(() => {
  calls.push("observeConfigure");
});

const Stub = () => null;

async function importRootLayout(os: "web" | "ios" | "android"): Promise<void> {
  vi.resetModules();
  vi.doMock("react-native", () => ({ Platform: { OS: os } }));
  vi.doMock("expo-router", () => ({
    DarkTheme: {},
    DefaultTheme: {},
    Stack: Object.assign(Stub, { Protected: Stub, Screen: Stub }),
    ThemeProvider: Stub,
  }));
  vi.doMock("expo-observe", () => ({
    Observe: { configure: observeConfigure },
    ObserveRoot: { wrap: (component: unknown) => component },
  }));
  vi.doMock("@mobile/launch/webLaunchHandoffs", () => ({ startWebLaunchHandoffs }));
  vi.doMock("@mobile/auth/pendingReferral", () => ({
    setReferralLandAnalytics,
    setReferralLandRecorder,
    startReferralCapture,
  }));
  vi.doMock("@mobile/auth/referralLinkOpen", () => ({ reportReferralLinkOpen: vi.fn() }));
  vi.doMock("@mobile/analytics/events", () => ({ trackReferralInviteLanded: vi.fn() }));
  vi.doMock("@mobile/config/env", () => ({ getMobileEnv: vi.fn() }));
  vi.doMock("@mobile/auth/CanonicalWebHostRedirect", () => ({ CanonicalWebHostRedirect: Stub }));
  vi.doMock("@mobile/auth/useAuthGuardSession", () => ({ useAuthGuardSession: vi.fn() }));
  vi.doMock("@mobile/components/CustomerDesktopRouteChrome", () => ({
    CustomerDesktopRouteChrome: Stub,
  }));
  vi.doMock("@mobile/providers/AppProviders", () => ({ AppProviders: Stub }));
  vi.doMock("@mobile/theme/ThemeProvider", () => ({
    ThemedStatusBar: Stub,
    useThemeColors: vi.fn(),
  }));
  vi.doMock("@mobile/webmcp/WebMcpRoot", () => ({ WebMcpRoot: Stub }));
  vi.doMock("@mobile/navigation/CustomerShellProvider", () => ({
    useCustomerShellVariant: vi.fn(),
  }));
  vi.doMock("@mobile/hooks/useReducedMotion", () => ({ useReducedMotion: vi.fn() }));
  await import("../../app/_layout");
}

describe("root layout module-scope launch handoffs", () => {
  beforeEach(() => {
    calls.length = 0;
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.resetModules();
  });

  it("runs the web launch handoffs first on web, then referral capture and Observe", async () => {
    await importRootLayout("web");

    expect(startWebLaunchHandoffs).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([
      "webLaunchHandoffs",
      "setReferralLandAnalytics",
      "setReferralLandRecorder",
      "startReferralCapture",
      "observeConfigure",
    ]);
  });

  it.each(["ios", "android"] as const)(
    "skips the web launch handoffs on %s but still captures referrals and configures Observe",
    async (os) => {
      await importRootLayout(os);

      expect(startWebLaunchHandoffs).not.toHaveBeenCalled();
      expect(calls).toEqual([
        "setReferralLandAnalytics",
        "setReferralLandRecorder",
        "startReferralCapture",
        "observeConfigure",
      ]);
    },
  );

  it("keeps the web-only modules out of the root layout's static imports", () => {
    const layout = readFileSync(path.resolve(__dirname, "../../app/_layout.tsx"), "utf8");
    for (const specifier of [
      "@mobile/auth/canonicalWebOrigin",
      "@mobile/auth/lineLogin",
      "@mobile/auth/lineMiniApp",
      "@mobile/auth/minipaySiwe",
      "@mobile/auth/telegramMiniApp",
      "@mobile/security/imageDownloadDeterrent",
    ]) {
      expect(layout).not.toContain(`from "${specifier}"`);
    }
    expect(layout).toMatch(
      /if \(Platform\.OS === "web"\) \{\s*startWebLaunchHandoffs\(\);\s*\}/,
    );
  });
});
