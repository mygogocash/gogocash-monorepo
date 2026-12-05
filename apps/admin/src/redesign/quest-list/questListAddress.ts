/**
 * The Quest list in the address (#5707 S13).
 *
 * The route is `/quest`. `status` is one of three fixed words (All omits it),
 * and `kind` is `monthly` or `sponsor` (All omits it). Show writes `size` only
 * for 10 or 50. `page` belongs to `useAddressView`. A search (a quest name or
 * ID) stays in the page. Rows open on their own page, so no `open` key is
 * used here.
 */
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "../ui/Pager";
import type { QuestListKindUi, QuestListStatusUi } from "./questListModel";

const STATUS_KEY = "status";
const KIND_KEY = "kind";
const SIZE_KEY = "size";

export const QUEST_LIST_STATUS_WORDS = [
  "running",
  "starts_later",
  "ended",
] as const satisfies readonly Exclude<QuestListStatusUi, "">[];

export const QUEST_LIST_KIND_WORDS = [
  "monthly",
  "sponsor",
] as const satisfies readonly Exclude<QuestListKindUi, "">[];

type StatusWord = (typeof QUEST_LIST_STATUS_WORDS)[number];
type KindWord = (typeof QUEST_LIST_KIND_WORDS)[number];

function statusWord(raw: string | null): StatusWord | null {
  return QUEST_LIST_STATUS_WORDS.find((word) => word === raw) ?? null;
}

function kindWord(raw: string | null): KindWord | null {
  return QUEST_LIST_KIND_WORDS.find((word) => word === raw) ?? null;
}

/** The status in the address, or "" for All. Anything else reads as All. */
export function parseQuestListStatus(
  params: URLSearchParams,
): QuestListStatusUi {
  return statusWord(params.get(STATUS_KEY)) ?? "";
}

/** The kind in the address, or "" for All. Anything else reads as All. */
export function parseQuestListKind(params: URLSearchParams): QuestListKindUi {
  return kindWord(params.get(KIND_KEY)) ?? "";
}

/** `size` written exactly as 10, 25 or 50. Anything else, or none, reads as 25. */
export function parseQuestListPageSize(params: URLSearchParams): number {
  const raw = params.get(SIZE_KEY);
  return (
    PAGE_SIZE_OPTIONS.find((size) => String(size) === raw) ?? DEFAULT_PAGE_SIZE
  );
}

/** The `size` to write: none for 25 or a size Show does not offer. */
function questListPageSizeParam(size: number): number | null {
  return size !== DEFAULT_PAGE_SIZE && PAGE_SIZE_OPTIONS.includes(size)
    ? size
    : null;
}

/** A Status choice as a patch. All, or a word this page does not know, omits `status`. */
export function questListStatusPatch(value: string): {
  status: StatusWord | null;
  page: null;
} {
  return { status: statusWord(value), page: null };
}

/** A Kind choice as a patch. All, or a word this page does not know, omits `kind`. */
export function questListKindPatch(value: string): {
  kind: KindWord | null;
  page: null;
} {
  return { kind: kindWord(value), page: null };
}

/** A page change as a patch. Page 1 is omitted. */
export function questListPagePatch(page: number): { page: number | null } {
  return { page: page > 1 ? page : null };
}

/** A Show change as a patch. 25 is omitted, and the page goes back to 1. */
export function questListSizePatch(size: number): {
  size: number | null;
  page: null;
} {
  return { size: questListPageSizeParam(size), page: null };
}

/** Clear filters: the Status and Kind words go, and so does the page. Show stays. */
export function questListClearPatch(): {
  status: null;
  kind: null;
  page: null;
} {
  return { status: null, kind: null, page: null };
}

/**
 * A rewrite when `status`, `kind` or `size` is present and not a value this
 * page would write. A missing key, and every other key (`page`), is left
 * alone. `size=25` is present only when something else wrote it.
 */
export function questListViewCorrection(
  params: URLSearchParams,
): Record<string, null> {
  const patch: Record<string, null> = {};
  if (params.has(STATUS_KEY) && statusWord(params.get(STATUS_KEY)) === null) {
    patch[STATUS_KEY] = null;
  }
  if (params.has(KIND_KEY) && kindWord(params.get(KIND_KEY)) === null) {
    patch[KIND_KEY] = null;
  }
  if (params.has(SIZE_KEY)) {
    const raw = params.get(SIZE_KEY);
    const written = questListPageSizeParam(parseQuestListPageSize(params));
    if (written === null || String(written) !== raw) patch[SIZE_KEY] = null;
  }
  return patch;
}
