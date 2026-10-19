import { NativeModules, Platform } from "react-native";

import type { FacebookDeferredInitializerModule } from "../../modules/facebook-deferred-initializer";

type NativeModuleLoader = () => FacebookDeferredInitializerModule | null;

/** react-native-fbsdk-next's iOS modules (FBSettings.initializeSDK, FBLoginManager.logOut). */
type IosFacebookSdkModules = {
  FBLoginManager?: { logOut?: () => void };
  FBSettings?: { initializeSDK?: () => void };
};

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

function iosFacebookSdk(): IosFacebookSdkModules {
  return NativeModules as unknown as IosFacebookSdkModules;
}

/**
 * Start Meta's SDK on demand. The caller owns the legal-consent gate.
 *
 * Android runs the dedicated bridge's sdkInitialize + fullyInitialize phases.
 * iOS calls FBSDKApplicationDelegate.initializeSDK; the package's launch-time
 * AppDelegate hook is neutralised at prebuild (plugins/withFacebookIosDeferredInit.js),
 * so this call is the only start. Every other platform or binary is refused.
 */
export async function initializeNativeFacebookSdk(
  loadNativeModule: NativeModuleLoader = loadDefaultNativeModule,
): Promise<void> {
  if (Platform.OS === "ios") {
    const initializeSDK = iosFacebookSdk().FBSettings?.initializeSDK;
    if (typeof initializeSDK !== "function") {
      throw new Error(NATIVE_FACEBOOK_INITIALIZER_UNAVAILABLE_MESSAGE);
    }
    initializeSDK();
    return;
  }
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
  if (Platform.OS === "ios") {
    // FBSDKLoginManager.logOut is synchronous on iOS: it clears the current
    // access and authentication tokens and the profile before returning.
    const logOut = iosFacebookSdk().FBLoginManager?.logOut;
    if (typeof logOut !== "function") {
      throw new Error(NATIVE_FACEBOOK_INITIALIZER_UNAVAILABLE_MESSAGE);
    }
    logOut();
    return;
  }
  if (Platform.OS !== "android") {
    throw new Error(NATIVE_FACEBOOK_INITIALIZER_UNAVAILABLE_MESSAGE);
  }

  const nativeModule = loadNativeModule();
  if (!nativeModule) {
    throw new Error(NATIVE_FACEBOOK_INITIALIZER_UNAVAILABLE_MESSAGE);
  }

  await nativeModule.logout();
}
