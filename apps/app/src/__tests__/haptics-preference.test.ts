import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  HAPTICS_PREFERENCE_STORAGE_NAME,
  hydrateHapticsPreference,
  isHapticsEnabled,
  parseStoredHapticsPreference,
  resetHapticsPreferenceForTests,
  setHapticsEnabled,
  setHapticsPreferenceStoreForTests,
} from "@mobile/lib/hapticsPreference";
import { translateCopy } from "@mobile/i18n/messages";
import { SETTINGS_GUIDE_COPY } from "@mobile/screens/guide/settings/settingsGuideCopy";

/*
 * The Haptics switch (owner, 2026-10-22): on by default, per device, read
 * synchronously by `lib/haptics` before every haptic, so it lives in memory
 * and is hydrated once at start.
 */
describe("haptics preference", () => {
  const memory = new Map<string, string>();
  const store = {
    getItem: (key: string) => memory.get(key) ?? null,
    removeItem: (key: string) => void memory.delete(key),
    setItem: (key: string, value: string) => void memory.set(key, value),
  };

  beforeEach(() => {
    memory.clear();
    setHapticsPreferenceStoreForTests(store);
    resetHapticsPreferenceForTests();
  });

  afterEach(() => {
    resetHapticsPreferenceForTests();
    setHapticsPreferenceStoreForTests(null);
  });

  it("is on by default, before and after a read that finds nothing stored", async () => {
    expect(isHapticsEnabled()).toBe(true);
    await hydrateHapticsPreference();
    expect(isHapticsEnabled()).toBe(true);
  });

  it("a stored off is read back at start", async () => {
    memory.set(HAPTICS_PREFERENCE_STORAGE_NAME, "off");
    await hydrateHapticsPreference();
    expect(isHapticsEnabled()).toBe(false);
  });

  it("switching applies at once and is remembered on this device", async () => {
    const pending = setHapticsEnabled(false);
    // Synchronous: the very next haptic already sees it.
    expect(isHapticsEnabled()).toBe(false);
    await pending;
    expect(memory.get(HAPTICS_PREFERENCE_STORAGE_NAME)).toBe("off");

    resetHapticsPreferenceForTests();
    await hydrateHapticsPreference();
    expect(isHapticsEnabled()).toBe(false);

    await setHapticsEnabled(true);
    expect(memory.get(HAPTICS_PREFERENCE_STORAGE_NAME)).toBe("on");
  });

  it("a change made this session outranks a start-up read still in flight", async () => {
    let release: (value: string | null) => void = () => {};
    setHapticsPreferenceStoreForTests({
      ...store,
      getItem: () => new Promise<string | null>((resolve) => (release = resolve)),
    });
    const hydration = hydrateHapticsPreference();
    await setHapticsEnabled(false);
    release("on");
    await hydration;
    expect(isHapticsEnabled()).toBe(false);
  });

  it("a store that throws costs nothing: the default holds and nothing escapes", async () => {
    setHapticsPreferenceStoreForTests({
      getItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {},
      setItem: () => {
        throw new Error("blocked");
      },
    });
    await expect(hydrateHapticsPreference()).resolves.toBeUndefined();
    expect(isHapticsEnabled()).toBe(true);
    await expect(setHapticsEnabled(false)).resolves.toBeUndefined();
    expect(isHapticsEnabled()).toBe(false);
  });

  it("anything but on/off reads as nothing stored", () => {
    expect(parseStoredHapticsPreference("on")).toBe(true);
    expect(parseStoredHapticsPreference("off")).toBe(false);
    for (const raw of [null, undefined, "", "true", "OFF", "0"]) {
      expect(parseStoredHapticsPreference(raw)).toBeNull();
    }
  });
});

describe("haptics switch copy", () => {
  it("ships the label and helper in English, Thai and Vietnamese", () => {
    expect(SETTINGS_GUIDE_COPY.haptics).toBe("Haptics");
    expect(SETTINGS_GUIDE_COPY.hapticsSub).toBe("Vibrate on taps and results");
    expect(translateCopy(SETTINGS_GUIDE_COPY.haptics, "en")).toBe("Haptics");
    expect(translateCopy(SETTINGS_GUIDE_COPY.haptics, "th")).toBe("การสั่นตอบสนอง");
    expect(translateCopy(SETTINGS_GUIDE_COPY.haptics, "vi")).toBe("Phản hồi rung");
    expect(translateCopy(SETTINGS_GUIDE_COPY.hapticsSub, "en")).toBe("Vibrate on taps and results");
    expect(translateCopy(SETTINGS_GUIDE_COPY.hapticsSub, "th")).toBe("สั่นเมื่อแตะและเมื่อมีผลลัพธ์");
    expect(translateCopy(SETTINGS_GUIDE_COPY.hapticsSub, "vi")).toBe("Rung khi chạm và khi có kết quả");
  });
});
