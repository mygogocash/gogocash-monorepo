import {
  resolveMobileSessionAccountScope,
} from "@mobile/auth/session";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";

import { parseGoGoTrackActivateDeepLink } from "./promptDeepLink";
import { bindDefaultLiveActivityLoader } from "./promptLiveActivityBridge";
import type { GoGoTrackPromptPayload } from "./promptCoordinator";
import {
  configureGoGoTrackPromptCoordinator,
  getGoGoTrackPromptCoordinator,
  getGoGoTrackPromptCoordinatorAccountScope,
  syncGoGoTrackPromptCoordinatorAccountScope,
} from "./promptCoordinatorInstance";

type PromptBridgeApi = Parameters<
  typeof configureGoGoTrackPromptCoordinator
>[0];

/**
 * Wires the shared prompt coordinator once per authenticated GoGoTrack session.
 * Native modules and deep links call into this bridge instead of duplicating
 * activate/deeplink logic.
 */
export function ensureGoGoTrackPromptCoordinator(
  api: PromptBridgeApi,
  accountScope?: string,
): NonNullable<ReturnType<typeof getGoGoTrackPromptCoordinator>> {
  bindDefaultLiveActivityLoader();
  if (accountScope !== undefined) {
    syncGoGoTrackPromptCoordinatorAccountScope(accountScope);
  }
  const existing = getGoGoTrackPromptCoordinator();
  if (
    existing &&
    (accountScope === undefined ||
      getGoGoTrackPromptCoordinatorAccountScope() === accountScope)
  ) {
    return existing;
  }
  return configureGoGoTrackPromptCoordinator(api, accountScope);
}

export async function handleGoGoTrackPromptDeepLink(
  url: string,
): Promise<boolean> {
  const payload = parseGoGoTrackActivateDeepLink(url);
  if (!payload) {
    return false;
  }

  let coordinator = getGoGoTrackPromptCoordinator();
  if (!coordinator) {
    return false;
  }

  // A deeplink can arrive before React effects process a logout/account-switch
  // notification. Validate the singleton's owner against the authoritative
  // store before exposing its payload or minting a cashback deeplink.
  const coordinatorScope = getGoGoTrackPromptCoordinatorAccountScope();
  if (coordinatorScope) {
    try {
      const sessionStore = await getSharedSessionStore();
      const session = sessionStore ? await sessionStore.getSession() : null;
      const currentScope = resolveMobileSessionAccountScope(session);
      if (currentScope !== coordinatorScope) {
        syncGoGoTrackPromptCoordinatorAccountScope(currentScope);
        return false;
      }
    } catch {
      syncGoGoTrackPromptCoordinatorAccountScope(null);
      return false;
    }
    coordinator = getGoGoTrackPromptCoordinator();
    if (!coordinator) {
      return false;
    }
  }

  coordinator.showNativePrompt(payload);
  await coordinator.activateFromNative(payload);
  return true;
}

export function merchantMatchToPromptPayload(input: {
  packageName: string;
  detectionEventId?: string;
  merchantId: string;
  merchantName?: string;
  offerId: number;
  networkMerchantId: number;
}): GoGoTrackPromptPayload {
  return {
    packageName: input.packageName,
    detectionEventId: input.detectionEventId,
    merchantId: input.merchantId,
    merchantName: input.merchantName,
    offerId: input.offerId,
    networkMerchantId: input.networkMerchantId,
  };
}

/**
 * #2379 — clears the native activation prompt (Android notification 7102).
 * Accept/body taps now open /gototrack/activate directly, and action taps
 * don't auto-cancel, so the route calls this on arrival — otherwise a served
 * prompt lingers after doing its job. Dynamic import keeps the native module
 * (and expo-modules-core) out of the web bundle path; safe no-op everywhere
 * the detector is unsupported.
 */
export async function dismissGoGoTrackNativePrompt(): Promise<void> {
  try {
    const { gototrackDetector } = await import("./detectorInstance");
    await gototrackDetector.dismissPromptNotification?.();
  } catch {
    // Unsupported platform or missing bridge — nothing to dismiss.
  }
}
