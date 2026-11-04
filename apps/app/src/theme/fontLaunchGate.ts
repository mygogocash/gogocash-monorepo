/**
 * Whether the runtime font load (`useFonts(gogoCashRuntimeFonts)`) still holds
 * the launch screen. Pure so the platform rule is a table row, not a device run.
 *
 * Native must wait: a family that is not registered yet draws the system face.
 *
 * Web never waits. Its brand faces come from the Google Fonts stylesheet in
 * `public/index.html` (`display=swap`), so the runtime registrations add
 * nothing first paint needs. And expo-font 58 waits on `document.fonts.load()`
 * per family, which WebKit never settles for any family but the last injected
 * (each appended @font-face rebuilds the sheet's faces and orphans the earlier
 * promises), so every Safari and iOS visit sat on the launch skeleton until the
 * loader's 12 s timeout. SDK 57's loader skipped the wait on Safari entirely.
 */
export function areLaunchFontsReady(input: {
  /** `Platform.OS`. */
  platform: string;
  /** `useFonts` loaded flag. */
  loaded: boolean;
  /** `useFonts` error; a failed load must not hold the launch forever. */
  error: Error | null;
}): boolean {
  if (input.platform === "web") return true;
  return input.loaded || Boolean(input.error);
}
