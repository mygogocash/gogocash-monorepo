/**
 * Options accepted by Hermes `enablePromiseRejectionTracker` and by the
 * `promise/setimmediate/rejection-tracking` `enable` it mirrors.
 */
export type RejectionTrackingOptions = {
  allRejections?: boolean;
  onUnhandled?: (id: number, rejection: unknown) => void;
  onHandled?: (id: number) => void;
};

/**
 * React Native's own rejection tracker: in development it turns an unhandled
 * rejection into a LogBox warning. Enabling a tracker replaces the previous
 * one, so the observability tracker calls these to keep that warning.
 *
 * React Native installs them only in development (`polyfillPromise.js`), so a
 * release build returns undefined and there is nothing to preserve.
 */
export function getDefaultRejectionTrackingOptions():
  | RejectionTrackingOptions
  | undefined {
  if (!__DEV__) {
    return undefined;
  }
  try {
    // A deep import with no published types; Metro resolves it through the
    // `./Libraries/*` export of react-native.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rnOptions = require("react-native/Libraries/promiseRejectionTrackingOptions") as {
      default?: RejectionTrackingOptions;
    };
    return rnOptions.default;
  } catch {
    return undefined;
  }
}
