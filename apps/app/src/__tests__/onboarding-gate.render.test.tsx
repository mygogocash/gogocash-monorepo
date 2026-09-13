import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Behavioural proof for the two one-shots in `useOnboardingGate`: the flag is
 * read once when Home mounts, and the verdict is latched the first time it can
 * be decided. `onboarding-seen.test.ts` owns the decision table; this file
 * owns what happens to a MOUNTED Home when inputs change afterwards.
 */
const h = vi.hoisted(() => ({
  pathname: "/",
  params: {} as Record<string, string | string[] | undefined>,
  flag: "off" as "off" | "on",
  flagReads: 0,
  isAuthed: false,
  ready: true,
  marketOnboarding: "live" as "hidden" | "live",
  chromeSettled: true,
}));

vi.mock("expo-router", () => ({
  usePathname: () => h.pathname,
  useLocalSearchParams: () => h.params,
}));

// The render suite resolves react-native to its web build, where Platform.OS
// is "web" — and web never onboards. The gate under test is the native one.
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return { ...actual, Platform: { ...actual.Platform, OS: "ios" } };
});

vi.mock("@mobile/analytics/uiFlags", () => ({
  getUiFlag: () => {
    h.flagReads += 1;
    return h.flag;
  },
  // Present so a subscription-based hook could still import; the pin in
  // onboarding-seen.test.ts forbids calling it.
  useUiFlag: () => h.flag,
}));

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: h.isAuthed, ready: h.ready }),
}));

// The real hook reaches for the locale/region providers to pick a market; the
// gate only cares about the answer and whether it has arrived yet.
vi.mock("@mobile/navigation/appChrome", () => ({
  useSessionAppChromeStatus: () => ({
    chrome: { features: { onboarding: h.marketOnboarding } },
    settled: h.chromeSettled,
  }),
}));

import {
  ONBOARDING_SEEN_STORAGE_KEY,
  setOnboardingSeenStoreForTests,
  type OnboardingSeenStore,
} from "@mobile/onboarding/onboardingSeen";
import { useOnboardingGate } from "@mobile/onboarding/useOnboardingGate";

function fakeStore(seen: boolean): OnboardingSeenStore {
  const map = new Map<string, string>();
  if (seen) map.set(ONBOARDING_SEEN_STORAGE_KEY, "1");
  return {
    getItem: (key) => Promise.resolve(map.get(key) ?? null),
    setItem: (key, value) => void map.set(key, value),
  };
}

describe("useOnboardingGate", () => {
  beforeEach(() => {
    h.pathname = "/";
    h.params = {};
    h.flag = "off";
    h.flagReads = 0;
    h.isAuthed = false;
    h.ready = true;
    h.marketOnboarding = "live";
    h.chromeSettled = true;
    setOnboardingSeenStoreForTests(fakeStore(false));
  });
  afterEach(() => setOnboardingSeenStoreForTests(null));

  it("given the flag off > then Home passes on the very first render — no hold, no store round-trip in the way", () => {
    const { result } = renderHook(() => useOnboardingGate());
    expect(result.current).toBe("pass");
  });

  it("given the flag on and an unseen, signed-out device > then it holds, then shows", async () => {
    h.flag = "on";
    const { result } = renderHook(() => useOnboardingGate());
    expect(result.current).toBe("loading");
    await waitFor(() => expect(result.current).toBe("show"));
  });

  it("given the flag on and a device that has seen it > then it holds, then passes", async () => {
    h.flag = "on";
    setOnboardingSeenStoreForTests(fakeStore(true));
    const { result } = renderHook(() => useOnboardingGate());
    expect(result.current).toBe("loading");
    await waitFor(() => expect(result.current).toBe("pass"));
  });

  it("given a signed-in member > then it passes on the first render, never mind the device flag", () => {
    h.flag = "on";
    h.isAuthed = true;
    const { result } = renderHook(() => useOnboardingGate());
    expect(result.current).toBe("pass");
  });

  it("given the session still being read > then it holds until it is, then decides", async () => {
    h.flag = "on";
    h.ready = false;
    const { result, rerender } = renderHook(() => useOnboardingGate());
    expect(result.current).toBe("loading");
    await waitFor(() => expect(result.current).toBe("loading"));
    h.ready = true;
    rerender();
    await waitFor(() => expect(result.current).toBe("show"));
  });

  it.each([
    ["referral_id", "5f1a2b3c4d5e6f7a8b9c0d1e"],
    ["ref", "K7M2QX"],
  ])(
    "given an invite launch carrying %s > then it passes without waiting for the store",
    (param, value) => {
      h.flag = "on";
      h.params = { [param]: value };
      const { result } = renderHook(() => useOnboardingGate());
      expect(result.current).toBe("pass");
    },
  );

  it("given the market toggle off > then it passes on the first render, whatever the device flag says", () => {
    h.flag = "on";
    h.marketOnboarding = "hidden";
    const { result } = renderHook(() => useOnboardingGate());
    expect(result.current).toBe("pass");
  });

  it("given app-chrome has not answered yet > then it holds, then decides on the answer", async () => {
    h.flag = "on";
    h.chromeSettled = false;
    const { result, rerender } = renderHook(() => useOnboardingGate());
    expect(result.current).toBe("loading");
    h.chromeSettled = true;
    rerender();
    await waitFor(() => expect(result.current).toBe("show"));
  });

  it("given a verdict > then a later market flip cannot flip it", async () => {
    h.flag = "on";
    const { result, rerender } = renderHook(() => useOnboardingGate());
    await waitFor(() => expect(result.current).toBe("show"));
    h.marketOnboarding = "hidden";
    rerender();
    expect(result.current).toBe("show");
  });

  it("given a verdict > then a later pathname change cannot flip it", async () => {
    h.flag = "on";
    const { result, rerender } = renderHook(() => useOnboardingGate());
    await waitFor(() => expect(result.current).toBe("show"));
    // The redirect itself moves the pathname; that must not re-decide.
    h.pathname = "/onboarding";
    rerender();
    expect(result.current).toBe("show");
  });

  it("given a mounted Home > then a flag that flips afterwards is never consulted", async () => {
    h.flag = "on";
    const { result, rerender } = renderHook(() => useOnboardingGate());
    await waitFor(() => expect(result.current).toBe("show"));
    h.flag = "off";
    rerender();
    rerender();
    expect(result.current).toBe("show");
    expect(h.flagReads).toBe(1);
  });
});
