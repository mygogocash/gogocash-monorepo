type VerboseConsole = Pick<Console, "debug" | "info" | "log">;

const noop = () => undefined;

/**
 * Release builds drop `console.log`, `console.info` and `console.debug` so
 * verbose output from app or library code never reaches the device log
 * (logcat on Android). `console.warn` and `console.error` are kept for real
 * failures. Development builds (`__DEV__`) keep the full console.
 *
 * Called from `initObservability()` at app start.
 */
export function silenceVerboseConsoleInProduction(
  isDev: boolean = typeof __DEV__ === "undefined" ? false : __DEV__,
  target: VerboseConsole = console,
): void {
  if (isDev) return;
  target.log = noop;
  target.info = noop;
  target.debug = noop;
}
