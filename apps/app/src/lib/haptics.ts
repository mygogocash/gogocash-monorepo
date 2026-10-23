// Cross-platform haptic feedback (web + native), single source of truth.
//
// Thin wrapper over expo-haptics, and the only module allowed to import it
// (pinned by haptics-import-guard.test.ts). On web every call is a no-op — the
// native module is never loaded. On native, calls are wrapped in try/catch so
// a missing or failing native module never throws: haptics are cosmetic
// feedback, so we fire-and-forget and silently degrade rather than surfacing
// an error to the caller. Every call also checks the member's Haptics switch
// (lib/hapticsPreference) first, synchronously, and does nothing when it is off.
//
// The haptic language (owner approved 2026-10-22; `commit` added 2026-10-24):
// one feel per KIND, on both platforms.
//
//   kind          iOS                          Android (system haptic, else the iOS call)
//   valueChanged  selectionAsync               SEGMENT_TICK (API 34+), else CLOCK_TICK (API 1+)
//   press         impactAsync Light            VIRTUAL_KEY (API 1+)
//   commit        impactAsync Rigid            CONFIRM (API 30+)
//   success       notificationAsync Success    CONFIRM (API 30+)
//   failure       notificationAsync Error      REJECT (API 30+)
//   attention     notificationAsync Warning    REJECT (API 30+)
//
// `commit` is the tap that confirms an irreversible money step: a harder, more
// solid knock than `press`, so real money never feels like an ordinary button.
// Rigid is in the shipped expo-haptics 58.0.5 binary on both platforms (iOS
// `UIImpactFeedbackGenerator(style: .rigid)`; Android's RIGID vibration), so
// it needs no native build. Android's system haptic for a confirm is CONFIRM,
// the one `success` already uses.
//
// Android plays the system haptic through performAndroidHapticsAsync (the
// view's performHapticFeedback, which follows the phone's own touch-feedback
// setting) when the device's API level has it, using expo-haptics 58's
// minimum levels (HapticsTypes.kt `addedInSdk`). Below that level, or if the
// system call is refused, it plays the same call iOS does (a Vibrator pattern
// on Android). Navigation, scrolling, sheets and toasts get no haptic at all;
// that silence lives in the policy table (theme/motion.ts `haptic`).
//
// This module imports `react-native` NOWHERE — not statically, and not through a
// dynamic `import("react-native")` (see hapticsPlatform.native.ts for why the
// dynamic form is fatal, not merely slow). The platform comes from
// ./hapticsPlatform, which Metro resolves to its `.native.ts` twin on iOS and
// Android; the plain file is web and node. expo-haptics is lazily imported,
// mirroring i18n/localeStorage.ts's dynamic-import discipline — that pattern
// lazily loads a SPECIFIC package, never a barrel. Keeping react-native out
// also keeps the node test environment from loading it, so the unit tests live
// in the fast source suite.

import { readHapticsPlatform } from "./hapticsPlatform";
import { isHapticsEnabled } from "./hapticsPreference";

/** The six feels. "none" is not a kind: silence is decided by the policy table. */
export const HAPTIC_KINDS = [
  "valueChanged",
  "press",
  "commit",
  "success",
  "failure",
  "attention",
] as const;

export type HapticKind = (typeof HAPTIC_KINDS)[number];

/** The AndroidHaptics members this wrapper uses. */
export type AndroidHapticName =
  | "Clock_Tick"
  | "Confirm"
  | "Reject"
  | "Segment_Tick"
  | "Virtual_Key";

type ExpoHapticsModule = {
  notificationAsync: (type: unknown) => Promise<void>;
  impactAsync: (style?: unknown) => Promise<void>;
  selectionAsync: () => Promise<void>;
  performAndroidHapticsAsync: (type: unknown) => Promise<void>;
  NotificationFeedbackType: { Success: unknown; Warning: unknown; Error: unknown };
  ImpactFeedbackStyle: { Light: unknown; Rigid: unknown };
  AndroidHaptics: Record<AndroidHapticName, unknown>;
};

export type HapticsCallOptions = {
  /** Override the detected platform (defaults to ./hapticsPlatform). */
  platformOS?: string;
  /** With `platformOS: "android"`, the API level to assume (null when unknown). */
  androidApiLevel?: number | null;
  /** Override the native module loader (defaults to a lazy expo-haptics import). */
  loadModule?: () => Promise<ExpoHapticsModule>;
};

