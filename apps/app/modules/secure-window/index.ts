import { requireOptionalNativeModule } from "expo";

/**
 * Android window protections for screens that move money or take one-time
 * codes. Screens use `useSecureWindow()` (./useSecureWindow), never this
 * bridge directly.
 */
export interface SecureWindowModule {
  /**
   * Drop touches while another app's window covers this one, hide non-system
   * overlays (API 31+), and limit the window's views to accessibility tools
   * (API 34+). Resolves without effect when no Activity is in the foreground.
   */
  enable(): Promise<void>;
  /** Restore the window that `enable()` changed. */
  disable(): Promise<void>;
}

/**
 * Resolve the Android-only bridge without making web, iOS, or Expo Go crash at
 * module evaluation time. A binary built before this module shipped returns
 * null, and the hook does nothing.
 */
export function loadSecureWindowModule(): SecureWindowModule | null {
  return requireOptionalNativeModule<SecureWindowModule>("SecureWindow");
}
