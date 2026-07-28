import { afterEach, describe, expect, it, vi } from "vitest";

import {
  readMyCashbackSetupNudgeDismissed,
  writeMyCashbackSetupNudgeDismissed,
} from "@mobile/account/mycashbackSetupNudgeStorage";

describe("mycashbackSetupNudgeStorage (#1119)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    try {
      globalThis.localStorage?.removeItem("gogocash.mycashbackSetupNudgeDismissed");
    } catch {
      // ignore
    }
  });

  it("storage > given unset key on web > then dismissed is false", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    });
    // Platform.OS is web in vitest RN mock for many app tests — force web path via
    // localStorage stub above; regionStorage uses the same pattern.
    expect(await readMyCashbackSetupNudgeDismissed()).toBe(false);
  });

  it("storage > given write on web > then read returns true", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    });
    await writeMyCashbackSetupNudgeDismissed();
    expect(store.get("gogocash.mycashbackSetupNudgeDismissed")).toBe("1");
    expect(await readMyCashbackSetupNudgeDismissed()).toBe(true);
  });
});
