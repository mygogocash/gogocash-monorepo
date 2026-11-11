/**
 * Invite claims in the address (#5707 S13).
 *
 * `tab=approved` and `tab=rejected` are the two other lists. Waiting omits
 * `tab`. `size` is Show (10 or 50; 25 is never written). `page` and `open`
 * belong to `useAddressView`. A claim id is 24 hex characters, exact: no
 * trim and no other token. This page has no search box.
 */
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "../ui/Pager";
import type { ClaimTab } from "./inviteClaimsModel";

const TAB_KEY = "tab";
const SIZE_KEY = "size";
const OPEN_KEY = "open";

/** Mongo ids only. The hook's wider id shape is not a claim. */
const CLAIM_ID = /^[0-9a-f]{24}$/i;

/** `approved` or `rejected` exactly. Anything else, including `pending`, is Waiting. */
export function parseInviteTab(params: URLSearchParams): ClaimTab {
  const raw = params.get(TAB_KEY);
  return raw === "approved" || raw === "rejected" ? raw : "pending";
}

/** `size` written exactly as 10, 25 or 50. Anything else, or none, reads as 25. */
export function parseInvitePageSize(params: URLSearchParams): number {
  const raw = params.get(SIZE_KEY);
  return (
    PAGE_SIZE_OPTIONS.find((size) => String(size) === raw) ?? DEFAULT_PAGE_SIZE
  );
}

/** The `size` to write: none for 25 or a size Show does not offer. */
function invitePageSizeParam(size: number): number | null {
  return size !== DEFAULT_PAGE_SIZE &&
    (PAGE_SIZE_OPTIONS as readonly number[]).includes(size)
    ? size
    : null;
}

/** A claim id in its exact 24-hex shape. Spaces and any other token are not an id. */
export function parseInviteClaimId(value: string | null): string | null {
  return value !== null && CLAIM_ID.test(value) ? value : null;
}

/**
 * A tab change as a patch. Waiting omits `tab`. The page goes back to 1 and
 * the open claim closes: a tab is a different list.
 */
export function inviteTabPatch(tab: ClaimTab): {
  tab: "approved" | "rejected" | null;
  page: null;
  open: null;
} {
  return {
    tab: tab === "pending" ? null : tab,
    page: null,
    open: null,
  };
}

/** A page change as a patch. Page 1 is omitted. The open claim stays. */
export function invitePagePatch(page: number): { page: number | null } {
  return { page: page > 1 ? page : null };
}

/**
 * A Show change as a patch. 25 is omitted, and the page goes back to 1.
 * The open claim stays until the new list leaves it out.
 */
export function inviteSizePatch(size: number): {
  size: number | null;
  page: null;
} {
  return { size: invitePageSizeParam(size), page: null };
}

/**
 * A rewrite when `tab`, `size` or `open` is present and not a value this
 * page would write. A missing key, and every other key, is left alone.
 */
export function inviteClaimCorrection(
  params: URLSearchParams,
): Record<string, string | number | null> {
  const patch: Record<string, string | number | null> = {};
  if (params.has(TAB_KEY)) {
    const raw = params.get(TAB_KEY);
    const written =
      parseInviteTab(params) === "pending" ? null : parseInviteTab(params);
    if (written === null || raw !== written) patch[TAB_KEY] = written;
  }
  if (params.has(SIZE_KEY)) {
    const raw = params.get(SIZE_KEY);
    const written = invitePageSizeParam(parseInvitePageSize(params));
    if (written === null || String(written) !== raw) patch[SIZE_KEY] = written;
  }
  if (
    params.has(OPEN_KEY) &&
    parseInviteClaimId(params.get(OPEN_KEY)) === null
  ) {
    patch[OPEN_KEY] = null;
  }
  return patch;
}
