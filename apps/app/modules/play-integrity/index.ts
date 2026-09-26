import { requireOptionalNativeModule } from "expo";

/**
 * One classic Play Integrity request, resolved as data. Integrity failures
 * never reject: `errorCode` is Google's numeric IntegrityErrorCode, and
 * `handle` (when present) lets a later `showDialog` remediate that outcome.
 */
export type PlayIntegrityTokenResult =
  | { ok: true; token: string; handle: string }
  | {
      ok: false;
      errorCode: number;
      remediable: boolean;
      handle: string | null;
    };

export interface PlayIntegrityModule {
  requestToken(
    nonce: string,
    cloudProjectNumber: string | null,
  ): Promise<PlayIntegrityTokenResult>;
  /**
   * Resolves IntegrityDialogResponseCode (0 unavailable, 1 failed,
   * 2 cancelled, 3 successful), or -1 when the handle is unknown or expired,
   * the type code is unsupported, or no Activity is in the foreground. Any
   * call consumes the handle: Play allows one dialog per integrity response.
   */
  showDialog(handle: string, typeCode: number): Promise<number>;
}

/**
 * Resolve the Android-only Play Integrity bridge without making web, iOS, or
 * Expo Go crash at module evaluation time. Callers send no integrity headers
 * when the bridge is not linked into the installed binary.
 */
export function loadPlayIntegrityModule(): PlayIntegrityModule | null {
  return requireOptionalNativeModule<PlayIntegrityModule>("PlayIntegrity");
}
