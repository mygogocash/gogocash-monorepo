/**
 * The rejection-notes view in the address (#5707 S13).
 *
 * `tab=saved` is Saved notes. Waiting omits `tab`. Anything else, including
 * the word `waiting`, a different case or surrounding spaces, reads as
 * Waiting and is stripped. `partner` is the waiting list's partner control,
 * written exactly as the list's source; All omits it. This page has no Show
 * size, no page number and no open record. Search words are never written.
 */
import { REJECTION_NOTES_PATH, SAVED_NOTES_PATH } from "./rejectionNotesModel";

const TAB_KEY = "tab";
const PARTNER_KEY = "partner";

/** A bad `tab` to drop. An exact `saved`, or no tab, is already right. */
export function notesTabCorrection(
  params: URLSearchParams,
): { tab: null } | Record<string, never> {
  if (!params.has(TAB_KEY)) return {};
  if (params.get(TAB_KEY) === "saved") return {};
  return { tab: null };
}

/** The partner control as a patch. All partners omits the key. */
export function notesPartnerPatch(partner: string): { partner: string | null } {
  return { partner: partner ? partner : null };
}

/** Waiting, keeping the partner the address already names. */
export function waitingNotesHref(partner: string): string {
  if (!partner) return REJECTION_NOTES_PATH;
  return `${REJECTION_NOTES_PATH}?${new URLSearchParams({
    [PARTNER_KEY]: partner,
  }).toString()}`;
}

/** Saved notes. The saved list has no partner filter. */
export function savedNotesHref(): string {
  return SAVED_NOTES_PATH;
}
