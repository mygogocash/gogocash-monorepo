/**
 * The missing-conversions list view in the address (#5707 S13).
 *
 * `stage`, `partner` and `filed` are the Status, Partner and Filed-in
 * controls. `size` is Show (10 or 50; 25 is never written). `page` and
 * `open` belong to `useAddressView`. Search words stay out of the address:
 * an inbound `?search=` is read once, and a legacy `?claim=<id>` is moved
 * to `open` by the page. Unknown words read as the defaults.
 */
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "../ui/Pager";
import type { FiledRange } from "../ui/RangeToggle";
import {
  PARTNER_FILTER_OPTIONS,
  STAGE_FILTER_OPTIONS,
  type PartnerFilter,
  type StageFilter,
} from "./claimView";

export const PAGE_SIZE_KEY = "size";

const LIST_PATH = "/missing-orders";

/** Mongo ids, the shape linked search still puts in `?claim=`. */
const CLAIM_ID = /^[0-9a-f]{24}$/i;

const FILED_PARAM = {
  "7D": "7d",
  "30D": "30d",
  "90D": "90d",
} as const satisfies Record<Exclude<FiledRange, "All">, string>;

const FILED_RANGE: Record<string, FiledRange> = {
  "7d": "7D",
  "30d": "30D",
  "90d": "90D",
};

const STAGES = new Set<string>(
  STAGE_FILTER_OPTIONS.map((option) => option.value).filter(
    (value) => value !== "",
  ),
);
const PARTNERS = new Set<string>(
  PARTNER_FILTER_OPTIONS.map((option) => option.value).filter(
    (value) => value !== "",
  ),
);

export type ClaimListView = {
  stage: StageFilter;
  partner: PartnerFilter;
  range: FiledRange;
};

function word(value: string | null): string {
  return value?.trim().toLowerCase() ?? "";
}

function parseStage(value: string | null): StageFilter {
  const stage = word(value);
  return STAGES.has(stage) ? (stage as StageFilter) : "";
}

function parsePartner(value: string | null): PartnerFilter {
  const partner = word(value);
  return PARTNERS.has(partner) ? (partner as PartnerFilter) : "";
}

function parseRange(value: string | null): FiledRange {
  return FILED_RANGE[word(value)] ?? "All";
}

function filedParam(range: FiledRange): string | null {
  return range === "All" ? null : FILED_PARAM[range];
}

export function parseClaimListView(params: URLSearchParams): ClaimListView {
  return {
    stage: parseStage(params.get("stage")),
    partner: parsePartner(params.get("partner")),
    range: parseRange(params.get("filed")),
  };
}

/** `size` written exactly as 10, 25 or 50. Anything else, or none, reads as 25. */
export function parseClaimPageSize(params: URLSearchParams): number {
  const raw = params.get(PAGE_SIZE_KEY);
  return (
    PAGE_SIZE_OPTIONS.find((size) => String(size) === raw) ?? DEFAULT_PAGE_SIZE
  );
}

/** The `size` to write: none for 25 or a size Show does not offer. */
export function claimPageSizeParam(size: number): number | null {
  return size !== DEFAULT_PAGE_SIZE && PAGE_SIZE_OPTIONS.includes(size)
    ? size
    : null;
}

/** A 24-hex claim id, trimmed. Anything else, including a path, is not an id. */
export function parseLegacyClaimId(value: string | null): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return CLAIM_ID.test(trimmed) ? trimmed : null;
}

/** The clean address for a view and Show size. Defaults, including size 25, are omitted. */
export function claimListHref(
  view: ClaimListView,
  pageSize: number = DEFAULT_PAGE_SIZE,
): string {
  const params = new URLSearchParams();
  if (view.stage) params.set("stage", view.stage);
  if (view.partner) params.set("partner", view.partner);
  const filed = filedParam(view.range);
  if (filed) params.set("filed", filed);
  const size = claimPageSizeParam(pageSize);
  if (size !== null) params.set(PAGE_SIZE_KEY, String(size));
  const query = params.toString();
  return query ? `${LIST_PATH}?${query}` : LIST_PATH;
}

/**
 * A filter or Show change as a patch: the new view, and page 1 with the
 * claim closed. It does not touch `search` or `claim`, so an inbound search
 * stays until the applied words themselves change.
 */
export function claimFilterPatch(
  view: ClaimListView,
  pageSize: number,
): {
  stage: string | null;
  partner: string | null;
  filed: string | null;
  size: number | null;
  page: null;
  open: null;
} {
  return {
    stage: view.stage || null,
    partner: view.partner || null,
    filed: filedParam(view.range),
    [PAGE_SIZE_KEY]: claimPageSizeParam(pageSize),
    page: null,
    open: null,
  };
}

/**
 * Keys to rewrite so the address matches what we would write. A legacy
 * `claim` is always removed here; the page adds `open` when it should.
 * Absent keys are left alone.
 */
export function claimViewCorrection(
  params: URLSearchParams,
): Record<string, string | number | null> {
  const patch: Record<string, string | number | null> = {};
  const stage = parseStage(params.get("stage"));
  const partner = parsePartner(params.get("partner"));
  const filed = filedParam(parseRange(params.get("filed")));
  correctWord(patch, params, "stage", stage);
  correctWord(patch, params, "partner", partner);
  correctWord(patch, params, "filed", filed ?? "");
  const rawSize = params.get(PAGE_SIZE_KEY);
  if (rawSize !== null) {
    const written = claimPageSizeParam(parseClaimPageSize(params));
    if (written === null || String(written) !== rawSize) {
      patch[PAGE_SIZE_KEY] = written;
    }
  }
  if (params.get("claim") !== null) patch.claim = null;
  return patch;
}

function correctWord(
  patch: Record<string, string | number | null>,
  params: URLSearchParams,
  key: string,
  canonical: string,
) {
  const raw = params.get(key);
  if (raw === null) return;
  if (canonical === "" || raw !== canonical) patch[key] = canonical || null;
}
