import { useEffect, useRef } from "react";
import { Redirect, router, useLocalSearchParams } from "expo-router";

import { getGoGoTrackMode } from "@mobile/config/featureFlags";
import {
  dismissGoGoTrackNativePrompt,
  ensureGoGoTrackPromptCoordinator,
  merchantMatchToPromptPayload,
} from "@mobile/gototrack/promptBridge";
import { useGoGoTrackApi } from "@mobile/gototrack/useGoGoTrackApi";

/**
 * Deep-link entry for native Accept actions:
 * gogocash://gototrack/activate?merchantId=…&offerId=…
 */
export default function GoGoTrackActivateRoute() {
  const api = useGoGoTrackApi();
  const params = useLocalSearchParams<{
    merchantId?: string;
    offerId?: string;
    networkMerchantId?: string;
    detectionEventId?: string;
    packageName?: string;
    merchantName?: string;
  }>();
  const startedRef = useRef(false);
  // Every other gototrack route renders CustomerGoGoTrackScreen and inherits its
  // rollout guard; this one does not, so it was reachable by deeplink even where
  // the surface is hidden. Read once so the effect below cannot activate against
  // a flag the render path already rejected.
  const capability = getGoGoTrackMode();
  const automaticDetectionEnabled = capability === "automatic";

  useEffect(() => {
    // #2379 — the native prompt that deeplinked here stays posted (action
    // taps don't auto-cancel), so dismiss it on arrival — even when the
    // rollout guard below bounces a stale prompt elsewhere.
    void dismissGoGoTrackNativePrompt();
    if (!automaticDetectionEnabled || !api?.activate || startedRef.current) {
      return;
    }

    const merchantId = params.merchantId;
    const offerId = Number(params.offerId);
    const networkMerchantId = Number(params.networkMerchantId);
    if (
      !merchantId ||
      !Number.isFinite(offerId) ||
      !Number.isFinite(networkMerchantId)
    ) {
      router.replace("/gototrack");
      return;
    }

    startedRef.current = true;
    const coordinator = ensureGoGoTrackPromptCoordinator({
      activate: api.activate,
    });
    const payload = merchantMatchToPromptPayload({
      packageName: params.packageName ?? "unknown",
      detectionEventId: params.detectionEventId,
      merchantId,
      merchantName: params.merchantName,
      offerId,
      networkMerchantId,
    });

    coordinator.showNativePrompt(payload);
    void coordinator.activateFromNative(payload).finally(() => {
      router.replace("/gototrack");
    });
  }, [api, automaticDetectionEnabled, params]);

  // Guard sits below the hooks so hook order stays unconditional (same shape as
  // CustomerGoGoTrackScreen). Bounce to the profile hub rather than rendering an
  // inert screen, so a stale native notification cannot strand the customer.
  if (!automaticDetectionEnabled) {
    return (
      <Redirect href={capability === "catalog" ? "/gototrack" : "/profile"} />
    );
  }

  return null;
}
