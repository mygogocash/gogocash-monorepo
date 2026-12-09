import { Linking } from "react-native";

import { safeHttpUrl } from "@mobile/api/safeHttpUrl";

/**
 * Open a validated http(s) URL outside the current surface: a browser tab on
 * web, the system browser (or owning app, e.g. LINE) on native. Shared across
 * customer surfaces so external links enforce one scheme allowlist and one
 * safe exit path.
 */
export function openExternalUrl(url: string): boolean {
  const safe = safeHttpUrl(url);
  if (!safe) return false;
  if (typeof window !== "undefined" && typeof window.open === "function") {
    window.open(safe, "_blank", "noopener,noreferrer");
    return true;
  }
  void Linking.openURL(safe).catch(() => undefined);
  return true;
}
