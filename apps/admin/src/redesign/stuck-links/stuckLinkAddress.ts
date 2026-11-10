/**
 * The stuck-links frame filter in the address (#5707 S13).
 *
 * `frame=clearable` and `frame=review` are the two pressed frames. The
 * unfiltered list omits `frame`. Anything else, including the model's
 * `stuck` key, a different case or surrounding spaces, reads as every link
 * and is stripped. This page has no search box, no pager and no open record.
 */
import type { StuckFrameKey } from "./stuckLinksModel";

const PATH = "/stuck-reservations";
const FRAME_KEY = "frame";

export type StuckAddressFrame = Extract<StuckFrameKey, "clearable" | "review">;

/** `clearable` or `review` exactly. Anything else, or none, is every link. */
export function parseStuckFrame(
  params: URLSearchParams,
): StuckAddressFrame | null {
  const raw = params.get(FRAME_KEY);
  return raw === "clearable" || raw === "review" ? raw : null;
}

/** The clean address for a frame. The unfiltered list has no query. */
export function stuckFrameHref(frame: StuckAddressFrame | null): string {
  return frame ? `${PATH}?${FRAME_KEY}=${frame}` : PATH;
}

/** A frame change as a patch. Null removes `frame`. */
export function stuckFramePatch(frame: StuckAddressFrame | null): {
  frame: StuckAddressFrame | null;
} {
  return { frame };
}

/**
 * A rewrite when `frame` is present and not exactly `clearable` or `review`.
 * A missing frame, and every other key, is left alone.
 */
export function stuckFrameCorrection(
  params: URLSearchParams,
): Record<string, null> {
  if (!params.has(FRAME_KEY)) return {};
  const raw = params.get(FRAME_KEY);
  if (raw === "clearable" || raw === "review") return {};
  return { frame: null };
}
