import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { androidHapticFor, haptics, HAPTIC_KINDS, type HapticKind } from "@mobile/lib/haptics";
import {
  resetHapticsPreferenceForTests,
  setHapticsEnabled,
  setHapticsPreferenceStoreForTests,
} from "@mobile/lib/hapticsPreference";

// haptics wraps expo-haptics with a web/native guard + try/catch (never throws).
// haptics.ts deliberately has NO `react-native` import (it reads the platform
// through ./hapticsPlatform, whose react-native read lives in the `.native.ts`
// twin Metro picks on iOS and Android), so this lives in the fast node SOURCE
// suite rather than the render suite.
//
// The internal seam: each method accepts an optional options bag
//   { platformOS, androidApiLevel, loadModule } — production defaults read the
// platform from ./hapticsPlatform and load expo-haptics lazily. Tests inject
// them so the node environment never touches react-native or the native binary.

type HapticsModule = {
  notificationAsync: ReturnType<typeof vi.fn>;
  impactAsync: ReturnType<typeof vi.fn>;
  selectionAsync: ReturnType<typeof vi.fn>;
  performAndroidHapticsAsync: ReturnType<typeof vi.fn>;
  NotificationFeedbackType: { Success: unknown; Warning: unknown; Error: unknown };
  ImpactFeedbackStyle: { Light: unknown; Medium: unknown; Rigid: unknown };
  AndroidHaptics: Record<"Clock_Tick" | "Confirm" | "Reject" | "Segment_Tick" | "Virtual_Key", unknown>;
};

function makeModule(overrides: Partial<HapticsModule> = {}): HapticsModule {
  return {
    notificationAsync: vi.fn(async () => {}),
    impactAsync: vi.fn(async () => {}),
    selectionAsync: vi.fn(async () => {}),
    performAndroidHapticsAsync: vi.fn(async () => {}),
    NotificationFeedbackType: { Success: "success", Warning: "warning", Error: "error" },
    // The enum's real string values (expo-haptics 58 Haptics.types ImpactFeedbackStyle).
    ImpactFeedbackStyle: { Light: "light", Medium: "medium", Rigid: "rigid" },
    // The enum's real string values (expo-haptics 58 Haptics.types).
    AndroidHaptics: {
      Clock_Tick: "clock-tick",
      Confirm: "confirm",
      Reject: "reject",
      Segment_Tick: "segment-tick",
      Virtual_Key: "virtual-key",
    },
    ...overrides,
  };
}

/** Which native calls a module received, as `fn(arg)` strings, grouped by function. */
function calls(mod: HapticsModule): string[] {
  const out: string[] = [];
  for (const name of ["notificationAsync", "impactAsync", "selectionAsync", "performAndroidHapticsAsync"] as const) {
    for (const args of mod[name].mock.calls) out.push(`${name}(${args.map(String).join(",")})`);
  }
  return out;
}

async function play(kind: HapticKind, platform: { platformOS: string; androidApiLevel?: number | null }) {
  const mod = makeModule();
  await haptics.moment(kind, { ...platform, loadModule: async () => mod as never });
  return calls(mod);
}

