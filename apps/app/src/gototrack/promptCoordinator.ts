import type {
  GoGoTrackActivationRequest,
  GoGoTrackActivationResponse,
} from "./api";
import {
  resolveGoGoTrackActivationKey,
  runExclusiveGoGoTrackActivation,
} from "./activationMutex";
import {
  trackGoGoTrackActivationCompleted,
  trackGoGoTrackActivationStarted,
  trackGoGoTrackDeeplinkOpened,
  trackGoGoTrackPromptAccepted,
  trackGoGoTrackPromptShown,
} from "./telemetry";

export type GoGoTrackPromptPayload = {
  packageName?: string;
  detectionEventId?: string;
  merchantId: string;
  merchantName?: string;
  offerId: number;
  networkMerchantId: number;
};

export type GoGoTrackPromptCoordinatorState = {
  nativePromptActive: boolean;
  activePayload: GoGoTrackPromptPayload | null;
};

type PromptCoordinatorApi = {
  activate(
    request: GoGoTrackActivationRequest,
  ): Promise<GoGoTrackActivationResponse>;
};

export type GoGoTrackPromptCoordinatorOptions = {
  api: PromptCoordinatorApi;
  cooldownMs?: number;
  now?: () => Date;
  onChange?: () => void;
  openUrl?: (url: string) => void | Promise<void>;
};

// F8 — coordinator returns a discriminated result so callers (banner CTA,
// telemetry, retry logic) can tell "we skipped this prompt" apart from "the
// mint failed" apart from "the mint succeeded." The pre-F8 shape was
// `{ deeplink } | null`, and callers had no way to react to a real failure
// vs. a benign skip without inspecting console errors.
export type GoGoTrackPromptActivationResult =
  | {
      status: "ok";
      deeplink: string;
      activationEventId: string;
    }
  | {
      status: "skipped";
      reason:
        | "dismissed"
        | "not-shown"
        | "other-prompt-active"
        | "mutex-conflict";
    }
  | {
      status: "failed";
      error: unknown;
    };

const defaultCooldownMs = 5 * 60 * 1000;

// F2 — cooldown / suppression key is `packageName:merchantId`. Keying on
// `detectionEventId` (the pre-fix shape) made every new match a new key,
// so the 5-minute cooldown was silently a no-op — one merchant could
// re-prompt as fast as the detector produced events. The merchant is the
// natural de-dupe unit: two matches for Shopee inside the cooldown window
// should count as one prompt.
function promptKey(payload: GoGoTrackPromptPayload): string {
  return `${payload.packageName ?? "unknown"}:${payload.merchantId}`;
}

/**
 * Shared orchestrator for Android notification / iOS Live Activity activation
 * prompts. Dedupes matches, enforces cooldown, and reuses the same activate →
 * deeplink path as the hub banner (with `gototrack_background_prompt` source).
 */
