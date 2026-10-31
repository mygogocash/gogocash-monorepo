"use client";

import { useFramePagePlace } from "../frame/pageCrumbs";
import ErrorState from "./ErrorState";

/** The page's own route, which no menu item holds. */
const OUTSIDE_THE_MENU = "/error-404";

/**
 * Page 82, board 2A · Page not found (#4334), in place of the TailAdmin
 * template 404. It lives outside the menu whatever the address, so the frame
 * shows the rail only rather than the section an unknown address happens to
 * sit under (`/withdraw/…` would otherwise open Money).
 */
export default function NotFoundPage() {
  useFramePagePlace(OUTSIDE_THE_MENU);
  return (
    <ErrorState
      icon="search"
      title="Page not found"
      lines={["The address may be wrong, or the page may have moved."]}
    />
  );
}
