import { createElement, forwardRef } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ locale: "en" as "en" | "th" }));

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideProfile";
});

// The harness stubs useCopy to English; read the shipped catalogs instead so
// the Thai the owner reviews is measured, not assumed.
vi.mock("@mobile/i18n/useCopy", async () => {
  const { translateCopy } = await vi.importActual<typeof import("@mobile/i18n/messages")>("@mobile/i18n/messages");
  const tc = (english: string, values?: Readonly<Record<string, string | number>>) => translateCopy(english, state.locale, values);
  return {
    useCopy: () => tc,
    useCopyLine: () => (line: { text: string; values?: Readonly<Record<string, string | number>> }) => tc(line.text, line.values),
    useActiveLocale: () => state.locale,
  };
});

// Same seams as design-guide-profile.render.test.tsx.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/observability/client", () => ({ resetObservabilityIdentity: vi.fn() }));
vi.mock("@mobile/lib/clipboard", () => ({ copyToClipboard: vi.fn(async () => true) }));
const viewport = { fontScale: 1, height: 812, scale: 2, width: 375 };
// react-native-web drops `hitSlop` on Pressable (only the iPhone build uses it),
// so this probe writes the touch area the control asks for onto the element.
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  const Pressable = forwardRef<unknown, Record<string, unknown>>(function SlopProbe(props, ref) {
    return createElement(actual.Pressable as never, { ...props, dataSet: { hitSlop: JSON.stringify(props.hitSlop ?? null) }, ref });
  });
  return { ...actual, Pressable, useWindowDimensions: () => viewport };
});

// Every icon renders as the same stub, so the megaphone (drawn for the updates row only) gets a name.
vi.mock("@mobile/theme/icons", async () => {
  const actual = await vi.importActual<typeof import("@mobile/theme/icons")>("@mobile/theme/icons");
  const { View } = await import("react-native");
  return { ...actual, Megaphone: () => createElement(View, { testID: "guide-icon-megaphone" }) };
});

import { ToastProvider } from "@mobile/components/Toast";
import { translateCopy } from "@mobile/i18n/messages";
import type { GuideProfileItem } from "@mobile/screens/guide/profile/ProfileGuide";
const { CustomerProfileScreen } = await import("@mobile/screens/CustomerProfileScreen");
const { ProfileGuidePage } = await import("@mobile/screens/guide/profile/ProfileGuide");

function withProviders(child: ReturnType<typeof createElement>) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(createElement(QueryClientProvider, { client: queryClient }, createElement(ToastProvider, {}, child)));
}

function renderProfile() {
  return withProviders(createElement(CustomerProfileScreen));
}

function renderGuidePage(items: GuideProfileItem[]) {
  const identity = { amount: "0.00", currency: "THB", maskedId: "1234", name: "Member", userId: "user-1" };
  return withProviders(createElement(ProfileGuidePage, { identity, items, onLogout: () => {} }));
}

const row = (label: string, href: string): GuideProfileItem => ({ beta: false, external: false, href, label });

/** The touch area each side gets beyond the drawn box (a number means every side). */
const slopOf = (el: HTMLElement) => {
  const raw = JSON.parse(el.getAttribute("data-hit-slop") ?? "null") as number | Partial<Record<"bottom" | "left" | "right" | "top", number>> | null;
  const all = typeof raw === "number" ? raw : 0;
  const sides = typeof raw === "object" && raw ? raw : {};
  return { bottom: sides.bottom ?? all, left: sides.left ?? all, right: sides.right ?? all, top: sides.top ?? all };
};

afterEach(() => {
  state.locale = "en";
  vi.unstubAllEnvs();
});

describe("Profile design guide fixes (preview bug sweep, 2026-10-09)", () => {
  it("GoGoTrack shortcut > given GoGoTrack is switched off for this build > then the Profile shortcuts leave it out", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOTOTRACK", "0");
    renderProfile();
    const shortcuts = await screen.findByTestId("guide-profile-shortcuts");
    expect(shortcuts.textContent).toContain("My favorites");
    expect(shortcuts.textContent).not.toContain("GoGoTrack");
  });

  it("Activity shortcut > given the market's menu no longer lists Activity > then the Profile shortcuts leave it out", async () => {
    renderGuidePage([row("My Wallet", "/wallet"), row("GoGoTrack", "/gototrack")]);
    const shortcuts = await screen.findByTestId("guide-profile-shortcuts");
    expect(shortcuts.textContent).toContain("GoGoTrack");
    expect(shortcuts.textContent).not.toContain("Activity");
  });

  it("Updates row > given the drawn Profile in Thai with the updates feed on > then the row reads Thai, not the English word", async () => {
    state.locale = "th";
    vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "appTextRules,guideProfile,updatesHub");
    vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", "1");
    renderProfile();
    await screen.findByTestId("guide-profile-shortcuts");
    expect(screen.queryByText("Updates")).toBeNull();
    expect(screen.getByText("อัปเดตจาก GoGoCash")).toBeTruthy();
  });

  it("Updates row > given its new label > then it keeps the drawn megaphone icon", async () => {
    vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "appTextRules,guideProfile,updatesHub");
    vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", "1");
    renderProfile();
    await screen.findByTestId("guide-profile-shortcuts");
    expect(screen.getByTestId("guide-icon-megaphone")).toBeTruthy();
  });

  it("Updates row > given the older Profile list in Thai with the updates feed on > then the row reads Thai, not the English word", async () => {
    state.locale = "th";
    vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "appTextRules,updatesHub");
    vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", "1");
    renderProfile();
    await screen.findByText(translateCopy("Log Out", "th"));
    expect(screen.queryByText("Updates")).toBeNull();
    expect(screen.getByText("อัปเดตจาก GoGoCash")).toBeTruthy();
  });

  it("Recommended for you > given the drawn one-line heading link > then it still answers a 44 touch, without growing", async () => {
    renderGuidePage([row("My Wallet", "/wallet")]);
    const heading = await screen.findByText("Recommended for you");
    const link = screen.getByRole("button", { name: /Recommended for you/ });
    const drawn = Number.parseFloat(getComputedStyle(heading).lineHeight);
    expect(drawn).toBe(22);
    const slop = slopOf(link);
    expect(drawn + slop.top + slop.bottom).toBeGreaterThanOrEqual(44);
  });
});
