/**
 * App-open popups — read, and the replace-set write.
 *
 * The write half was deliberately absent until the mobile-mutation decision
 * (2026-08-09) authorised writes from a phone. It is a REPLACE-SET save: the
 * request body is the entire popup set, so anything omitted is deleted rather
 * than left alone. That is why `describePopupSetSave` counts removals — the
 * operator must be told what disappears, because the UI shows what remains.
 *
 * Status derivation is NOT reimplemented here. `getAppOpenPopupUiStatus` lives
 * in `@gogocash/contracts` and is what both the web admin and the public feed
 * already use — a second copy would drift, and the whole value of this screen is
 * agreeing with the other one.
 */
import type {
  AppOpenPopup,
  AppOpenPopupInput,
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

/**
 * PUT the WHOLE set. Anything not in `popups` is deleted, including rows the
 * client never loaded — which is why the screen refuses to save from a stale
 * read (see `describePopupSetSave`).
 */
export async function saveAdminAppOpenPopups(
  client: AdminApiClient,
  popups: readonly AppOpenPopupInput[],
): Promise<AppOpenPopup[]> {
  const body = await client.request<AppOpenPopupSetResponse>(
    ADMIN_APP_OPEN_POPUPS_PATH,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ popups }),
    },
  );
  const saved = (body as { popups?: unknown } | undefined)?.popups;
  return Array.isArray(saved) ? (saved as AppOpenPopup[]) : [];
}

/**
 * The confirmation for a replace-set save.
 *
 * "Save popups" would be true and useless. The removal count is the only part
 * an operator cannot see on screen: the rows that will vanish are, by
 * definition, the ones not in front of them.
 */
export function describePopupSetSave(
  before: readonly AppOpenPopup[],
  after: readonly AppOpenPopupInput[],
): { effect: string; consequences: string[] } {
  const removed = before.length - after.length;
  const effect = `Replace the app-open popup set with ${after.length} popup${
    after.length === 1 ? "" : "s"
  }`;
  const consequences: string[] = [];
  if (removed > 0) {
    consequences.push(
      `Deletes ${removed} popup${removed === 1 ? "" : "s"} that ${
        removed === 1 ? "is" : "are"
      } saved now.`,
    );
  }
  if (after.length === 0) {
    // Distinct from a deletion count: clearing the set is a state, not an edit,
    // and it is the one an operator is most likely to reach by accident.
    consequences.push("No popup will be shown on app open.");
  }
  return { effect, consequences };
}
