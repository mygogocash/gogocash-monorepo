import { Linking } from "react-native";

/**
 * Open a URL outside the current surface: a browser tab on web, the system
 * browser (or owning app, e.g. LINE) on native. Shared by the Contact Support
 * card and the Learn Center viewer's escape hatch so the app keeps exactly one
 * way out.
 */
export function openExternalUrl(url: string) {
  if (typeof window !== "undefined" && typeof window.open === "function") {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  void Linking.openURL(url);
}
