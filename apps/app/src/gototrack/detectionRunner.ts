import type {
  GoGoTrackDetectionRequest,
  GoGoTrackDetectionResponse,
} from "./api";
import type { GoGoTrackDetector } from "./detector";

type DetectionApi = {
  detect(request: GoGoTrackDetectionRequest): Promise<GoGoTrackDetectionResponse>;
};

export type GoGoTrackDetectionEvent = {
  packageName: string;
  response: GoGoTrackDetectionResponse;
};

type DetectionRunnerOptions = {
  api: DetectionApi;
  appVersion?: string;
  cooldownMs?: number;
  detector: GoGoTrackDetector;
  /**
   * #973 — REQUIRED, not optional. The runner must not upload a package it
   * cannot justify: the store privacy contract lists "No raw UsageEvents
   * timeline upload" and "No broad installed-app inventory upload" as explicit
   * non-goals, and the Play restricted-permission declaration is written from
   * that contract. Making this mandatory means a future caller has to make a
   * deliberate decision instead of silently reintroducing broad upload by
   * leaving an optional field unset.
   *
   * The caller owns the source and caching of the allowlist — the merchant
   * catalogue is already fetched for matching, so this costs no extra request.
   */
  isMerchantPackage: (packageName: string) => boolean;
  now?: () => Date;
  onDetection?: (event: GoGoTrackDetectionEvent) => void;
};

type StartResult =
  | { started: true }
  | { reason: "android_unsupported" | "usage_permission_denied"; started: false };

type PollResult =
  | { detected: false; packageName: null; suppressed: false }
  | { detected: false; packageName: string; suppressed: true }
  | { detected: true; packageName: string; suppressed: false };

const defaultCooldownMs = 5 * 60 * 1000;

export function createGoGoTrackDetectionRunner(options: DetectionRunnerOptions) {
  const now = options.now ?? (() => new Date());
  const cooldownMs = options.cooldownMs ?? defaultCooldownMs;
  const lastDetectionByPackage = new Map<string, number>();
  let running = false;

  return {
    async start(): Promise<StartResult> {
      if (!options.detector.isAndroidSupported()) {
        return { reason: "android_unsupported", started: false };
      }

      const hasUsageAccess = await options.detector.hasUsageAccessPermission();
      if (!hasUsageAccess) {
        return { reason: "usage_permission_denied", started: false };
      }

      await options.detector.startDetection();
      running = true;

      return { started: true };
    },

    async stop(): Promise<void> {
      running = false;
      await options.detector.stopDetection();
    },

    async pollForegroundPackage(): Promise<PollResult> {
      if (!running) {
        return { detected: false, packageName: null, suppressed: false };
      }

      const packageName = await options.detector.getCurrentForegroundPackage();
      if (!packageName) {
        return { detected: false, packageName: null, suppressed: false };
      }

      // #973 — drop anything that is not a known merchant BEFORE the cooldown
      // bookkeeping. Ordering matters twice over: the package never leaves the
      // device, and a stream of unrelated apps cannot occupy cooldown slots and
      // delay a real merchant's next legitimate detection.
      if (!options.isMerchantPackage(packageName)) {
        return { detected: false, packageName, suppressed: true };
      }

      const observedAt = now();
      const observedAtMs = observedAt.getTime();
      const lastDetectionAt = lastDetectionByPackage.get(packageName);
      if (
        lastDetectionAt !== undefined &&
        observedAtMs - lastDetectionAt < cooldownMs
      ) {
        return { detected: false, packageName, suppressed: true };
      }

      lastDetectionByPackage.set(packageName, observedAtMs);
      try {
        const response = await options.api.detect({
          appVersion: options.appVersion,
          method: "android_package",
          observedAt: observedAt.toISOString(),
          packageName,
          platform: "android",
        });
        options.onDetection?.({ packageName, response });
        return { detected: true, packageName, suppressed: false };
      } catch (error) {
        lastDetectionByPackage.delete(packageName);
        throw error;
      }
    },
  };
}