describe("haptics web/native guard", () => {
  it("every kind and alias is a no-op on web (native module never loaded)", async () => {
    const loadModule = vi.fn(async () => makeModule() as never);

    for (const kind of HAPTIC_KINDS) await haptics.moment(kind, { platformOS: "web", loadModule });
    await haptics.success({ platformOS: "web", loadModule });
    await haptics.impact({ platformOS: "web", loadModule });
    await haptics.selection({ platformOS: "web", loadModule });
    await haptics.error({ platformOS: "web", loadModule });
    await haptics.press({ platformOS: "web", loadModule });
    await haptics.attention({ platformOS: "web", loadModule });

    expect(loadModule).not.toHaveBeenCalled();
  });

  it("does not throw on web", async () => {
    const loadModule = vi.fn(async () => makeModule() as never);
    await expect(
      haptics.success({ platformOS: "web", loadModule }),
    ).resolves.toBeUndefined();
  });

  it("the existing aliases route through the kinds: success, press (light), valueChanged, failure", async () => {
    const mod = makeModule();
    const loadModule = vi.fn(async () => mod as never);

    await haptics.success({ platformOS: "ios", loadModule });
    await haptics.impact({ platformOS: "ios", loadModule });
    await haptics.selection({ platformOS: "ios", loadModule });
    await haptics.error({ platformOS: "android", loadModule });

    expect(mod.notificationAsync).toHaveBeenCalledWith(mod.NotificationFeedbackType.Success);
    expect(mod.notificationAsync).toHaveBeenCalledWith(mod.NotificationFeedbackType.Error);
    // impact() is the light press now, not the old Medium thud.
    expect(mod.impactAsync).toHaveBeenCalledWith(mod.ImpactFeedbackStyle.Light);
    expect(mod.impactAsync).not.toHaveBeenCalledWith(mod.ImpactFeedbackStyle.Medium);
    expect(mod.selectionAsync).toHaveBeenCalledTimes(1);
  });

  it("swallows errors when the native module rejects (does not throw)", async () => {
    const reject = vi.fn(async () => {
      throw new Error("native haptics unavailable");
    });
    const loadModule = vi.fn(async () =>
      makeModule({
        notificationAsync: reject,
        impactAsync: reject,
        selectionAsync: reject,
        performAndroidHapticsAsync: reject,
      }) as never,
    );

    for (const kind of HAPTIC_KINDS) {
      await expect(haptics.moment(kind, { platformOS: "ios", loadModule })).resolves.toBeUndefined();
      await expect(
        haptics.moment(kind, { androidApiLevel: 35, platformOS: "android", loadModule }),
      ).resolves.toBeUndefined();
    }
  });

  it("swallows errors when the native module is absent (loader rejects)", async () => {
    const loadModule = vi.fn(async () => {
      throw new Error("Cannot find module 'expo-haptics'");
    });

    await expect(
      haptics.success({ platformOS: "ios", loadModule }),
    ).resolves.toBeUndefined();
  });
});

describe("haptics.moment > the haptic language", () => {
  it.each([
    ["valueChanged", "selectionAsync()"],
    ["press", "impactAsync(light)"],
    // The tap that confirms real money: a Rigid impact, harder than the light press.
    ["commit", "impactAsync(rigid)"],
    ["success", "notificationAsync(success)"],
    ["failure", "notificationAsync(error)"],
    ["attention", "notificationAsync(warning)"],
  ] as const)("iOS > %s plays %s and nothing else", async (kind, expected) => {
    expect(await play(kind, { platformOS: "ios" })).toEqual([expected]);
  });

  it.each([
    // API 34+: every kind has its system haptic.
    ["valueChanged", 34, "performAndroidHapticsAsync(segment-tick)"],
    ["press", 34, "performAndroidHapticsAsync(virtual-key)"],
    ["commit", 34, "performAndroidHapticsAsync(confirm)"],
    ["success", 34, "performAndroidHapticsAsync(confirm)"],
    ["failure", 34, "performAndroidHapticsAsync(reject)"],
    ["attention", 34, "performAndroidHapticsAsync(reject)"],
    // API 30-33: no segment tick yet, so the clock tick; confirm/reject exist.
    ["valueChanged", 33, "performAndroidHapticsAsync(clock-tick)"],
    ["commit", 30, "performAndroidHapticsAsync(confirm)"],
    ["success", 30, "performAndroidHapticsAsync(confirm)"],
    ["failure", 30, "performAndroidHapticsAsync(reject)"],
    ["attention", 30, "performAndroidHapticsAsync(reject)"],
    // API 29 and below: confirm/reject are missing, so today's Vibrator calls.
    ["valueChanged", 29, "performAndroidHapticsAsync(clock-tick)"],
    ["press", 24, "performAndroidHapticsAsync(virtual-key)"],
    // Below CONFIRM's level, the Rigid impact iOS plays (Android's RIGID vibration).
    ["commit", 29, "impactAsync(rigid)"],
    ["success", 29, "notificationAsync(success)"],
    ["failure", 29, "notificationAsync(error)"],
    ["attention", 29, "notificationAsync(warning)"],
  ] as const)("Android > %s at API %i plays %s", async (kind, level, expected) => {
    expect(await play(kind, { androidApiLevel: level, platformOS: "android" })).toEqual([expected]);
  });

  it("Android > with the API level unknown, plays the iOS call rather than guessing a system haptic", async () => {
    expect(await play("success", { androidApiLevel: null, platformOS: "android" })).toEqual(["notificationAsync(success)"]);
    expect(await play("valueChanged", { platformOS: "android" })).toEqual(["selectionAsync()"]);
  });

  it("Android > a refused system haptic falls back to the iOS call, once", async () => {
    const mod = makeModule({
      performAndroidHapticsAsync: vi.fn(async () => {
        throw new Error("HapticTypeNotSupportedException");
      }),
    });
    await haptics.moment("success", { androidApiLevel: 31, loadModule: async () => mod as never, platformOS: "android" });

    expect(calls(mod)).toEqual(["notificationAsync(success)", "performAndroidHapticsAsync(confirm)"]);
    expect(mod.notificationAsync).toHaveBeenCalledTimes(1);
  });

  it("androidHapticFor > never names a system haptic below the level expo-haptics requires", () => {
    // expo-haptics 58.0.5 HapticsTypes.kt addedInSdk: CONFIRM/REJECT = R (30), SEGMENT_TICK = UPSIDE_DOWN_CAKE (34).
    expect(androidHapticFor("valueChanged", 33)).toBe("Clock_Tick");
    expect(androidHapticFor("valueChanged", 34)).toBe("Segment_Tick");
    expect(androidHapticFor("success", 29)).toBeNull();
    expect(androidHapticFor("failure", 29)).toBeNull();
    expect(androidHapticFor("attention", 29)).toBeNull();
    expect(androidHapticFor("press", 21)).toBe("Virtual_Key");
    expect(androidHapticFor("commit", 29)).toBeNull();
    expect(androidHapticFor("commit", 30)).toBe("Confirm");
    expect(androidHapticFor("press", null)).toBeNull();
  });
});

