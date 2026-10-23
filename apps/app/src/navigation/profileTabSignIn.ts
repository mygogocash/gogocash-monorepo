import { Platform } from "react-native";

import { isDesignMixOn } from "@mobile/design/designMix";

/**
 * New sign-in design (owner, 2026-10-19: "the tab menu should also show when i
 * click profile menu"): in the app, a signed-out member signs in inside the
 * Profile tab, so the dock stays. The root-stack /login sits outside (tabs),
 * where there is none. The Wallet tab does the same (owner, 2026-10-23).
 *
 * Native only. On the web (desktop, mobile web, the LINE mini app) /profile
 * keeps redirecting to /login: the sign-in screen mounts its own desktop
 * header, and inside /profile the route chrome would stack a second one.
 */
export function profileTabSignsInInPlace(): boolean {
  return Platform.OS !== "web" && isDesignMixOn("guideSignIn");
}
