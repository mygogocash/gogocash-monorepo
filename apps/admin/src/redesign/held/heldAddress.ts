/**
 * The held-conversions queue in the address (#5707 S13).
 *
 * `reason` is the hold frame. `size` is Show (10 or 50; 25 is never written).
 * `page` and `open` belong to `useAddressView`. Search words stay out of the
 * address: an inbound `?search=` fills the box until the applied words change.
 * The open record is the partner conversion id (a decimal string such as
 * 90401), not a 24-hex Mongo id. The panel needs the list row, so a
 * well-formed id that is not on the current page is dropped by the page.
 */
import type { HeldReason } from "@/lib/api/moneyOperationsApi";

import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "../ui/Pager";
import { isHeldReason } from "./heldModel";

export const PAGE_SIZE_KEY = "size";

const REASON_KEY = "reason";
const HELD_LIST_PATH = "/conversion/held";

/** Partner conversion id: digits only, for example 90401. Not a Mongo id. */
const CONVERSION_ID = /^\d{1,20}$/;

export function parseHeldReason(params: URLSearchParams): HeldReason | null {
  const raw = params.get(REASON_KEY);
  if (raw == null) return null;
  const word = raw.trim().toLowerCase();
  return isHeldReason(word) ? word : null;
}

/** `size` written exactly as 10, 25 or 50. Anything else, or none, reads as 25. */
export function parseHeldPageSize(params: URLSearchParams): number {
  const raw = params.get(PAGE_SIZE_KEY);
  return (
    PAGE_SIZE_OPTIONS.find((size) => String(size) === raw) ?? DEFAULT_PAGE_SIZE
  );
}

/** The `size` to write: none for 25 or a size Show does not offer. */
export function heldPageSizeParam(size: number): number | null {
  return size !== DEFAULT_PAGE_SIZE && PAGE_SIZE_OPTIONS.includes(size)
    ? size
    : null;
}

/** A partner conversion id, trimmed. A path, a Mongo id or any other word is not one. */
export function parseHeldRecordId(value: string | null): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return CONVERSION_ID.test(trimmed) ? trimmed : null;
}

/** The clean address for a frame and Show size. Defaults, including size 25, are omitted. */
export function heldListHref(
  reason: HeldReason | null,
  pageSize: number = DEFAULT_PAGE_SIZE,
): string {
  const params = new URLSearchParams();
  if (reason) params.set(REASON_KEY, reason);
  const size = heldPageSizeParam(pageSize);
  if (size !== null) params.set(PAGE_SIZE_KEY, String(size));
  const query = params.toString();
  return query ? `${HELD_LIST_PATH}?${query}` : HELD_LIST_PATH;
}

/**
 * A frame or Show change as a patch: the new reason and size, page 1, and
 * the conversion closed. It does not touch `search`, so an inbound search
 * stays until the applied words themselves change.
 */
export function heldFilterPatch(
  reason: HeldReason | null,
  pageSize: number,
): {
  reason: HeldReason | null;
  size: number | null;
  page: null;
  open: null;
} {
  return {
    reason,
    [PAGE_SIZE_KEY]: heldPageSizeParam(pageSize),
    page: null,
    open: null,
  };
}

/**
 * Keys to rewrite so the address matches what we would write. A conversion
 * id in `open` is left for the page, which drops it when that row is not on
 * the current page. Absent keys are left alone.
 */
export function heldViewCorrection(
  params: URLSearchParams,
): Record<string, string | number | null> {
  const patch: Record<string, string | number | null> = {};
  const reason = parseHeldReason(params);
  const rawReason = params.get(REASON_KEY);
  if (rawReason !== null && rawReason !== (reason ?? "")) {
    patch[REASON_KEY] = reason;
  }
  const rawSize = params.get(PAGE_SIZE_KEY);
  if (rawSize !== null) {
    const written = heldPageSizeParam(parseHeldPageSize(params));
    if (written === null || String(written) !== rawSize) {
      patch[PAGE_SIZE_KEY] = written;
    }
  }
  const rawOpen = params.get("open");
  if (rawOpen !== null) {
    const id = parseHeldRecordId(rawOpen);
    if (id === null || id !== rawOpen) patch.open = id;
  }
  return patch;
}
