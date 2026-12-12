import { createElement, type ComponentType } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The legal pages across the desktop line (1024): slice 1.4, item 23. Terms of Service and
 * the Privacy Notice each draw one of three trees: a signed-in member's account frame from
 * 1024 up, the public frame from 1024 up, and the phone page below. Each tree remounts the
 * article, so the reading language (English or Thai, display only) is the screen's now,
 * and a fold, an unfold or a rotation keeps it.
 */
const state = vi.hoisted(() => ({
  session: null as { _id: string; access_token: string } | null,
  width: 390,
}));

const { storage } = vi.hoisted(() => ({
  storage: {
    getItem: vi.fn<() => Promise<string | null>>(),
    removeItem: vi.fn<() => Promise<void>>(),
    setItem: vi.fn<() => Promise<void>>(),
  },
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: storage,
}));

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
      height: 852,
      scale: 1,
      width: state.width,
    }),
  };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useRouter: () => ({
      back: vi.fn(),
      canGoBack: () => true,
      navigate: vi.fn(),
      push: vi.fn(),
      replace: vi.fn(),
    }),
  };
});

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => state.session,
}));

import { ToastProvider } from "@mobile/components/Toast";
import { webLocaleRegionPanel } from "@mobile/design/webDesignParity";
import { CustomerPrivacyNoticeScreen } from "@mobile/screens/CustomerPrivacyNoticeScreen";
import { CustomerTermsOfServiceScreen } from "@mobile/screens/CustomerTermsOfServiceScreen";

const PAGES: ReadonlyArray<{
  article: string;
  name: string;
  page: ComponentType;
}> = [
  {
    article: "privacy-notice-article",
    name: "Privacy Notice",
    page: CustomerPrivacyNoticeScreen,
  },
  {
    article: "terms-of-service-article",
    name: "Terms of Service",
    page: CustomerTermsOfServiceScreen,
  },
];

/** Redraws the page after each width change, as a fold or a rotation does. */
function drawPage(page: ComponentType, width: number) {
  state.width = width;
  const tree = () => createElement(ToastProvider, null, createElement(page));
  const view = render(tree());
  return {
    resizeTo(next: number) {
      state.width = next;
      act(() => view.rerender(tree()));
    },
  };
}

/** The picker's tab for one language, named by its endonym from the locale panel. */
function languageTab(code: "en" | "th") {
  const language = webLocaleRegionPanel.languages.find(
    (entry) => entry.code === code,
  );
  if (!language) throw new Error(`the locale panel has no ${code}`);
  return screen.getByRole("tab", { name: language.label });
}

const reading = (code: "en" | "th") =>
  languageTab(code).getAttribute("aria-selected");

/**
 * The language the article reads in, by its letters: each text quotes a little of the
 * other (a name, the picker's labels), but its own letters outnumber those many times.
 */
function readsIn(article: string): "en" | "th" {
  const text = screen.getByTestId(article).textContent ?? "";
  const thai = text.match(/[\u0e00-\u0e7f]/g)?.length ?? 0;
  const latin = text.match(/[A-Za-z]/g)?.length ?? 0;
  return thai > latin ? "th" : "en";
}

beforeEach(() => {
  state.session = null;
  state.width = 390;
  storage.getItem.mockReset().mockResolvedValue(null);
  storage.removeItem.mockReset().mockResolvedValue(undefined);
  storage.setItem.mockReset().mockResolvedValue(undefined);
  // Offline: each page reads the copy bundled with the app.
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
});
afterEach(() => {
  globalThis.localStorage?.removeItem("gogocash.locale");
});

describe.each(PAGES)("$name across the desktop line", ({ article, page }) => {
  it("signed out > Thai picked at 390, then 1280 wide and back > the page still reads in Thai", async () => {
    const view = drawPage(page, 390);
    await screen.findByTestId(article);
    fireEvent.click(languageTab("th"));
    expect(reading("th")).toBe("true");

    view.resizeTo(1280);
    // The public frame: no account rail.
    expect(screen.queryByTestId("account-profile-rail")).toBeNull();
    expect(reading("th")).toBe("true");
    expect(readsIn(article)).toBe("th");

    view.resizeTo(390);
    expect(reading("th")).toBe("true");
    expect(readsIn(article)).toBe("th");
  });

  it("signed in > Thai picked at 390, then 1280 wide in the account frame > the page still reads in Thai", async () => {
    state.session = { _id: "legal-reader", access_token: "legal-reader-token" };
    const view = drawPage(page, 390);
    await screen.findByTestId(article);
    fireEvent.click(languageTab("th"));

    view.resizeTo(1280);
    expect(screen.getByTestId("account-profile-rail")).toBeTruthy();
    expect(reading("th")).toBe("true");
    expect(readsIn(article)).toBe("th");
  });

  it("a visit that starts at 1280, then 390 wide > the page opens in English, the app's language, as today", async () => {
    const view = drawPage(page, 1280);
    await screen.findByTestId(article);
    expect(reading("en")).toBe("true");
    expect(readsIn(article)).toBe("en");

    view.resizeTo(390);
    expect(reading("en")).toBe("true");
    expect(readsIn(article)).toBe("en");
  });

  it("the app in Thai > the page opens in Thai, as today", async () => {
    globalThis.localStorage?.setItem("gogocash.locale", "th");
    drawPage(page, 390);
    await screen.findByTestId(article);
    expect(reading("th")).toBe("true");
    expect(readsIn(article)).toBe("th");
  });
});
