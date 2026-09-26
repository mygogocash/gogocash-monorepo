import { useFocusEffect } from "expo-router";
import { useCallback } from "react";
import { Platform } from "react-native";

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
  useFocusEffect(
    useCallback(
      () =>
        secureWindowController.engage({
          platformOS: "android",
          loadModule: loadDefaultModule,
          reportFailure,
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
 * Platform.OS is fixed for a JS runtime, so every render takes the same branch
 * and calls the same hooks. It is read per call rather than at module
 * evaluation so importing a screen never touches Platform.
 */
export function useSecureWindow(): void {
  resolveSecureWindowHook(Platform.OS)();
}
