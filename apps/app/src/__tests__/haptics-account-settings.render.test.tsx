import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const haptics = vi.hoisted(() => ({
  moment: vi.fn(async (_kind: string) => {}),
}));
vi.mock("@mobile/lib/haptics", () => ({ haptics }));

import { HapticsSection } from "@mobile/components/HapticsSection";
import {
  HAPTICS_PREFERENCE_STORAGE_NAME,
  isHapticsEnabled,
  resetHapticsPreferenceForTests,
  setHapticsPreferenceStoreForTests,
} from "@mobile/lib/hapticsPreference";

/*
 * The Haptics switch on the current Account Settings page (owner, 2026-10-22).
 * The design-mix Settings screen already has it; release lanes pin the mix
 * empty, so without this section store members could not turn haptics off.
 */
const TOGGLE_LABEL = "Vibrate on taps and results";

describe("HapticsSection (current Account Settings)", () => {
  const memory = new Map<string, string>();
  const store = {
    getItem: (key: string) => memory.get(key) ?? null,
    removeItem: (key: string) => void memory.delete(key),
    setItem: (key: string, value: string) => void memory.set(key, value),
  };

  beforeEach(() => {
    memory.clear();
    haptics.moment.mockClear();
    setHapticsPreferenceStoreForTests(store);
    resetHapticsPreferenceForTests();
  });

  afterEach(() => {
    resetHapticsPreferenceForTests();
    setHapticsPreferenceStoreForTests(null);
  });

  const toggle = () => screen.getByLabelText(TOGGLE_LABEL) as HTMLInputElement;

  it("given web > then the section is absent (the web has no haptics)", () => {
    render(<HapticsSection platformOs="web" />);
    expect(screen.queryByLabelText(TOGGLE_LABEL)).toBeNull();
    expect(screen.queryByText("Haptics")).toBeNull();
  });

  it("given a phone with nothing stored > then Haptics shows switched on", async () => {
    render(<HapticsSection platformOs="ios" />);
    expect(screen.getByText("Haptics")).toBeTruthy();
    await waitFor(() => expect(toggle().checked).toBe(true));
  });

  it("given the member turned it off before > then it shows off once the stored choice is read", async () => {
    memory.set(HAPTICS_PREFERENCE_STORAGE_NAME, "off");
    render(<HapticsSection platformOs="android" />);
    await waitFor(() => expect(toggle().checked).toBe(false));
  });

  it("given a tap off then on > then haptics stop at once, the choice is saved, and only switching on ticks", async () => {
    render(<HapticsSection platformOs="ios" />);
    await waitFor(() => expect(toggle().checked).toBe(true));

    fireEvent.click(toggle());
    await waitFor(() => expect(toggle().checked).toBe(false));
    expect(isHapticsEnabled()).toBe(false);
    await waitFor(() => expect(memory.get(HAPTICS_PREFERENCE_STORAGE_NAME)).toBe("off"));
    expect(haptics.moment).not.toHaveBeenCalled();

    fireEvent.click(toggle());
    await waitFor(() => expect(toggle().checked).toBe(true));
    expect(isHapticsEnabled()).toBe(true);
    await waitFor(() => expect(memory.get(HAPTICS_PREFERENCE_STORAGE_NAME)).toBe("on"));
    expect(haptics.moment.mock.calls).toEqual([["valueChanged"]]);
  });

  it("given the current Account Settings page > then it renders the section beside the other device preferences", () => {
    const source = readFileSync(
      resolve(__dirname, "../screens/CustomerAccountSettingsScreen.tsx"),
      "utf8",
    );
    expect(source).toMatch(/<NavigationBarSection \/>\s*(\{\/\*[\s\S]*?\*\/\}\s*)?<HapticsSection \/>/);
  });
});
