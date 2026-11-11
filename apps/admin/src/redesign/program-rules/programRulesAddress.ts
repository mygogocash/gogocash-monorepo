/**
 * The problem frame lives in the address (#5707 S13): a copied link
 * reproduces it, and Back steps through frames. The default frame is never
 * written. An unknown word is ignored, never guessed (no case fold). Search
 * stays in the page: it can be a program name or a partner id.
 *
 * `open` is not this page's key. A bad `open` is stripped by `useAddressView`.
 */
import {
  DEFAULT_PROGRAM_RULE_FRAME,
  isProgramRuleFrameKey,
  type ProgramRuleFrameKey,
} from "./programRulesModel";

const PROGRAM_RULES_PATH = "/brands/programme-rules";

/** The address key for the pressed problem frame. */
export const FRAME_KEY = "frame";

/** The frame to show. A missing, default, or unknown word reads as the default. */
export function parseProgramRuleFrame(
  params: URLSearchParams,
): ProgramRuleFrameKey {
  const raw = params.get(FRAME_KEY);
  return raw !== null && isProgramRuleFrameKey(raw)
    ? raw
    : DEFAULT_PROGRAM_RULE_FRAME;
}

/** The address for a frame. The default writes no query. */
export function programRulesHref(frame: ProgramRuleFrameKey): string {
  if (frame === DEFAULT_PROGRAM_RULE_FRAME) return PROGRAM_RULES_PATH;
  return `${PROGRAM_RULES_PATH}?${FRAME_KEY}=${frame}`;
}

/**
 * `{ frame: null }` when `frame` is present and is the default or not a known
 * key, so the page can drop it. Otherwise nothing to write. Never names `open`.
 */
export function programRulesFrameCorrection(
  params: URLSearchParams,
): { frame: null } | undefined {
  const raw = params.get(FRAME_KEY);
  if (raw === null) return undefined;
  if (isProgramRuleFrameKey(raw) && raw !== DEFAULT_PROGRAM_RULE_FRAME) {
    return undefined;
  }
  return { frame: null };
}
