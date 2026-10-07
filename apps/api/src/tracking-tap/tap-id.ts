import { Types } from 'mongoose';

/**
 * #3109 / flow B1 — secured per-tap ID for the client-facing tracking URL.
 *
 * Carried as `aff_sub3=t_<24hex>`. The `t_` prefix keeps the value from ever
 * being a bare 24-hex ObjectId, so conversion ingest can never treat it as a
 * GoGoTrack/manual activation receipt (`aff_sub2`). Member tag (`aff_sub` /
 * `aff_sub1`) and activation receipt (`aff_sub2`) stay untouched.
 *
 * Stamp AFTER the partner mint (Involve cache reuse included): routing a
 * per-tap value through `/deeplink/generate` would burn Involve's
 * 1,000-unique/30-day cap. Involve echoes query params on the postback.
 */

export const TAP_ID_PARAM = 'aff_sub3';
export const TAP_ID_PREFIX = 't_';

/** Exactly `t_` + 24 lowercase hex chars (Mongo ObjectId). */
export const TAP_ID_PATTERN = /^t_([0-9a-f]{24})$/;

/** Encode a tap row `_id` for the secured link slot. Never a bare ObjectId. */
export function formatTapId(tapObjectId: Types.ObjectId | string): string {
  const hex =
    typeof tapObjectId === 'string'
      ? tapObjectId.trim().toLowerCase()
      : tapObjectId.toHexString();
  if (!/^[0-9a-f]{24}$/.test(hex)) {
    throw new Error('tap id must be a 24-hex ObjectId');
  }
  return `${TAP_ID_PREFIX}${hex}`;
}

/**
 * Parse a secured tap slot value back to a 24-hex ObjectId string.
 * Bare ObjectIds, activation receipts, and any other shape → `undefined`.
 */
export function parseTapId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const match = TAP_ID_PATTERN.exec(raw.trim().toLowerCase());
  return match?.[1];
}

/**
 * Stamp `aff_sub3=t_<id>` onto an already-minted tracking URL. Replaces any
 * prior `aff_sub3` rather than duplicating (Involve echoes the first only).
 * Never touches `aff_sub` / `aff_sub2`.
 */
export function withTapSubId(
  deeplink: string,
  tapObjectId: Types.ObjectId | string,
): string {
  if (!deeplink) return deeplink;
  const value = formatTapId(tapObjectId);
  try {
    const url = new URL(deeplink);
    url.searchParams.set(TAP_ID_PARAM, value);
    return url.toString();
  } catch {
    const separator = deeplink.includes('?') ? '&' : '?';
    return `${deeplink}${separator}${TAP_ID_PARAM}=${encodeURIComponent(value)}`;
  }
}
