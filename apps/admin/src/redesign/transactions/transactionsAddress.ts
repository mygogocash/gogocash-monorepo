/**
 * Transactions in the address (#5707 S13).
 *
 * The route is `/transactions`. Type, status, filed range and flagged-only
 * are fixed words. Show writes `size` only for 10 or 50. `page` and `open`
 * belong to `useAddressView`, which strips a bad `open`: this correction
 * never names `open`, because copying that strip hides a mutant. A search (a
 * shop, an account, a bank name or a User ID) stays in the page: the API logs
 * one by User ID or by a member's own data as a personal-data read (#5303,
 * #5341). An inbound `search` is removed.
 */
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "../ui/Pager";
import type { FiledRange } from "../ui/RangeToggle";
import type { AddressPatch } from "../ui/useAddressView";

import {
  NO_FILTERS,
  STATUS_OPTIONS,
  TYPE_OPTIONS,
  type TypeFilter,
} from "./transactionsModel";

const TYPE_KEY = "type";
const STATUS_KEY = "status";
const RANGE_KEY = "range";
const FLAGGED_KEY = "flagged";
const SIZE_KEY = "size";
const SEARCH_KEY = "search";

const WRITTEN_TYPES = TYPE_OPTIONS.flatMap((option) =>
  option.value === "" ? [] : [option.value],
);
const WRITTEN_STATUS = STATUS_OPTIONS.flatMap((option) =>
  option.value === "" ? [] : [option.value],
);

/** The address stores the API's range words. All is omitted. */
const RANGE_WORDS = {
  "7D": "7d",
  "30D": "30d",
  "90D": "90d",
} as const satisfies Record<Exclude<FiledRange, "All">, "7d" | "30d" | "90d">;

/**
 * The filters and Show size in the address. A word this page would not write,
 * or none, reads as its default: every type, every status, All, every row, 25.
 */
export function parseTransactionsView(params: URLSearchParams) {
  const word = (key: string) => params.get(key);
  const range = (Object.keys(RANGE_WORDS) as (keyof typeof RANGE_WORDS)[]).find(
    (name) => RANGE_WORDS[name] === word(RANGE_KEY),
  );
  return {
    type:
      WRITTEN_TYPES.find((type) => type === word(TYPE_KEY)) ?? NO_FILTERS.type,
    status:
      WRITTEN_STATUS.find((status) => status === word(STATUS_KEY)) ??
      NO_FILTERS.status,
    range: range ?? NO_FILTERS.range,
    flaggedOnly: word(FLAGGED_KEY) === "true",
    pageSize:
      PAGE_SIZE_OPTIONS.find((size) => String(size) === word(SIZE_KEY)) ??
      DEFAULT_PAGE_SIZE,
  };
}

/** The `size` to write: none for 25 or a size Show does not offer. */
function transactionsPageSizeParam(size: number): number | null {
  return size !== DEFAULT_PAGE_SIZE &&
    (PAGE_SIZE_OPTIONS as readonly number[]).includes(size)
    ? size
    : null;
}

function rangeWord(range: FiledRange): string | null {
  return range === "All" ? null : RANGE_WORDS[range];
}

/** A type change as a patch. Every type omits `type`. The page goes back to 1. */
export function transactionsTypePatch(type: TypeFilter): AddressPatch {
  return { type: type || null, page: null };
}

/** A status change as a patch. Every status omits `status`. Page back to 1. */
export function transactionsStatusPatch(status: string): AddressPatch {
  return {
    status: WRITTEN_STATUS.find((value) => value === status) ?? null,
    page: null,
  };
}

/** A filed-range change as a patch. All omits `range`. Page back to 1. */
export function transactionsRangePatch(range: FiledRange): AddressPatch {
  return { range: rangeWord(range), page: null };
}

/** A flags change as a patch. Every row omits `flagged`. Page back to 1. */
export function transactionsFlaggedPatch(flaggedOnly: boolean): AddressPatch {
  return { flagged: flaggedOnly ? "true" : null, page: null };
}

/** A page change as a patch. Page 1 is omitted. */
export function transactionsPagePatch(page: number): AddressPatch {
  return { page: page > 1 ? page : null };
}

/** A Show change as a patch. 25 is omitted, and the page goes back to 1. */
export function transactionsSizePatch(size: number): AddressPatch {
  return { size: transactionsPageSizeParam(size), page: null };
}

/**
 * A rewrite for each key this page owns that is present as anything but the
 * word this page would write for it, and for `search`. A missing key, and
 * every other key (`page`, `open`, a key this page does not own), is left
 * alone. `size=25` and `status=all` are present only when something else
 * wrote them.
 */
export function transactionsViewCorrection(
  params: URLSearchParams,
): Record<string, null> {
  const view = parseTransactionsView(params);
  const size = transactionsPageSizeParam(view.pageSize);
  const written: Record<string, string | null> = {
    [SIZE_KEY]: size === null ? null : String(size),
    [TYPE_KEY]: view.type || null,
    [STATUS_KEY]: view.status || null,
    [RANGE_KEY]: rangeWord(view.range),
    [FLAGGED_KEY]: view.flaggedOnly ? "true" : null,
    [SEARCH_KEY]: null,
  };
  const patch: Record<string, null> = {};
  for (const [key, word] of Object.entries(written)) {
    if (params.has(key) && params.get(key) !== word) patch[key] = null;
  }
  return patch;
}
