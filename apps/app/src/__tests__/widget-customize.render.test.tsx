import { createElement } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Customize the home-screen widget (design "Customize home screen widget",
 * owner approval 2026-10-22; owner request 2026-10-23 for the style screen).
 * Only what the Wallet widget can do today: style and Hide amounts, with a
 * live preview, how to add it, and the device-wide note.
 */
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const haptics = vi.hoisted(() => ({
  moment: vi.fn(async (_kind: string) => {}),
}));
vi.mock("@mobile/lib/haptics", () => ({ haptics }));

const router = vi.hoisted(() => ({
  back: vi.fn(),
  canGoBack: vi.fn(() => true),
  navigate: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
}));
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  useRouter: () => router,
}));

import { WidgetCustomizeScreen } from "@mobile/screens/guide/widget/WidgetCustomizeScreen";
import {
  resetWidgetSettingsForTests,
  setWidgetSettingsStoreForTests,
} from "@mobile/widgets/widgetSettings";

const STORAGE = "gogocash.homeWidget.settings.v1";

describe("WidgetCustomizeScreen", () => {
  const memory = new Map<string, string>();
  const store = {
    getItem: (key: string) => memory.get(key) ?? null,
    removeItem: (key: string) => void memory.delete(key),
    setItem: (key: string, value: string) => void memory.set(key, value),
  };

  beforeEach(() => {
    memory.clear();
    haptics.moment.mockClear();
    router.back.mockClear();
    setWidgetSettingsStoreForTests(store);
    resetWidgetSettingsForTests();
  });

  afterEach(() => {
    resetWidgetSettingsForTests();
    setWidgetSettingsStoreForTests(null);
  });

  const renderScreen = (platformOs = "android") => render(createElement(WidgetCustomizeScreen, { platformOs }));
  const preview = () => screen.getByTestId(/^widget-customize-card-/);
  const previewStyle = () => preview().getAttribute("data-testid")?.replace("widget-customize-card-", "");
  const option = (name: string) => screen.getByRole("radio", { name });
  const hideRow = () => screen.getByRole("switch", { name: "Hide amounts" });

  it("page > given nothing stored > then the Profile bar, the title, a Green preview with the sample amounts and the device-wide note", async () => {
    renderScreen();
    expect(screen.getByText("Profile")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Home screen widget" })).toBeTruthy();
    await waitFor(() => expect(option("Green").getAttribute("aria-checked")).toBe("true"));
    expect(previewStyle()).toBe("green");
    expect(within(preview()).getByText("฿1,240.50")).toBeTruthy();
    expect(within(preview()).getByText("Cashback ready")).toBeTruthy();
    expect(within(preview()).getByText("Pending ฿312.00")).toBeTruthy();
    expect(screen.getByText("Settings apply to every GoGoCash widget on this phone")).toBeTruthy();
  });

  it("style > given Dark is picked > then the preview turns dark, the choice is saved, and only a change ticks", async () => {
    renderScreen();
    await waitFor(() => expect(option("Green").getAttribute("aria-checked")).toBe("true"));

    fireEvent.click(option("Green"));
    expect(haptics.moment).not.toHaveBeenCalled();

    fireEvent.click(option("Dark"));
    await waitFor(() => expect(option("Dark").getAttribute("aria-checked")).toBe("true"));
    expect(option("Green").getAttribute("aria-checked")).toBe("false");
    expect(previewStyle()).toBe("dark");
    await waitFor(() => expect(JSON.parse(memory.get(STORAGE) ?? "{}")).toEqual({ hideAmounts: false, style: "dark" }));
    expect(haptics.moment.mock.calls).toEqual([["valueChanged"]]);
  });

  it("style tiles > given Match phone > then its swatch is the design's grey, not the Light card's white", () => {
    // Owner, 2026-10-23: on a dark phone the white swatch read as a second Light.
    renderScreen();
    const swatch = (value: string) => getComputedStyle(screen.getByTestId(`widget-customize-swatch-${value}`)).backgroundColor;
    expect(swatch("auto")).toMatch(/154\D+163\D+160|#9aa3a0/i);
    expect(swatch("auto")).not.toBe(swatch("light"));
  });

  it("style > given Match phone > then it is saved as auto", async () => {
    renderScreen();
    fireEvent.click(option("Match phone"));
    await waitFor(() => expect(JSON.parse(memory.get(STORAGE) ?? "{}").style).toBe("auto"));
    expect(option("Match phone").getAttribute("aria-checked")).toBe("true");
  });

  it("hide amounts > given it is switched on > then the preview masks every amount, the choice is saved, and it ticks", async () => {
    renderScreen();
    await waitFor(() => expect(hideRow().getAttribute("aria-checked")).toBe("false"));

    fireEvent.click(hideRow());
    await waitFor(() => expect(hideRow().getAttribute("aria-checked")).toBe("true"));
    expect(within(preview()).queryByText("฿1,240.50")).toBeNull();
    expect(within(preview()).queryByText(/312/)).toBeNull();
    expect(within(preview()).getByText("฿••••")).toBeTruthy();
    expect(within(preview()).getByText("Pending ฿••••")).toBeTruthy();
    await waitFor(() => expect(JSON.parse(memory.get(STORAGE) ?? "{}").hideAmounts).toBe(true));
    expect(haptics.moment.mock.calls).toEqual([["valueChanged"]]);
  });

  it("stored choice > given Light with hidden amounts was saved before > then the page opens on them", async () => {
    memory.set(STORAGE, JSON.stringify({ hideAmounts: true, style: "light" }));
    renderScreen();
    await waitFor(() => expect(option("Light").getAttribute("aria-checked")).toBe("true"));
    expect(hideRow().getAttribute("aria-checked")).toBe("true");
    expect(previewStyle()).toBe("light");
  });

  it("how to add it > given Android or iOS > then each gets its own home-screen steps", () => {
    const android = renderScreen("android");
    expect(screen.getByText(/tap Widgets/)).toBeTruthy();
    android.unmount();
    renderScreen("ios");
    expect(screen.getByText(/tap Edit, then Add Widget/)).toBeTruthy();
  });

  it("back > given the bar's back button > then it returns to where the member came from", () => {
    renderScreen();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(router.back).toHaveBeenCalledTimes(1);
  });
});
