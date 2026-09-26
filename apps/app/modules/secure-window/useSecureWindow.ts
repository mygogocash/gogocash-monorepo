import { useFocusEffect } from "expo-router";
import { useCallback, useContext, useEffect, useRef } from "react";
import { Platform } from "react-native";

import { ToastContext } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";
import { captureHandledException } from "@mobile/observability/client";

import type { SecureWindowModule } from "./index";
import { secureWindowController, type SecureWindowCall } from "./secureWindowFocus";

function loadDefaultModule(): SecureWindowModule | null {
  // Keep Expo's native registry out of web/iOS/test module evaluation. Metro
  // still sees the literal require and bundles this Android-only lookup.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nativeModule = require("./index") as {
    loadSecureWindowModule(): SecureWindowModule | null;
  };
  return nativeModule.loadSecureWindowModule();
}

function reportFailure(error: unknown, call: SecureWindowCall): void {
  captureHandledException(error, { surface: "useSecureWindow", call });
}

function useSecureWindowOnAndroid(): void {
  // Read without useToast() so a screen mounted outside the toast host keeps
  // its protection and simply goes without the explanation.
  const toast = useContext(ToastContext);
  const tc = useCopy();
  const explainObscuredTouch = useRef<() => void>(() => undefined);
  useEffect(() => {
    explainObscuredTouch.current = () =>
      // The member cannot tap anything while the overlay is up, so the error
      // dwell (long enough to read) matters more than tap-to-dismiss.
      toast?.show(tc("Turn off screen filter or overlay apps to continue."), {
        variant: "error",
      });
  }, [toast, tc]);

  useFocusEffect(
    useCallback(
      () =>
        secureWindowController.engage({
          platformOS: "android",
          loadModule: loadDefaultModule,
          reportFailure,
          // Through the ref, so a locale change never re-runs the focus
          // effect (which would disable and re-enable the window).
          onObscuredTouch: () => explainObscuredTouch.current(),
        }),
      [],
    ),
  );
}

function useNoSecureWindow(): void {}

export function resolveSecureWindowHook(platformOS: string): () => void {
  return platformOS === "android" ? useSecureWindowOnAndroid : useNoSecureWindow;
}

/**
 * Protects the Android window while the calling screen is focused: obscured
 * touches are dropped, non-system overlays are hidden (API 31+), and only
 * accessibility tools can read the screen (API 34+). Restored on blur. No-op on
 * iOS, web, and binaries without the secure-window module.
 *
 * A dropped touch is explained with a localized toast (at most once per 3 s),
 * because on Android 7-11 a screen-filter app makes every tap fail silently.
 *
 * Platform.OS is fixed for a JS runtime, so every render takes the same branch
 * and calls the same hooks. It is read per call rather than at module
 * evaluation so importing a screen never touches Platform.
 */
export function useSecureWindow(): void {
  resolveSecureWindowHook(Platform.OS)();
}
