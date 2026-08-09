import type { GoGoTrackSettingsField } from "./useGoGoTrackSettings";

/**
 * The three preferences the tracking-controls screen exposes. Deliberately
 * narrower than `GoGoTrackSettingsField`: `notificationListenerEnabled` is the
 * deferred Play-restricted signal and must stay unreachable from this surface
 * by construction, not by remembering to omit it.
 */
export type GoGoTrackSettingRowField = Extract<
  GoGoTrackSettingsField,
  "backgroundPromptsEnabled" | "screenshotRecoveryEnabled" | "usageStatsEnabled"
>;

export type GoGoTrackSettingRow = {
  readonly title: string;
  readonly body: string;
  readonly field: GoGoTrackSettingRowField;
};

/**
 * iOS in-merchant detection needs Apple's DeviceActivity + Family Controls
 * entitlement, which is not approved (docs/gototrack-ios-deviceactivity-spike.md).
 * Until it is, ActivityKit is deferred in `GototrackLiveActivityModule` and no
 * iOS producer ever sets `nativePromptActive` — so the prompt cannot appear.
 * The copy says exactly that instead of advertising a Dynamic Island the build
 * has no widget extension for.
 */
const IOS_BACKGROUND_PROMPT_BODY =
  "Not available on iOS yet — in-merchant prompts need Apple's DeviceActivity review. Your preference is saved for when it ships.";

const ANDROID_BACKGROUND_PROMPT_BODY =
  "Shows a status notification with Accept while a supported store is open.";

const IOS_BACKGROUND_PROMPT_DISCLOSURE =
  "Background cashback prompts are Android-only today. GoGoCash will ask before turning them on for iOS.";

const ANDROID_BACKGROUND_PROMPT_DISCLOSURE =
  "Optional: enable background cashback notifications in Settings. GoGoCash shows a low-priority status notification while tracking.";

function isIosPlatform(platformOS: string): boolean {
  return platformOS === "ios";
}

/**
 * Onboarding's platform-specific opt-in disclosure.
 */
export function resolveGoGoTrackBackgroundPromptDisclosure(
  platformOS: string,
): string {
  return isIosPlatform(platformOS)
    ? IOS_BACKGROUND_PROMPT_DISCLOSURE
    : ANDROID_BACKGROUND_PROMPT_DISCLOSURE;
}

/**
 * Rows for the tracking-controls screen, per platform.
 *
 * iOS drops "Usage access detection" entirely: UsageStats has no iOS analogue,
 * `createIosAppStateFallbackDetector` reports `hasUsageAccessPermission()` as
 * false forever, and `openUsageAccessSettings()` is a no-op — so the toggle
 * could never do anything but snap back in silence. Web keeps the row: it is a
 * design-parity preview surface and the write itself is a plain server
 * preference there.
 *
 * Pure + platform-injected so it is assertable under the node vitest env,
 * rather than only through a `Platform.OS`-pinned render.
 */
export function resolveGoGoTrackSettingRows(
  platformOS: string,
): readonly GoGoTrackSettingRow[] {
  const isIos = isIosPlatform(platformOS);

  return [
    {
      title: "Show cashback prompt while shopping",
      body: isIos
        ? IOS_BACKGROUND_PROMPT_BODY
        : ANDROID_BACKGROUND_PROMPT_BODY,
      field: "backgroundPromptsEnabled",
    },
    ...(isIos
      ? []
      : ([
          {
            title: "Usage access detection",
            body: "Use foreground app transitions for supported Android merchant sessions.",
            field: "usageStatsEnabled",
          },
        ] as const)),
    {
      title: "PII minimization",
      body: "Redact receipt and screenshot data before upload.",
      field: "screenshotRecoveryEnabled",
    },
  ];
}
