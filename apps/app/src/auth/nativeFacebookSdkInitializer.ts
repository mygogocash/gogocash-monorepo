import { Platform } from "react-native";

import type { FacebookDeferredInitializerModule } from "../../modules/facebook-deferred-initializer";

type NativeModuleLoader = () => FacebookDeferredInitializerModule | null;

const NATIVE_FACEBOOK_INITIALIZER_UNAVAILABLE_MESSAGE =
  "Native Facebook deferred initializer is unavailable on this build.";

function loadDefaultNativeModule(): FacebookDeferredInitializerModule | null {
  // Keep Expo's native registry out of web/iOS/test module evaluation. Metro
  // still sees the literal require and bundles this Android-only lookup.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nativeModule =
    require("../../modules/facebook-deferred-initializer") as {
      loadFacebookDeferredInitializerModule(): FacebookDeferredInitializerModule | null;
    };
  return nativeModule.loadFacebookDeferredInitializerModule();
}

/**
 * Run Meta's Android sdkInitialize + fullyInitialize phases on demand. The
 * caller owns the legal-consent gate and this function refuses every platform
 * or binary that does not provide the dedicated native bridge.
 */
export async function initializeNativeFacebookSdk(
  loadNativeModule: NativeModuleLoader = loadDefaultNativeModule,
): Promise<void> {
  if (Platform.OS !== "android") {
    throw new Error(NATIVE_FACEBOOK_INITIALIZER_UNAVAILABLE_MESSAGE);
  }

  const nativeModule = loadNativeModule();
  if (!nativeModule) {
    throw new Error(NATIVE_FACEBOOK_INITIALIZER_UNAVAILABLE_MESSAGE);
  }

  await nativeModule.initialize();
}

/** Await Meta's native logout before callers clear durable cleanup intent. */
export async function logoutNativeFacebookSdk(
  loadNativeModule: NativeModuleLoader = loadDefaultNativeModule,
): Promise<void> {
  if (Platform.OS !== "android") {
    throw new Error(NATIVE_FACEBOOK_INITIALIZER_UNAVAILABLE_MESSAGE);
  }

  const nativeModule = loadNativeModule();
  if (!nativeModule) {
    throw new Error(NATIVE_FACEBOOK_INITIALIZER_UNAVAILABLE_MESSAGE);
  }

  await nativeModule.logout();
}
