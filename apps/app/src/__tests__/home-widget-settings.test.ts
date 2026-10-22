import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  DEFAULT_WIDGET_SETTINGS,
  getWidgetSettings,
  loadWidgetSettings,
  parseStoredWidgetSettings,
  resetWidgetSettingsForTests,
  saveWidgetSettings,
  setWidgetSettingsStoreForTests,
} from "@mobile/widgets/widgetSettings";

/** In-memory stand-in for AsyncStorage / localStorage. */
function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    removeItem: (key: string) => {
      data.delete(key);
    },
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

const KEY = "gogocash.homeWidget.settings.v1";

beforeEach(() => {
  resetWidgetSettingsForTests();
});

afterEach(() => {
  setWidgetSettingsStoreForTests(null);
  resetWidgetSettingsForTests();
});

describe("widget settings > defaults and parsing", () => {
  it("given nothing stored > then the widget is green with amounts shown", () => {
    expect(DEFAULT_WIDGET_SETTINGS).toEqual({ style: "green", hideAmounts: false });
    expect(parseStoredWidgetSettings(null)).toEqual(DEFAULT_WIDGET_SETTINGS);
  });

  it("given corrupt or foreign JSON > then it falls back to the defaults", () => {
    for (const raw of ["", "{", "[]", "null", '"green"', "42"]) {
      expect(parseStoredWidgetSettings(raw), raw).toEqual(DEFAULT_WIDGET_SETTINGS);
    }
  });

  it("given one bad field > then only that field falls back", () => {
    expect(
      parseStoredWidgetSettings(JSON.stringify({ style: "neon", hideAmounts: true })),
    ).toEqual({ style: "green", hideAmounts: true });
    expect(
      parseStoredWidgetSettings(JSON.stringify({ style: "dark", hideAmounts: "yes" })),
    ).toEqual({ style: "dark", hideAmounts: false });
  });
});

describe("widget settings > persistence", () => {
  it("given a saved choice > when the app starts again > then it is restored", async () => {
    const store = memoryStore();
    setWidgetSettingsStoreForTests(store);
    await saveWidgetSettings({ hideAmounts: true, style: "auto" });
    expect(JSON.parse(store.data.get(KEY) ?? "{}")).toEqual({
      style: "auto",
      hideAmounts: true,
    });

    resetWidgetSettingsForTests();
    await loadWidgetSettings();

    expect(getWidgetSettings()).toEqual({ style: "auto", hideAmounts: true });
  });

  it("given a store that throws > then the choice still holds for this session", async () => {
    setWidgetSettingsStoreForTests({
      getItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => undefined,
      setItem: () => {
        throw new Error("blocked");
      },
    });
    await loadWidgetSettings();
    await saveWidgetSettings({ hideAmounts: true });
    expect(getWidgetSettings().hideAmounts).toBe(true);
  });

  it("given a change made before the stored value is read > then the change wins", async () => {
    const store = memoryStore({
      [KEY]: JSON.stringify({ style: "dark", hideAmounts: false }),
    });
    setWidgetSettingsStoreForTests(store);
    const saving = saveWidgetSettings({ hideAmounts: true });
    await loadWidgetSettings();
    await saving;
    expect(getWidgetSettings().hideAmounts).toBe(true);
  });
});
