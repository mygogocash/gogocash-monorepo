import type { RejectionTrackingOptions } from "./rejectionTrackingDefaults";

export type { RejectionTrackingOptions } from "./rejectionTrackingDefaults";

/**
 * Web has no React Native rejection tracker to preserve, and the native deep
 * import must not reach the web bundle.
 */
export function getDefaultRejectionTrackingOptions():
  | RejectionTrackingOptions
  | undefined {
  return undefined;
}