describe("haptics > the member's Haptics switch", () => {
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

  it("switched off > no kind and no alias reaches the native module, on either platform", async () => {
    await setHapticsEnabled(false);
    const loadModule = vi.fn(async () => makeModule() as never);

    for (const kind of HAPTIC_KINDS) {
      await haptics.moment(kind, { platformOS: "ios", loadModule });
      await haptics.moment(kind, { androidApiLevel: 35, platformOS: "android", loadModule });
    }
    await haptics.success({ platformOS: "ios", loadModule });
    await haptics.impact({ platformOS: "ios", loadModule });
    await haptics.selection({ platformOS: "ios", loadModule });
    await haptics.error({ platformOS: "ios", loadModule });

    expect(loadModule).not.toHaveBeenCalled();
  });

  it("switched off > the commit knock is silent too (it is a kind like any other)", async () => {
    await setHapticsEnabled(false);

    expect(await play("commit", { platformOS: "ios" })).toEqual([]);
    expect(await play("commit", { androidApiLevel: 35, platformOS: "android" })).toEqual([]);
  });

  it("switched back on > haptics play again", async () => {
    await setHapticsEnabled(false);
    await setHapticsEnabled(true);

    expect(await play("success", { platformOS: "ios" })).toEqual(["notificationAsync(success)"]);
  });
});

// Every test above injects `platformOS`, so the PRODUCTION default path was
// never exercised. That gap shipped the #1302 login/logout fatal: the default
// resolved platform through `await import("react-native")`, and Metro's
// metroImportAll enumerates the react-native barrel — invoking lazy getters
// like `PushNotificationIOS`, which builds a NativeEventEmitter over an
// unlinked native module. That throw surfaces through Metro's
// guardedLoadModule as ErrorUtils.reportFatalError, i.e. OUTSIDE runHaptic's
// try/catch, so it aborts the process instead of degrading silently.
describe("haptics default platform detection (production path)", () => {
  const globals = globalThis as { document?: unknown };
  const originalDocument = globals.document;

  afterEach(() => {
    if (originalDocument === undefined) {
      delete globals.document;
    } else {
      globals.document = originalDocument;
    }
  });

  it("given no injected platformOS and a document-less (native) runtime > then the haptics module loads", async () => {
    delete globals.document;
    const loadModule = vi.fn(async () => makeModule() as never);

    await haptics.success({ loadModule });

    expect(loadModule).toHaveBeenCalled();
  });

  it("given no injected platformOS and a web runtime > then the haptics module is never loaded", async () => {
    globals.document = {};
    const loadModule = vi.fn(async () => makeModule() as never);

    await haptics.success({ loadModule });

    expect(loadModule).not.toHaveBeenCalled();
  });
});
