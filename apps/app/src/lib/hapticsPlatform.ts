/**
 * Which haptics engine this runtime has, for `lib/haptics`.
 *
 * Web and node (`tsc`, the unit suite) fallback. Metro resolves
 * `hapticsPlatform.native.ts` on iOS and Android, which reads react-native's
 * Platform. This file must stay free of react-native: `lib/haptics` imports
 * it, and the haptics unit tests run in the node source suite.
 *
 * A document probe is all the web needs (react-native-web runs in a DOM,
 * Hermes has none). A document-less runtime here is the node suite, reported
 * as an unknown native platform so the wrapper keeps its default calls.
 */
export type HapticsPlatform = {
  /** "ios", "android", "web", or "native" when the native platform is unknown. */
  readonly os: string;
  /** The Android API level, or null off Android or when it cannot be read. */
  readonly androidApiLevel: number | null;
};

export function readHapticsPlatform(): HapticsPlatform {
  return {
    androidApiLevel: null,
    os: typeof document === "undefined" ? "native" : "web",
  };
}
