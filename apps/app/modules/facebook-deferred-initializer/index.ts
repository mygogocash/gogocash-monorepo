import { requireOptionalNativeModule } from "expo";

export interface FacebookDeferredInitializerModule {
  initialize(): Promise<void>;
  logout(): Promise<void>;
}

/**
 * Resolve the Android-only native bridge without making web, iOS, or Expo Go
 * crash at module evaluation time. Callers fail closed when the bridge is not
 * linked into the installed binary.
 */
export function loadFacebookDeferredInitializerModule(): FacebookDeferredInitializerModule | null {
  return requireOptionalNativeModule<FacebookDeferredInitializerModule>(
    "FacebookDeferredInitializer",
  );
}