/**
 * The first API level that has each system haptic, from expo-haptics 58.0.5
 * `HapticType.addedInSdk`: CLOCK_TICK and VIRTUAL_KEY are BASE (1), CONFIRM and
 * REJECT are R (30), SEGMENT_TICK is UPSIDE_DOWN_CAKE (34). Asking below the
 * level makes the native module throw HapticTypeNotSupportedException.
 */
const ANDROID_MIN_API_LEVEL: Record<AndroidHapticName, number> = {
  Clock_Tick: 1,
  Confirm: 30,
  Reject: 30,
  Segment_Tick: 34,
  Virtual_Key: 1,
};

/** Per kind, the system haptics to try, best first. */
const ANDROID_PREFERENCE: Record<HapticKind, readonly AndroidHapticName[]> = {
  attention: ["Reject"],
  commit: ["Confirm"],
  failure: ["Reject"],
  press: ["Virtual_Key"],
  success: ["Confirm"],
  valueChanged: ["Segment_Tick", "Clock_Tick"],
};

/**
 * The Android system haptic for a kind at an API level, or null when the
 * device has none of them (or the level is unknown) and the iOS call plays.
 */
export function androidHapticFor(
  kind: HapticKind,
  apiLevel: number | null,
): AndroidHapticName | null {
  if (apiLevel === null) return null;
  return (
    ANDROID_PREFERENCE[kind].find(
      (name) => apiLevel >= ANDROID_MIN_API_LEVEL[name],
    ) ?? null
  );
}

/** The call iOS makes for each kind, and Android's fallback. */
function playDefault(mod: ExpoHapticsModule, kind: HapticKind): Promise<void> {
  switch (kind) {
    case "valueChanged":
      return mod.selectionAsync();
    case "press":
      return mod.impactAsync(mod.ImpactFeedbackStyle.Light);
    case "commit":
      return mod.impactAsync(mod.ImpactFeedbackStyle.Rigid);
    case "success":
      return mod.notificationAsync(mod.NotificationFeedbackType.Success);
    case "failure":
      return mod.notificationAsync(mod.NotificationFeedbackType.Error);
    case "attention":
      return mod.notificationAsync(mod.NotificationFeedbackType.Warning);
  }
}

async function defaultLoadModule(): Promise<ExpoHapticsModule> {
  return (await import("expo-haptics")) as unknown as ExpoHapticsModule;
}

async function playMoment(
  kind: HapticKind,
  options: HapticsCallOptions,
): Promise<void> {
  // The member's switch, read before anything else and without awaiting.
  if (!isHapticsEnabled()) return;
  try {
    const platform =
      options.platformOS === undefined
        ? readHapticsPlatform()
        : {
            androidApiLevel: options.androidApiLevel ?? null,
            os: options.platformOS,
          };
    if (platform.os === "web") {
      return;
    }
    const loadModule = options.loadModule ?? defaultLoadModule;
    const mod = await loadModule();
    const system =
      platform.os === "android"
        ? androidHapticFor(kind, platform.androidApiLevel)
        : null;
    if (system) {
      try {
        await mod.performAndroidHapticsAsync(mod.AndroidHaptics[system]);
        return;
      } catch {
        // A refused system haptic plays nothing, so the fallback cannot double up.
      }
    }
    await playDefault(mod, kind);
  } catch {
    // Fire-and-forget: a missing/failing native haptics module must never throw.
  }
}

export const haptics = {
  /** The haptic for one kind of moment; see the table at the top of this file. */
  moment(kind: HapticKind, options: HapticsCallOptions = {}): Promise<void> {
    return playMoment(kind, options);
  },
  /** A tap on a control that does something: the light press. */
  press(options: HapticsCallOptions = {}): Promise<void> {
    return playMoment("press", options);
  },
  /** Something needs the member's attention, short of a failure. */
  attention(options: HapticsCallOptions = {}): Promise<void> {
    return playMoment("attention", options);
  },
  /** Alias of `moment("success")`: a result the server confirmed. */
  success(options: HapticsCallOptions = {}): Promise<void> {
    return playMoment("success", options);
  },
  /** Alias of `moment("press")`, kept for existing callers (was a Medium impact). */
  impact(options: HapticsCallOptions = {}): Promise<void> {
    return playMoment("press", options);
  },
  /** Alias of `moment("valueChanged")`: a value the member changed. */
  selection(options: HapticsCallOptions = {}): Promise<void> {
    return playMoment("valueChanged", options);
  },
  /** Alias of `moment("failure")`: an action that failed. */
  error(options: HapticsCallOptions = {}): Promise<void> {
    return playMoment("failure", options);
  },
};
