/**
 * Pure mapping from platform permission strings to the peek status used before
 * the push primer / OS sheet (#2650). Kept free of expo / DOM imports so node
 * unit tests can assert without native modules.
 */
export type PeekPushPermissionStatus =
  | "granted"
  | "denied"
  | "undetermined"
  | "unsupported"
  | "disabled";

export function mapNativePermissionToPeek(
  status: string,
): Exclude<PeekPushPermissionStatus, "unsupported" | "disabled"> {
  if (status === "granted") return "granted";
  if (status === "denied") return "denied";
  return "undetermined";
}

export function mapWebNotificationPermissionToPeek(
  permission: string | undefined,
): PeekPushPermissionStatus {
  if (permission === "granted") return "granted";
  if (permission === "denied") return "denied";
  if (permission === "default") return "undetermined";
  return "unsupported";
}
