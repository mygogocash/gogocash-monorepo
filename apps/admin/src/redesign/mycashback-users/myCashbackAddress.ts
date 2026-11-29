/**
 * The MyCashback users list in the address (#5707 S13, 1B and the founder's
 * ruling of 28 Nov 2026).
 *
 * The route is `/users/mycashback`. `status` is one of the three frame words
 * (`linked`, `unlinked`, `banned`), `sort` is written only for the biggest
 * balance, `size` only for 10 or 50. `page` and the open account's id
 * (`open`) belong to `useAddressView`. The words typed into Search stay in
 * the page. The two keys the global search hands over, `search=<id>` and
 * `ref=`, are the founder's one exception: this module never writes them and
 * never removes them, so a patch from here keeps them. No `open` key is named
 * here, so a filter change never closes the panel.
 */
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "../ui/Pager";

import { parseSort, type McbFrame, type McbSort } from "./myCashbackUsersModel";

const STATUS_KEY = "status";
const SORT_KEY = "sort";
const SIZE_KEY = "size";

const STATUS_WORDS: readonly McbFrame[] = ["linked", "unlinked", "banned"];

/** The pressed frame in the address. Anything else reads as every account. */
export function parseMcbStatus(params: URLSearchParams): McbFrame | "" {
  const raw = params.get(STATUS_KEY);
  return STATUS_WORDS.find((word) => word === raw) ?? "";
}

/** `sort=balance` reads as the biggest balance. Anything else, or none, is newest first. */
export function parseMcbSort(params: URLSearchParams): McbSort {
  return parseSort(params.get(SORT_KEY) ?? "");
}

/** `size` written exactly as 10, 25 or 50. Anything else, or none, reads as 25. */
export function parseMcbPageSize(params: URLSearchParams): number {
  const raw = params.get(SIZE_KEY);
  return (
    PAGE_SIZE_OPTIONS.find((size) => String(size) === raw) ?? DEFAULT_PAGE_SIZE
  );
}

/** The `size` to write: none for 25 or a size Show does not offer. */
function sizeParam(size: number): number | null {
  return size !== DEFAULT_PAGE_SIZE &&
    (PAGE_SIZE_OPTIONS as readonly number[]).includes(size)
    ? size
    : null;
}

/** A frame press as a patch. No frame omits `status`. The page goes back to 1. */
export function mcbStatusPatch(status: McbFrame | ""): {
  status: McbFrame | null;
  page: null;
} {
  return { status: status === "" ? null : status, page: null };
}

/** A sort change as a patch. Newest first is omitted, and the page goes back to 1. */
export function mcbSortPatch(sort: McbSort): {
  sort: McbSort | null;
  page: null;
} {
  return { sort: sort === "newest" ? null : sort, page: null };
}

/** A page change as a patch. Page 1 is omitted. */
export function mcbPagePatch(page: number): { page: number | null } {
  return { page: page > 1 ? page : null };
}

/** A Show change as a patch. 25 is omitted, and the page goes back to 1. */
export function mcbSizePatch(size: number): {
  size: number | null;
  page: null;
} {
  return { size: sizeParam(size), page: null };
}

/**
 * A rewrite when `status`, `sort` or `size` is present and not a value this
 * page would write. A missing key, and every other key (the handoff's
 * `search` and `ref` among them), is left alone.
 */
export function mcbViewCorrection(
  params: URLSearchParams,
): Record<string, null> {
  const patch: Record<string, null> = {};
  if (params.has(STATUS_KEY)) {
    const status = parseMcbStatus(params);
    if (status === "" || params.get(STATUS_KEY) !== status) {
      patch[STATUS_KEY] = null;
    }
  }
  if (params.has(SORT_KEY) && params.get(SORT_KEY) !== "balance") {
    patch[SORT_KEY] = null;
  }
  if (params.has(SIZE_KEY)) {
    const written = sizeParam(parseMcbPageSize(params));
    if (written === null || String(written) !== params.get(SIZE_KEY)) {
      patch[SIZE_KEY] = null;
    }
  }
  return patch;
}
