/**
 * The Membership members list in the address (#5707 S13, 1B).
 *
 * The route is `/membership`. Status is one of three fixed words. Show writes
 * `size` only for 10 or 50. `page` and the open member's id (`open`) belong to
 * `useAddressView`, which the founder allowed on 28 Nov 2026. A search (a name
 * or an email) stays in the page: the list shows usernames. No `open` key is
 * named here, so a filter change never closes the panel.
 */
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "../ui/Pager";

import { parseMemberStatus, type MemberStatusFilter } from "./membershipModel";

const STATUS_KEY = "status";
const SIZE_KEY = "size";

/** The status word in the address. Anything else reads as any status. */
export function parseMembersStatus(
  params: URLSearchParams,
): MemberStatusFilter {
  return parseMemberStatus(params.get(STATUS_KEY) ?? "");
}

/** `size` written exactly as 10, 25 or 50. Anything else, or none, reads as 25. */
export function parseMembersPageSize(params: URLSearchParams): number {
  const raw = params.get(SIZE_KEY);
  return (
    PAGE_SIZE_OPTIONS.find((size) => String(size) === raw) ?? DEFAULT_PAGE_SIZE
  );
}

/** The `size` to write: none for 25 or a size Show does not offer. */
function membersPageSizeParam(size: number): number | null {
  return size !== DEFAULT_PAGE_SIZE &&
    (PAGE_SIZE_OPTIONS as readonly number[]).includes(size)
    ? size
    : null;
}

/** A status change as a patch. Any status omits `status`. The page goes back to 1. */
export function membersStatusPatch(status: MemberStatusFilter): {
  status: MemberStatusFilter | null;
  page: null;
} {
  return { status: status === "" ? null : status, page: null };
}

/** A page change as a patch. Page 1 is omitted. */
export function membersPagePatch(page: number): { page: number | null } {
  return { page: page > 1 ? page : null };
}

/** A Show change as a patch. 25 is omitted, and the page goes back to 1. */
export function membersSizePatch(size: number): {
  size: number | null;
  page: null;
} {
  return { size: membersPageSizeParam(size), page: null };
}

/**
 * A rewrite when `status` or `size` is present and not a value this page
 * would write. A missing key, and every other key, is left alone.
 */
export function membersViewCorrection(
  params: URLSearchParams,
): Record<string, null> {
  const patch: Record<string, null> = {};
  if (params.has(STATUS_KEY)) {
    const status = parseMembersStatus(params);
    if (status === "" || params.get(STATUS_KEY) !== status) {
      patch[STATUS_KEY] = null;
    }
  }
  if (params.has(SIZE_KEY)) {
    const raw = params.get(SIZE_KEY);
    const written = membersPageSizeParam(parseMembersPageSize(params));
    if (written === null || String(written) !== raw) patch[SIZE_KEY] = null;
  }
  return patch;
}