export function createGoGoTrackPromptCoordinator(
  options: GoGoTrackPromptCoordinatorOptions,
) {
  const now = options.now ?? (() => new Date());
  const cooldownMs = options.cooldownMs ?? defaultCooldownMs;
  const lastPromptAtByKey = new Map<string, number>();
  const dismissedPromptKeys = new Set<string>();
  const listeners = new Set<() => void>();
  let activePromptKey: string | null = null;
  let activePayload: GoGoTrackPromptPayload | null = null;

  const emitChange = () => {
    options.onChange?.();
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    getState(): GoGoTrackPromptCoordinatorState {
      return {
        nativePromptActive: activePromptKey != null,
        activePayload,
      };
    },

    shouldSuppressBanner(_matchKey: string | null): boolean {
      return activePromptKey != null;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    showNativePrompt(payload: GoGoTrackPromptPayload): boolean {
      const key = promptKey(payload);
      const observedAt = now().getTime();
      const lastAt = lastPromptAtByKey.get(key);
      if (lastAt !== undefined && observedAt - lastAt < cooldownMs) {
        return false;
      }

      lastPromptAtByKey.set(key, observedAt);
      dismissedPromptKeys.delete(key);
      activePromptKey = key;
      activePayload = payload;
      // Phase B telemetry — cooldown-suppressed prompts do NOT emit; only
      // real user-visible native prompts count as shown.
      trackGoGoTrackPromptShown({
        merchantId: payload.merchantId,
        triggerSource: "background",
      });
      emitChange();
      return true;
    },

    dismissFromNative(payload?: GoGoTrackPromptPayload): void {
      if (payload != null) {
        const key = promptKey(payload);
        if (activePromptKey != null && activePromptKey !== key) {
          return;
        }
        dismissedPromptKeys.add(key);
      }
      activePromptKey = null;
      activePayload = null;
      emitChange();
    },

    async activateFromNative(
      payload: GoGoTrackPromptPayload,
    ): Promise<GoGoTrackPromptActivationResult> {
      const key = promptKey(payload);
      if (activePromptKey != null && activePromptKey !== key) {
        return { status: "skipped", reason: "other-prompt-active" };
      }
      if (activePromptKey == null) {
        if (dismissedPromptKeys.has(key)) {
          return { status: "skipped", reason: "dismissed" };
        }
        if (!lastPromptAtByKey.has(key)) {
          return { status: "skipped", reason: "not-shown" };
        }
      }

      const mutexResult = await runExclusiveGoGoTrackActivation(
        resolveGoGoTrackActivationKey({
          detectionEventId: payload.detectionEventId,
          merchantId: payload.merchantId,
          offerId: payload.offerId,
          networkMerchantId: payload.networkMerchantId,
        }),
        async (): Promise<GoGoTrackPromptActivationResult> => {
          try {
            const result = await options.api.activate({
              detectionEventId: payload.detectionEventId,
              merchantId: payload.merchantId,
              offerId: payload.offerId,
              networkMerchantId: payload.networkMerchantId,
              source: "gototrack_background_prompt",
            });
            activePromptKey = null;
            activePayload = null;
            dismissedPromptKeys.delete(key);
            emitChange();
            // Phase B telemetry — prompt-accepted lives BEFORE the openUrl
            // await so we still count "user said yes" even if the deeplink
            // hand-off later fails. deeplink-opened fires only after the
            // openUrl handler resolves (or immediately when it's synchronous)
            // so a native intent failure does not inflate the funnel.
            trackGoGoTrackPromptAccepted({ merchantId: payload.merchantId });
            trackGoGoTrackActivationStarted({
              merchantId: payload.merchantId,
              merchantName: payload.merchantName,
            });
            // Survey trigger must fire while the user is still in-app, before
            // the merchant deeplink replaces the GoGoTrack surface.
            trackGoGoTrackActivationCompleted({
              merchantId: payload.merchantId,
              activationEventId: result.activationEventId,
              offerId: payload.offerId,
              networkMerchantId: payload.networkMerchantId,
              source: "gototrack_background_prompt",
              merchantName: payload.merchantName,
            });
            await options.openUrl?.(result.deeplink);
            trackGoGoTrackDeeplinkOpened({
              merchantId: payload.merchantId,
              activationEventId: result.activationEventId,
              merchantName: payload.merchantName,
            });
            return {
              status: "ok",
              deeplink: result.deeplink,
              activationEventId: result.activationEventId,
            };
          } catch (error) {
            // F8 — mint failures now surface as a discriminated `failed`
            // instead of `null`. Clearing the active prompt still runs so
            // the user can retry from the banner CTA without the native
            // prompt sticking around.
            activePromptKey = null;
            activePayload = null;
            emitChange();
            return { status: "failed", error };
          }
        },
      );

      // runExclusiveGoGoTrackActivation returns null when a second caller
      // races the same activation key — treat that as a benign skip
      // rather than a failure. The winner has already opened the deeplink.
      return mutexResult ?? { status: "skipped", reason: "mutex-conflict" };
    },
  };
}

export type GoGoTrackPromptCoordinator = ReturnType<
  typeof createGoGoTrackPromptCoordinator
>;
