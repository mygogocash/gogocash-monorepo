/**
 * App-open popup status — READ ONLY.
 *
 * Mirrors `apps/admin/src/lib/appOpenPopupApi.ts`'s read half and deliberately
 * not its write half: `saveAdminAppOpenPopups` is a replace-set save, and a
 * replace-set write from a phone is exactly the shape the mobile-mutation
 * decision exists to gate.
 *
 * Status derivation is NOT reimplemented here. `getAppOpenPopupUiStatus` lives
 * in `@gogocash/contracts` and is what both the web admin and the public feed
 * already use — a second copy would drift, and the whole value of this screen is
 * agreeing with the other one.
 */
import type {
  AppOpenPopup,
  AppOpenPopupSetResponse,
} from "@gogocash/contracts";

import type { AdminApiClient } from "./client";

export const ADMIN_APP_OPEN_POPUPS_PATH = "/admin/app-open-popups";

/** The WHOLE admin set — including disabled and expired popups. */
export async function fetchAdminAppOpenPopups(
  client: AdminApiClient,
): Promise<AppOpenPopup[]> {
  const body = await client.request<AppOpenPopupSetResponse>(
    ADMIN_APP_OPEN_POPUPS_PATH,
  );
  // The envelope is { popups }, not { data } — this endpoint predates the
  // list conventions the other admin routes follow.
  const popups = (body as { popups?: unknown } | undefined)?.popups;
  return Array.isArray(popups) ? (popups as AppOpenPopup[]) : [];
}
